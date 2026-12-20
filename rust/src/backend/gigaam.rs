use std::path::Path;

use anyhow::{Context, Result};
use ndarray::{Array1, Array2, Array3};
use ort::session::{Session, SessionOutputs};
use ort::value::{DynValue, Value};

use crate::audio;
use crate::errors::{CodedContext, ErrorCode};
use crate::util::argmax;

use super::onnx::{
    detokenize, extract_encoder_frame, group_words_at, load_session, load_vocab, preprocess,
    transducer_search, TokenTiming,
};
use super::{TranscribeBackend, TranscriptionChunk};

const MELS: usize = 64;
const PREDICTION_HIDDEN: usize = 320;
const MAX_TOKENS_PER_STEP: usize = 3;
const SECONDS_PER_ENCODER_FRAME: f32 = 0.04;

const LANGUAGE_VECTOR_SIZE: usize = 32;
/// The `language_slots` of the model's config.json that `route` can ask for.
const LANGUAGE_SLOTS: &[(&str, usize)] = &[
    ("auto", 0),
    ("ru", 1),
    ("en", 2),
    ("kk", 3),
    ("ky", 4),
    ("uz", 5),
    ("be", 6),
    ("ba", 9),
    ("ka", 10),
    ("hy", 11),
    ("tk", 13),
    ("az", 14),
    ("tg", 15),
    ("tt", 21),
];

/// `hint` is a code of [`LANGUAGE_SLOTS`] or a mix such as `ru-en`, which weighs its codes equally.
fn language_vector(hint: &str) -> Result<[f32; LANGUAGE_VECTOR_SIZE]> {
    let codes: Vec<&str> = hint.split('-').collect();
    let mut vector = [0.0; LANGUAGE_VECTOR_SIZE];
    for code in &codes {
        let (_, slot) = LANGUAGE_SLOTS
            .iter()
            .find(|(known, _)| known == code)
            .with_context(|| format!("GigaAM has no language slot for {code}"))?;
        vector[*slot] = 1.0 / codes.len() as f32;
    }
    Ok(vector)
}

/// D, T and the valid length of an encoder output `[1, D, T]`.
fn encoder_frames(shape: &[i64], lengths: &[i32]) -> Result<(usize, usize, usize)> {
    let &[1, dim, frames] = shape else {
        anyhow::bail!("output encoded has shape {shape:?}, not [1, D, T]");
    };
    let length = valid_length(lengths.first().map(|&l| l.into()), frames as usize)?;
    Ok((dim as usize, frames as usize, length))
}

fn valid_length(length: Option<i64>, frames: usize) -> Result<usize> {
    length
        .and_then(|l| usize::try_from(l).ok())
        .filter(|l| *l <= frames)
        .with_context(|| format!("length {length:?} does not fit {frames} frames"))
}

fn output<'a>(outputs: &'a SessionOutputs, name: &str) -> Result<&'a DynValue> {
    outputs
        .get(name)
        .with_context(|| format!("no output {name}"))
}

/// The prediction network after a token: its output, then the LSTM state.
struct Prediction {
    out: Vec<f32>,
    h: Vec<f32>,
    c: Vec<f32>,
}

const PREPROCESSOR: &str = "gigaam_v4.onnx";
const ENCODER: &str = "multilingual_v2_rnnt_encoder.int8.onnx";
const DECODER: &str = "multilingual_v2_rnnt_e2e_decoder.int8.onnx";
const JOINT: &str = "multilingual_v2_rnnt_e2e_joint.int8.onnx";
const VOCAB: &str = "multilingual_v2_rnnt_e2e_vocab.txt";

/// What `GigaAmBackend::new` loads: preprocessor, encoder, decoder, joint, vocabulary.
pub const FILES: [&str; 5] = [PREPROCESSOR, ENCODER, DECODER, JOINT, VOCAB];

pub struct GigaAmBackend {
    preprocessor: Session,
    encoder: Encoder,
    decoder: Session,
    joint: Session,
    vocab: Vec<String>,
}

impl GigaAmBackend {
    pub fn new(model_dir: &Path, hint: &str) -> Result<Self> {
        let language_vector = language_vector(hint)?;
        Ok(Self {
            preprocessor: load_session(&model_dir.join(PREPROCESSOR), "preprocessor")?,
            encoder: Encoder::open(model_dir, language_vector)?,
            decoder: load_session(&model_dir.join(DECODER), "decoder")?,
            joint: load_session(&model_dir.join(JOINT), "joint")?,
            vocab: load_vocab(&model_dir.join(VOCAB))?,
        })
    }

    fn recognize(&mut self, samples: &[f32]) -> Result<Vec<TokenTiming>> {
        let (features, lengths) = preprocess(&mut self.preprocessor, samples)?;
        let length = valid_length(lengths.first().map(|&l| l as i64), features.len() / MELS)
            .context("preprocessor")?;
        let (encoded, dim, stride, length) = self.encoder.encode(features, length)?;
        let Self {
            decoder,
            joint,
            vocab,
            ..
        } = self;
        rnnt_search(
            length,
            vocab.len() - 1,
            |token, state| predict(decoder, token, state),
            |t, state| {
                let frame = extract_encoder_frame(&encoded, dim, stride, t);
                join(joint, frame, state, vocab.len())
            },
        )
    }
}

/// The ONNX encoder and the language vector it is given.
struct Encoder {
    session: Session,
    language_vector: [f32; LANGUAGE_VECTOR_SIZE],
}

impl Encoder {
    fn open(model_dir: &Path, language_vector: [f32; LANGUAGE_VECTOR_SIZE]) -> Result<Self> {
        Ok(Self {
            session: load_session(&model_dir.join(ENCODER), "encoder")?,
            language_vector,
        })
    }

    /// Encoder output, row-major `[1, D, T]`, with D, T and the valid length.
    fn encode(
        &mut self,
        features: Vec<f32>,
        length: usize,
    ) -> Result<(Vec<f32>, usize, usize, usize)> {
        let frames = features.len() / MELS;
        let outputs = self
            .session
            .run(ort::inputs![
                "audio_signal" => Value::from_array(Array3::from_shape_vec((1, MELS, frames), features)?)?,
                "length" => Value::from_array(Array1::from_vec(vec![length as i64]))?,
                "language_vector" => Value::from_array(Array2::from_shape_vec(
                    (1, LANGUAGE_VECTOR_SIZE),
                    self.language_vector.to_vec(),
                )?)?,
            ])
            .context("Encoder inference failed")?;
        let (shape, encoded) = output(&outputs, "encoded")?.try_extract_tensor::<f32>()?;
        let (_, encoded_len) = output(&outputs, "encoded_len")?.try_extract_tensor::<i32>()?;
        let (dim, stride, length) = encoder_frames(shape, encoded_len)?;
        Ok((encoded.to_vec(), dim, stride, length))
    }
}

fn predict(decoder: &mut Session, token: usize, state: Option<&Prediction>) -> Result<Prediction> {
    let lstm = |values: Option<&Vec<f32>>| {
        let values = values.map_or_else(|| vec![0.0; PREDICTION_HIDDEN], Vec::clone);
        anyhow::Ok(Value::from_array(Array3::from_shape_vec(
            (1, 1, PREDICTION_HIDDEN),
            values,
        )?)?)
    };
    let outputs = decoder
        .run(ort::inputs![
            "x" => Value::from_array(Array2::from_elem((1, 1), token as i64))?,
            "h.1" => lstm(state.map(|s| &s.h))?,
            "c.1" => lstm(state.map(|s| &s.c))?,
        ])
        .context("Decoder inference failed")?;
    let tensor = |name: &str| {
        anyhow::Ok(
            output(&outputs, name)?
                .try_extract_tensor::<f32>()?
                .1
                .to_vec(),
        )
    };
    Ok(Prediction {
        out: tensor("dec")?,
        h: tensor("h")?,
        c: tensor("c")?,
    })
}

fn join(
    joint: &mut Session,
    frame: Vec<f32>,
    state: &Prediction,
    vocab_size: usize,
) -> Result<usize> {
    let outputs = joint
        .run(ort::inputs![
            "enc" => Value::from_array(Array3::from_shape_vec((1, frame.len(), 1), frame)?)?,
            "dec" => Value::from_array(Array3::from_shape_vec(
                (1, PREDICTION_HIDDEN, 1),
                state.out.clone(),
            )?)?,
        ])
        .context("Joint inference failed")?;
    let (_, logits) = output(&outputs, "joint")?.try_extract_tensor::<f32>()?;
    anyhow::ensure!(
        logits.len() == vocab_size,
        "output joint has {} values for {vocab_size} tokens",
        logits.len()
    );
    Ok(argmax(logits))
}

/// RNN-T greedy search. `predict` advances the prediction network by one token,
/// `join` names the best token of an encoder frame; a blank leaves the
/// prediction network where it was.
fn rnnt_search<S>(
    encoder_length: usize,
    blank_id: usize,
    mut predict: impl FnMut(usize, Option<&S>) -> Result<S>,
    mut join: impl FnMut(usize, &S) -> Result<usize>,
) -> Result<Vec<TokenTiming>> {
    let mut state = predict(blank_id, None)?;
    transducer_search(encoder_length, blank_id, MAX_TOKENS_PER_STEP, |t| {
        let token = join(t, &state)?;
        if token != blank_id {
            state = predict(token, Some(&state))?;
        }
        Ok((token, 0))
    })
}

impl TranscribeBackend for GigaAmBackend {
    fn transcribe(&mut self, audio_path: &Path) -> Result<TranscriptionChunk> {
        self.transcribe_samples(&audio::load_audio(audio_path)?)
    }

    fn transcribe_samples(&mut self, samples: &[f32]) -> Result<TranscriptionChunk> {
        super::ensure_transcribable(samples)?;
        let timings = self.recognize(samples).coded(ErrorCode::TranscribeFailed)?;
        let ids: Vec<usize> = timings.iter().map(|t| t.id).collect();
        Ok(TranscriptionChunk {
            text: detokenize(&self.vocab, &ids),
            words: Some(group_words_at(
                SECONDS_PER_ENCODER_FRAME,
                &self.vocab,
                &timings,
            )),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slots(hint: &str) -> Vec<(usize, f32)> {
        let vector = language_vector(hint).unwrap();
        let set = vector.into_iter().enumerate().filter(|(_, v)| *v != 0.0);
        set.collect()
    }

    #[test]
    fn a_language_hint_is_one_hot_and_a_mix_is_the_mean() {
        assert_eq!(slots("auto"), [(0, 1.0)]);
        assert_eq!(slots("kk"), [(3, 1.0)]);
        assert_eq!(slots("tt"), [(21, 1.0)]);
        assert_eq!(slots("ru-en"), [(1, 0.5), (2, 0.5)]);
    }

    #[test]
    fn every_language_routed_to_the_model_has_its_slot() {
        for language in crate::cli::transcribe::GIGAAM {
            assert_eq!(slots(language).len(), 1, "{language}");
        }
    }

    #[test]
    fn an_encoder_output_that_does_not_hold_its_length_is_an_error() {
        assert_eq!(
            encoder_frames(&[1, 1024, 25], &[25]).unwrap(),
            (1024, 25, 25)
        );
        assert_eq!(encoder_frames(&[1, 1024, 25], &[0]).unwrap(), (1024, 25, 0));
        let cases: [(&[i64], &[i32], &str); 5] = [
            (&[1, 1024], &[25], "output encoded has shape [1, 1024]"),
            (
                &[0, 1024, 25],
                &[25],
                "output encoded has shape [0, 1024, 25]",
            ),
            (&[1, 1024, 25], &[], "length None does not fit 25 frames"),
            (
                &[1, 1024, 25],
                &[-1],
                "length Some(-1) does not fit 25 frames",
            ),
            (
                &[1, 1024, 25],
                &[26],
                "length Some(26) does not fit 25 frames",
            ),
        ];
        for (shape, lengths, message) in cases {
            let err = encoder_frames(shape, lengths).expect_err(message);
            assert!(err.to_string().contains(message), "{err:#}");
        }
    }

    const BLANK: usize = 9;

    /// Runs the search over scripted frames; the fake prediction state is the list of tokens it was fed.
    fn search(frames: &[&[usize]]) -> Vec<(usize, usize)> {
        let mut left: Vec<_> = frames.iter().map(|f| f.iter().copied()).collect();
        let timings = rnnt_search(
            frames.len(),
            BLANK,
            |_, _: Option<&()>| Ok(()),
            |t, ()| Ok(left[t].next().unwrap_or(BLANK)),
        )
        .unwrap();
        timings.iter().map(|t| (t.id, t.start_frame)).collect()
    }

    #[test]
    fn a_frame_emits_tokens_until_its_blank() {
        assert_eq!(
            search(&[&[4, 5], &[], &[6]]),
            [(4, 0), (5, 0), (6, 2)],
            "two tokens on frame 0, none on 1, one on 2"
        );
    }

    #[test]
    fn a_frame_emits_at_most_three_tokens() {
        assert_eq!(
            search(&[&[1, 2, 3, 4, 5], &[6]]),
            [(1, 0), (2, 0), (3, 0), (6, 1)]
        );
    }

    #[test]
    fn a_blank_keeps_the_prediction_state() {
        let mut seen = Vec::new();
        rnnt_search(
            3,
            BLANK,
            |token, fed: Option<&Vec<usize>>| {
                let mut fed = fed.cloned().unwrap_or_default();
                fed.push(token);
                Ok(fed)
            },
            |t, fed| {
                seen.push((t, fed.clone()));
                Ok(if fed.len() == 1 { 4 } else { BLANK })
            },
        )
        .unwrap();
        assert_eq!(
            seen,
            [
                (0, vec![BLANK]),
                (0, vec![BLANK, 4]),
                (1, vec![BLANK, 4]),
                (2, vec![BLANK, 4]),
            ]
        );
    }

    #[test]
    fn a_word_ends_one_40_ms_frame_after_its_last_token_starts() {
        let vocab = ["\u{2581}при", "вет", "\u{2581}мир"].map(String::from);
        let timings = rnnt_search(
            30,
            BLANK,
            |token, _| Ok(token),
            |t, last| {
                Ok(match (t, *last) {
                    (5, BLANK) => 0,
                    (10, 0) => 1,
                    (25, 1) => 2,
                    _ => BLANK,
                })
            },
        )
        .unwrap();
        let spans: Vec<(String, i32, i32)> =
            group_words_at(SECONDS_PER_ENCODER_FRAME, &vocab, &timings)
                .into_iter()
                .map(|w| {
                    let ms = |s: f32| (s * 1000.0).round() as i32;
                    (w.word, ms(w.start), ms(w.end))
                })
                .collect();
        assert_eq!(
            spans,
            [("привет".into(), 200, 440), ("мир".into(), 1000, 1040)]
        );
    }
}
