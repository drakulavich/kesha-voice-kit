use std::path::Path;

use anyhow::{Context, Result};
use ndarray::{Array1, Array2, Array3};
use ort::session::Session;
use ort::value::Value;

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
/// `language_slots` of the model's config.json, without its `kz` alias.
const LANGUAGE_SLOTS: &[(&str, usize)] = &[
    ("auto", 0),
    ("ru", 1),
    ("en", 2),
    ("kk", 3),
    ("ky", 4),
    ("uz", 5),
    ("be", 6),
    ("fr", 7),
    ("es", 8),
    ("ba", 9),
    ("ka", 10),
    ("hy", 11),
    ("ro", 12),
    ("tk", 13),
    ("az", 14),
    ("tg", 15),
    ("de", 16),
    ("it", 17),
    ("nl", 18),
    ("pl", 19),
    ("pt", 20),
    ("tt", 21),
];

/// `hint` is a code of [`LANGUAGE_SLOTS`] or a mix such as `ru-en`, which weighs its codes equally.
fn language_vector(hint: &str) -> Result<[f32; LANGUAGE_VECTOR_SIZE]> {
    let codes: Vec<&str> = hint.split('-').collect();
    let mut vector = [0.0; LANGUAGE_VECTOR_SIZE];
    for code in &codes {
        let Some((_, slot)) = LANGUAGE_SLOTS.iter().find(|(known, _)| known == code) else {
            crate::coded_bail!(
                ErrorCode::InvalidArg,
                "GigaAM does not transcribe \"{code}\""
            );
        };
        vector[*slot] = 1.0 / codes.len() as f32;
    }
    Ok(vector)
}

/// The prediction network after a token: its output, then the LSTM state.
struct Prediction {
    out: Vec<f32>,
    h: Vec<f32>,
    c: Vec<f32>,
}

pub struct GigaAmBackend {
    preprocessor: Session,
    encoder: Session,
    decoder: Session,
    joint: Session,
    vocab: Vec<String>,
    language_vector: [f32; LANGUAGE_VECTOR_SIZE],
}

impl GigaAmBackend {
    pub fn new(model_dir: &Path, hint: &str) -> Result<Self> {
        let session = |file: &str, role| load_session(&model_dir.join(file), role);
        Ok(Self {
            language_vector: language_vector(hint)?,
            preprocessor: session("gigaam_v4.onnx", "preprocessor")?,
            encoder: session("multilingual_v2_rnnt_encoder.int8.onnx", "encoder")?,
            decoder: session("multilingual_v2_rnnt_e2e_decoder.int8.onnx", "decoder")?,
            joint: session("multilingual_v2_rnnt_e2e_joint.int8.onnx", "joint")?,
            vocab: load_vocab(&model_dir.join("multilingual_v2_rnnt_e2e_vocab.txt"))?,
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
            .encoder
            .run(ort::inputs![
                "audio_signal" => Value::from_array(Array3::from_shape_vec((1, MELS, frames), features)?)?,
                "length" => Value::from_array(Array1::from_vec(vec![length as i64]))?,
                "language_vector" => Value::from_array(Array2::from_shape_vec(
                    (1, LANGUAGE_VECTOR_SIZE),
                    self.language_vector.to_vec(),
                )?)?,
            ])
            .context("Encoder inference failed")
            .coded(ErrorCode::TranscribeFailed)?;
        let (shape, encoded) = outputs["encoded"].try_extract_tensor::<f32>()?;
        let (_, encoded_len) = outputs["encoded_len"].try_extract_tensor::<i32>()?;
        Ok((
            encoded.to_vec(),
            shape[1] as usize,
            shape[2] as usize,
            encoded_len[0] as usize,
        ))
    }

    fn recognize(&mut self, samples: &[f32]) -> Result<Vec<TokenTiming>> {
        let (features, lengths) = preprocess(&mut self.preprocessor, samples)?;
        dump("features", &features);
        let (encoded, dim, stride, length) = self.encode(features, lengths[0])?;
        dump("encoded", &encoded);
        eprintln!("lengths {lengths:?} dim {dim} stride {stride} length {length}");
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
                join(joint, frame, state)
            },
        )
    }
}

fn dump(what: &str, values: &[f32]) {
    if let Some(dir) = std::env::var_os("KESHA_GIGAAM_DUMP") {
        static CALLS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = CALLS.fetch_add(1, std::sync::atomic::Ordering::Relaxed) / 2;
        let bytes: Vec<u8> = values.iter().flat_map(|v| v.to_le_bytes()).collect();
        std::fs::write(Path::new(&dir).join(format!("{n}-{what}.f32")), bytes).unwrap();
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
        .context("Decoder inference failed")
        .coded(ErrorCode::TranscribeFailed)?;
    let tensor = |name: &str| anyhow::Ok(outputs[name].try_extract_tensor::<f32>()?.1.to_vec());
    Ok(Prediction {
        out: tensor("dec")?,
        h: tensor("h")?,
        c: tensor("c")?,
    })
}

fn join(joint: &mut Session, frame: Vec<f32>, state: &Prediction) -> Result<usize> {
    let outputs = joint
        .run(ort::inputs![
            "enc" => Value::from_array(Array3::from_shape_vec((1, frame.len(), 1), frame)?)?,
            "dec" => Value::from_array(Array3::from_shape_vec(
                (1, PREDICTION_HIDDEN, 1),
                state.out.clone(),
            )?)?,
        ])
        .context("Joint inference failed")
        .coded(ErrorCode::TranscribeFailed)?;
    Ok(argmax(outputs["joint"].try_extract_tensor::<f32>()?.1))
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
        let timings = self.recognize(samples)?;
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
    use crate::errors::code_of;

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
    fn a_language_the_model_lacks_is_refused() {
        let err = language_vector("uk").unwrap_err();
        assert_eq!(code_of(&err), ErrorCode::InvalidArg, "{err:#}");
        assert!(err.to_string().contains("\"uk\""), "{err:#}");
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

    /// Token ids of onnx-asr, recorded by `tests/fixtures/regen-gigaam-reference.py`.
    /// `KESHA_GIGAAM_REFERENCE` names the directory `ci/download-gigaam.sh` fills.
    #[test]
    fn token_ids_equal_onnx_asr_on_the_reference_clips() {
        let Some(dir) = std::env::var_os("KESHA_GIGAAM_REFERENCE") else {
            eprintln!("KESHA_GIGAAM_REFERENCE is not set — skipping the GigaAM reference clips");
            return;
        };
        let dir = Path::new(&dir);
        let json = |path: &Path| -> serde_json::Value {
            let text =
                std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            serde_json::from_str(&text).unwrap()
        };

        let config = json(&dir.join("model/config.json"));
        let mut slots = config["language_slots"].as_object().unwrap().clone();
        slots.remove("kz");
        let known = LANGUAGE_SLOTS
            .iter()
            .map(|(c, s)| (c.to_string(), (*s).into()));
        assert_eq!(slots, known.collect());

        let fixture =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/gigaam-reference.json");
        let reference = json(&fixture);
        let clips = reference["clips"].as_array().unwrap();
        assert!(!clips.is_empty());
        let mut wrong = Vec::new();
        let mut backend = GigaAmBackend::new(&dir.join("model"), "auto").unwrap();
        for clip in clips {
            let (file, hint) = (
                clip["file"].as_str().unwrap(),
                clip["language"].as_str().unwrap(),
            );
            backend.language_vector = language_vector(hint).unwrap();
            let samples = audio::load_audio(&dir.join("clips").join(file)).unwrap();
            let started = std::time::Instant::now();
            let timings = backend.recognize(&samples).unwrap();
            eprintln!(
                "{file} {hint}: {:.1} s of audio in {:.2} s",
                samples.len() as f32 / 16_000.0,
                started.elapsed().as_secs_f32()
            );
            let ids: Vec<usize> = timings.iter().map(|t| t.id).collect();
            if serde_json::json!(ids) != clip["ids"] {
                wrong.push(format!(
                    "{file} as {hint}\n  engine:   {ids:?}\n  onnx-asr: {}",
                    clip["ids"]
                ));
            }
        }
        assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    }

    #[test]
    fn throwaway_one_pass() {
        let Some(dir) = std::env::var_os("KESHA_GIGAAM_REFERENCE") else {
            return;
        };
        let seconds: usize =
            std::env::var("KESHA_GIGAAM_SECONDS").map_or(10, |s| s.parse().unwrap());
        let dir = Path::new(&dir);
        let clip = audio::load_audio(&dir.join("clips/ru_ru/10088495134879972122.wav")).unwrap();
        let samples: Vec<f32> = clip
            .iter()
            .copied()
            .cycle()
            .take(seconds * 16_000)
            .collect();
        let started = std::time::Instant::now();
        let mut backend = GigaAmBackend::new(&dir.join("model"), "auto").unwrap();
        eprintln!("loaded in {:.2} s", started.elapsed().as_secs_f32());
        let started = std::time::Instant::now();
        let chunk = backend.transcribe_samples(&samples).unwrap();
        eprintln!(
            "{seconds} s in {:.2} s, {} words",
            started.elapsed().as_secs_f32(),
            chunk.words.unwrap().len()
        );
    }

    #[test]
    fn throwaway_study() {
        let Some(study) = std::env::var_os("KESHA_GIGAAM_STUDY") else {
            return;
        };
        let study = Path::new(&study);
        let model = Path::new(&std::env::var_os("KESHA_GIGAAM_REFERENCE").unwrap()).join("model");
        let mut backend = GigaAmBackend::new(&model, "auto").unwrap();
        let mut out = String::new();
        for file in std::fs::read_to_string(study.join("list.txt"))
            .unwrap()
            .lines()
        {
            let samples = audio::load_audio(&study.join(file)).unwrap();
            let started = std::time::Instant::now();
            let ids: Vec<usize> = backend
                .recognize(&samples)
                .unwrap()
                .iter()
                .map(|t| t.id)
                .collect();
            let seconds = started.elapsed().as_secs_f32();
            let sum: f64 = samples.iter().map(|s| f64::from(*s) * f64::from(*s)).sum();
            let row = serde_json::json!({"file": file, "ids": ids, "seconds": seconds, "samples": samples.len(), "energy": sum});
            out.push_str(&format!("{row}\n"));
        }
        std::fs::write(study.join("engine.jsonl"), out).unwrap();
    }
}
