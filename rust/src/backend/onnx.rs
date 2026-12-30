use std::path::Path;

use anyhow::{Context, Result};
use ndarray::{Array1, Array2};
use ort::session::{builder::SessionBuilder, Session};
use ort::value::Value;

#[cfg(portable)]
use crate::audio;
use crate::debug::stage;
use crate::errors::{CodedContext, ErrorCode};
#[cfg(portable)]
use crate::util::argmax;

#[cfg(portable)]
use super::TranscribeBackend;

pub(super) fn load_failed(path: &Path, cause: impl std::fmt::Display) -> anyhow::Error {
    anyhow::Error::new(crate::errors::CodedError {
        code: ErrorCode::ModelLoad,
        message: format!(
            "failed to load {} ({cause}): run `kesha install --no-cache`",
            path.display()
        ),
    })
}

fn session_builder(role: &str) -> Result<SessionBuilder> {
    crate::ort_env::session_builder()
        .with_context(|| format!("Failed to create {role} session builder"))
        .coded(ErrorCode::ModelLoad)
}

pub(super) fn load_session(path: &Path, role: &str) -> Result<Session> {
    session_builder(role)?
        .commit_from_file(path)
        .map_err(|e| load_failed(path, e))
}

/// The file is published already optimised (#1976); at the default level it gives other numbers than the measured ones.
#[cfg(portable)]
fn load_optimized_session(path: &Path, role: &str) -> Result<Session> {
    use ort::session::builder::GraphOptimizationLevel;

    session_builder(role)?
        .with_optimization_level(GraphOptimizationLevel::Disable)
        .map_err(|e| load_failed(path, e))?
        .commit_from_file(path)
        .map_err(|e| load_failed(path, e))
}

#[cfg(portable)]
const DECODER_LAYERS: usize = 2;
#[cfg(portable)]
const DECODER_HIDDEN: usize = 640;
#[cfg(portable)]
const MAX_TOKENS_PER_STEP: usize = 10;

#[cfg(portable)]
pub struct OnnxBackend {
    preprocessor: Session,
    encoder: Session,
    decoder: Session,
    vocab: Vec<String>,
    blank_id: usize,
}

#[cfg(portable)]
impl OnnxBackend {
    pub fn new(model_path: &Path) -> Result<Self> {
        let preprocessor = load_session(&model_path.join("nemo128.onnx"), "preprocessor")?;
        let encoder = load_optimized_session(&model_path.join("encoder-model.onnx"), "encoder")?;
        let decoder = load_session(&model_path.join("decoder_joint-model.onnx"), "decoder")?;

        let vocab = load_vocab(&model_path.join("vocab.txt"))?;

        let blank_id = vocab.len() - 1;

        Ok(Self {
            preprocessor,
            encoder,
            decoder,
            vocab,
            blank_id,
        })
    }

    fn encode(
        &mut self,
        features_data: &[f32],
        features_lens: &[usize],
    ) -> Result<(Vec<f32>, Vec<usize>, Vec<usize>)> {
        // Reconstruct features as [1, 128, T]
        let total = features_data.len();
        let t = total / 128;
        let audio_signal =
            ndarray::Array3::<f32>::from_shape_vec((1, 128, t), features_data.to_vec())
                .context("Failed to reshape features to [1, 128, T]")?;
        let length = Array1::<i64>::from_vec(features_lens.iter().map(|&x| x as i64).collect());

        let audio_signal_value =
            Value::from_array(audio_signal).context("Failed to create audio_signal Value")?;
        let length_value = Value::from_array(length).context("Failed to create length Value")?;

        let outputs = self
            .encoder
            .run(ort::inputs![
                "audio_signal" => audio_signal_value,
                "length" => length_value,
            ])
            .context("Encoder inference failed")
            .coded(ErrorCode::TranscribeFailed)?;

        // Output: logits [1, D, T'] and encoded_lengths [1]
        let (logits_shape_raw, logits_raw) = outputs[0]
            .try_extract_tensor::<f32>()
            .context("Failed to extract logits tensor")?;
        let logits_shape: Vec<usize> = logits_shape_raw.iter().map(|&x| x as usize).collect();
        let logits_data: Vec<f32> = logits_raw.to_vec();

        let (_enc_shape, enc_raw) = outputs[1]
            .try_extract_tensor::<i64>()
            .context("Failed to extract encoded_lengths tensor")?;
        let enc_lens: Vec<usize> = enc_raw.iter().map(|&x| x as usize).collect();

        Ok((logits_data, logits_shape, enc_lens))
    }

    fn decode_step(
        &mut self,
        encoder_frame: &[f32],
        target: i32,
        state1: &[f32],
        state2: &[f32],
    ) -> Result<(Vec<f32>, Vec<f32>, Vec<f32>)> {
        let d = encoder_frame.len();

        // encoder_outputs: [1, D, 1]
        let enc_arr = ndarray::Array3::<f32>::from_shape_vec((1, d, 1), encoder_frame.to_vec())?;
        let enc_val = Value::from_array(enc_arr)?;

        // targets: [1, 1]
        let targets_arr = ndarray::Array2::<i32>::from_shape_vec((1, 1), vec![target])?;
        let targets_val = Value::from_array(targets_arr)?;

        // target_length: [1]
        let target_len_arr = Array1::<i32>::from_vec(vec![1]);
        let target_len_val = Value::from_array(target_len_arr)?;

        // input_states_1: [DECODER_LAYERS, 1, DECODER_HIDDEN]
        let state1_arr = ndarray::Array3::<f32>::from_shape_vec(
            (DECODER_LAYERS, 1, DECODER_HIDDEN),
            state1.to_vec(),
        )?;
        let state1_val = Value::from_array(state1_arr)?;

        // input_states_2: [DECODER_LAYERS, 1, DECODER_HIDDEN]
        let state2_arr = ndarray::Array3::<f32>::from_shape_vec(
            (DECODER_LAYERS, 1, DECODER_HIDDEN),
            state2.to_vec(),
        )?;
        let state2_val = Value::from_array(state2_arr)?;

        let outputs = self
            .decoder
            .run(ort::inputs![
                "encoder_outputs" => enc_val,
                "targets" => targets_val,
                "target_length" => target_len_val,
                "input_states_1" => state1_val,
                "input_states_2" => state2_val,
            ])
            .context("Decoder inference failed")
            .coded(ErrorCode::TranscribeFailed)?;

        // Output order varies by model version; disambiguate by tensor rank.
        // Rank-2 → joint logits; rank-3 with dim-0 == DECODER_LAYERS → recurrent state.
        let (output_data, new_s1, new_s2) = classify_decoder_outputs(&outputs)?;

        Ok((output_data, new_s1, new_s2))
    }

    fn greedy_decode(
        &mut self,
        encoder_data: &[f32],
        encoder_dim: usize,
        encoder_length: usize,
    ) -> Result<Vec<usize>> {
        let blank_id = self.blank_id;
        let vocab_size = self.vocab.len();
        greedy_search(
            encoder_data,
            encoder_dim,
            encoder_length,
            blank_id,
            vocab_size,
            |frame, last_token, state1, state2| self.decode_step(frame, last_token, state1, state2),
        )
    }

    fn detokenize(&self, token_ids: &[usize]) -> String {
        detokenize(&self.vocab, token_ids)
    }
}

/// Mel features, row-major `[1, mels, T]`, and their lengths. NeMo's and GigaAM's graphs share this interface.
pub(super) fn preprocess(
    preprocessor: &mut Session,
    audio_samples: &[f32],
) -> Result<(Vec<f32>, Vec<usize>)> {
    let num_samples = audio_samples.len();

    let waveforms = Array2::<f32>::from_shape_vec((1, num_samples), audio_samples.to_vec())
        .context("Failed to create waveforms tensor")?;
    let waveforms_lens = Array1::<i64>::from_vec(vec![num_samples as i64]);

    let waveforms_value =
        Value::from_array(waveforms).context("Failed to create waveforms Value")?;
    let waveforms_lens_value =
        Value::from_array(waveforms_lens).context("Failed to create waveforms_lens Value")?;

    let outputs = stage("mel", || {
        preprocessor.run(ort::inputs![
            "waveforms" => waveforms_value,
            "waveforms_lens" => waveforms_lens_value,
        ])
    })
    .context("Preprocessor inference failed")
    .coded(ErrorCode::TranscribeFailed)?;

    let (_, features_data) = outputs[0]
        .try_extract_tensor::<f32>()
        .context("Failed to extract features tensor")?;
    let features_data: Vec<f32> = features_data.to_vec();

    let (_lens_shape, lens_data) = outputs[1]
        .try_extract_tensor::<i64>()
        .context("Failed to extract features_lens tensor")?;
    let lens: Vec<usize> = lens_data.iter().map(|&x| x as usize).collect();

    Ok((features_data, lens))
}

#[cfg(portable)]
impl TranscribeBackend for OnnxBackend {
    fn transcribe(&mut self, audio_path: &Path) -> Result<String> {
        let audio_samples = audio::load_audio(audio_path)?;
        self.transcribe_samples(&audio_samples)
    }

    fn transcribe_samples(&mut self, audio_samples: &[f32]) -> Result<String> {
        super::ensure_transcribable(audio_samples)?;

        let (features_data, features_lens) = preprocess(&mut self.preprocessor, audio_samples)?;
        let (logits_data, logits_shape, encoded_lengths) =
            stage("encoder", || self.encode(&features_data, &features_lens))?;

        // logits_shape: [1, D, T']
        let encoder_dim = logits_shape[1];
        let encoder_length = encoded_lengths[0].min(logits_shape[2]);

        let ids = stage("decoder", || {
            self.greedy_decode(&logits_data, encoder_dim, encoder_length)
        })?;
        Ok(self.detokenize(&ids))
    }
}

// ---------------------------------------------------------------------------
// Pure helpers (no Session access)
// ---------------------------------------------------------------------------

fn text_piece(vocab: &[String], id: usize) -> Option<&String> {
    vocab.get(id).filter(|piece| *piece != "<unk>")
}

pub(super) fn detokenize(vocab: &[String], token_ids: &[usize]) -> String {
    let text: String = token_ids
        .iter()
        .filter_map(|&id| text_piece(vocab, id))
        .map(|t| t.replace('\u{2581}', " "))
        .collect();
    text.trim().to_string()
}

/// Extracts one encoder frame: encoder_data is row-major [1, D, T'], so
/// element [0, d, t] = d * T' + t.
pub(super) fn extract_encoder_frame(
    encoder_data: &[f32],
    encoder_dim: usize,
    encoder_length: usize,
    t: usize,
) -> Vec<f32> {
    (0..encoder_dim)
        .map(|d| encoder_data[d * encoder_length + t])
        .collect()
}

/// Classifies raw decoder outputs by tensor rank/shape and returns
/// (joint_logits, state1, state2).  Output order varies by model version.
#[cfg(portable)]
fn classify_decoder_outputs(
    outputs: &ort::session::SessionOutputs,
) -> Result<(Vec<f32>, Vec<f32>, Vec<f32>)> {
    let mut output_data: Option<Vec<f32>> = None;
    let mut new_s1: Option<Vec<f32>> = None;
    let mut new_s2: Option<Vec<f32>> = None;

    for (_name, out) in outputs.iter() {
        let Ok((shape, data)) = out.try_extract_tensor::<f32>() else {
            continue;
        };
        let shape_vec: Vec<usize> = shape.iter().map(|&x| x as usize).collect();
        let data_vec: Vec<f32> = data.to_vec();

        if shape_vec.len() == 2 && output_data.is_none() {
            output_data = Some(data_vec);
        } else if shape_vec.len() == 3 && shape_vec[0] == DECODER_LAYERS {
            if new_s1.is_none() {
                new_s1 = Some(data_vec);
            } else if new_s2.is_none() {
                new_s2 = Some(data_vec);
            }
        } else if output_data.is_none() {
            output_data = Some(data_vec);
        }
    }

    let output_data = output_data.context("No decoder output tensor found")?;
    let new_state1 = new_s1.context("No output_states_1 tensor found")?;
    let new_state2 = new_s2.context("No output_states_2 tensor found")?;
    Ok((output_data, new_state1, new_state2))
}

/// Greedy transducer search, as NeMo and onnx-asr decode. `step` scores the
/// encoder frame it is given and answers `(token, duration)`: duration 0 stays on
/// the frame until a blank or the cap.
pub(super) fn transducer_search(
    encoder_length: usize,
    blank_id: usize,
    max_tokens_per_step: usize,
    mut step: impl FnMut(usize) -> Result<(usize, usize)>,
) -> Result<Vec<usize>> {
    let mut tokens = Vec::new();
    let mut t = 0;
    let mut emitted = 0;

    while t < encoder_length {
        let (token, duration) = step(t)?;
        if token != blank_id {
            tokens.push(token);
            emitted += 1;
        }
        if duration > 0 || token == blank_id || emitted == max_tokens_per_step {
            t += duration.max(1);
            emitted = 0;
        }
    }
    Ok(tokens)
}

/// TDT greedy search over pre-computed encoder frames. `step` runs one decoder
/// inference (`(frame, last_token, state1, state2)` → `(joint_output, new_state1, new_state2)`); injecting it keeps the
/// search testable without an ONNX session.
#[cfg(portable)]
fn greedy_search<F>(
    encoder_data: &[f32],
    encoder_dim: usize,
    encoder_length: usize,
    blank_id: usize,
    vocab_size: usize,
    mut step: F,
) -> Result<Vec<usize>>
where
    F: FnMut(&[f32], i32, &[f32], &[f32]) -> Result<(Vec<f32>, Vec<f32>, Vec<f32>)>,
{
    let state_size = DECODER_LAYERS * DECODER_HIDDEN;
    let mut state1 = vec![0.0; state_size];
    let mut state2 = vec![0.0; state_size];
    let mut last_token = blank_id as i32;
    transducer_search(encoder_length, blank_id, MAX_TOKENS_PER_STEP, |t| {
        let frame = extract_encoder_frame(encoder_data, encoder_dim, encoder_length, t);
        let (output, new_state1, new_state2) = step(&frame, last_token, &state1, &state2)?;
        if output.len() <= vocab_size {
            crate::coded_bail!(
                ErrorCode::ModelLoad,
                "joint output has {} logits, expected token logits ({}) plus TDT \
                 duration logits: the decoder checkpoint is wrong or truncated; \
                 run `kesha install --no-cache`",
                output.len(),
                vocab_size
            );
        }
        let token = argmax(&output[..vocab_size]);
        let duration = argmax(&output[vocab_size..]);

        // A blank leaves the prediction network where it was, as in NeMo.
        if token != blank_id {
            state1 = new_state1;
            state2 = new_state2;
            last_token = token as i32;
        }
        Ok((token, duration))
    })
}

/// Load vocab.txt: each line has "token id" format, or just one token per line.
pub(super) fn load_vocab(path: &Path) -> Result<Vec<String>> {
    read_vocab(path).map_err(|e| load_failed(path, format!("{e:#}")))
}

fn read_vocab(path: &Path) -> Result<Vec<String>> {
    let content = std::fs::read_to_string(path)
        .with_context(|| format!("Cannot read vocab file: {}", path.display()))?;

    let mut vocab: Vec<String> = Vec::new();

    for line in content.lines() {
        if line.is_empty() {
            continue;
        }
        // Try "token id" format first (matching TS tokenizer)
        if let Some(last_space) = line.rfind(' ') {
            let token = &line[..last_space];
            let id_str = &line[last_space + 1..];
            if let Ok(id) = id_str.parse::<usize>() {
                if id >= vocab.len() {
                    vocab.resize(id + 1, String::new());
                }
                vocab[id] = token.to_string();
                continue;
            }
        }
        // Fallback: one token per line, index = line number
        vocab.push(line.to_string());
    }

    if vocab.is_empty() {
        anyhow::bail!("Vocab file is empty: {}", path.display());
    }

    Ok(vocab)
}

// ---------------------------------------------------------------------------
// Unit tests for pure helpers
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn vocab_of(tokens: &[&str]) -> Vec<String> {
        tokens.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn detokenize_sentencepiece_underscore() {
        // U+2581 marks a leading space in SentencePiece tokens
        let vocab = vocab_of(&["h", "e", "l", "l", "o", "\u{2581}w", "o", "r", "l", "d"]);
        assert_eq!(
            detokenize(&vocab, &[0, 1, 2, 2, 4, 5, 6, 7, 2, 9]),
            "hello world"
        );
    }

    #[test]
    fn detokenize_trims_leading_space() {
        let vocab = vocab_of(&["\u{2581}hi"]);
        assert_eq!(detokenize(&vocab, &[0]), "hi");
    }

    #[test]
    fn detokenize_out_of_range_ids_skipped() {
        let vocab = vocab_of(&["a", "b"]);
        // id 99 is out of range → filtered out
        assert_eq!(detokenize(&vocab, &[0, 99, 1]), "ab");
    }

    #[test]
    fn detokenize_drops_unk() {
        let vocab = vocab_of(&[
            "<unk>",
            "\u{2581}Слово",
            "\u{2581}",
            "цивилизация",
            "\u{2581}происходит",
        ]);
        assert_eq!(
            detokenize(&vocab, &[1, 2, 0, 3, 0, 4]),
            "Слово цивилизация происходит"
        );
    }

    #[test]
    fn extract_encoder_frame_layout() {
        // encoder_data is row-major [1, D=2, T'=3]:
        // d=0: [10, 11, 12], d=1: [20, 21, 22]
        let encoder_data = vec![10.0f32, 11.0, 12.0, 20.0, 21.0, 22.0];
        assert_eq!(
            extract_encoder_frame(&encoder_data, 2, 3, 0),
            vec![10.0, 20.0]
        );
        assert_eq!(
            extract_encoder_frame(&encoder_data, 2, 3, 1),
            vec![11.0, 21.0]
        );
        assert_eq!(
            extract_encoder_frame(&encoder_data, 2, 3, 2),
            vec![12.0, 22.0]
        );
    }

    #[test]
    fn extract_encoder_frame_single_dim() {
        let encoder_data = vec![7.0f32, 8.0, 9.0]; // D=1, T'=3
        assert_eq!(extract_encoder_frame(&encoder_data, 1, 3, 2), vec![9.0]);
    }

    #[cfg(portable)]
    type StepOutput = Result<(Vec<f32>, Vec<f32>, Vec<f32>)>;

    /// Fake decoder step: fixed token logits + duration logits, empty states.
    #[cfg(portable)]
    fn fixed_step(
        token_logits: Vec<f32>,
        duration_logits: Vec<f32>,
    ) -> impl FnMut(&[f32], i32, &[f32], &[f32]) -> StepOutput {
        move |_frame, _last, _s1, _s2| {
            let mut out = token_logits.clone();
            out.extend_from_slice(&duration_logits);
            Ok((out, Vec::new(), Vec::new()))
        }
    }

    #[test]
    #[cfg(portable)]
    fn greedy_search_empty_encoder_returns_empty() {
        let out = greedy_search(&[], 1, 0, 0, 4, |_, _, _, _| {
            panic!("step must not run for empty input")
        })
        .unwrap();
        assert!(out.is_empty());
    }

    #[test]
    #[cfg(portable)]
    fn greedy_search_blank_dominant_yields_no_tokens() {
        let encoder = vec![0.0f32; 3];
        let step = fixed_step(vec![10.0, 0.0, 0.0, 0.0], vec![0.0, 10.0]);
        let out = greedy_search(&encoder, 1, 3, 0, 4, step).unwrap();
        assert!(out.is_empty(), "blank-dominant logits produced {out:?}");
    }

    #[test]
    #[cfg(portable)]
    fn greedy_search_emits_best_token_per_frame() {
        let encoder = vec![0.0f32; 2];
        let step = fixed_step(vec![0.0, 1.0, 10.0, 0.0], vec![0.0, 10.0]);
        let out = greedy_search(&encoder, 1, 2, 0, 4, step).unwrap();
        assert_eq!(out, [2, 2]);
    }

    #[test]
    #[cfg(portable)]
    fn greedy_search_caps_tokens_per_frame_at_duration_zero() {
        let step = |frame: &[f32], _: i32, s1: &[f32], s2: &[f32]| {
            let mut joint = vec![0.0; 6];
            joint[frame[0] as usize] = 10.0;
            joint[4] = 10.0;
            Ok((joint, s1.to_vec(), s2.to_vec()))
        };
        let out = greedy_search(&[1.0, 2.0], 1, 2, 0, 4, step).unwrap();
        assert_eq!(out, [[1; 10], [2; 10]].concat());
    }

    #[test]
    #[cfg(portable)]
    fn greedy_search_blank_with_duration_zero_still_advances() {
        let encoder = vec![0.0f32; 2];
        let mut calls = 0;
        let out = greedy_search(&encoder, 1, 2, 0, 4, |_, _, _, _| {
            calls += 1;
            assert!(calls <= 10, "blank with duration 0 did not advance");
            Ok((vec![10.0, 0.0, 0.0, 0.0, 10.0, 0.0], Vec::new(), Vec::new()))
        })
        .unwrap();
        assert!(out.is_empty());
        assert_eq!(calls, 2);
    }

    #[test]
    #[cfg(portable)]
    fn greedy_search_blank_skips_the_predicted_duration() {
        // One-dimensional frames holding their own index; duration argmax is 2.
        let encoder = vec![0.0f32, 1.0, 2.0, 3.0];
        let mut seen = Vec::new();
        greedy_search(&encoder, 1, 4, 0, 4, |frame, _, _, _| {
            seen.push(frame[0]);
            Ok((
                vec![10.0, 0.0, 0.0, 0.0, 0.0, 0.0, 10.0],
                Vec::new(),
                Vec::new(),
            ))
        })
        .unwrap();
        assert_eq!(seen, vec![0.0, 2.0]);
    }

    #[test]
    #[cfg(portable)]
    fn greedy_search_keeps_decoder_state_and_last_token_across_blanks() {
        // Frame 0 emits token 2 with state 1.0; frame 1 is blank with state 9.0,
        // so frame 2 must still see token 2 and state 1.0.
        let encoder = vec![0.0f32, 1.0, 2.0];
        let mut calls: Vec<(f32, i32, f32, f32)> = Vec::new();
        let out = greedy_search(&encoder, 1, 3, 0, 4, |frame, last, s1, s2| {
            calls.push((frame[0], last, s1[0], s2[0]));
            let (token, state) = if frame[0] == 0.0 { (2, 1.0) } else { (0, 9.0) };
            let mut output = vec![0.0; 4];
            output[token] = 10.0;
            output.extend([0.0, 10.0]);
            let state = vec![state; DECODER_LAYERS * DECODER_HIDDEN];
            Ok((output, state.clone(), state))
        })
        .unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(
            calls,
            vec![(0.0, 0, 0.0, 0.0), (1.0, 2, 1.0, 1.0), (2.0, 2, 1.0, 1.0)]
        );
    }

    #[test]
    #[cfg(portable)]
    fn greedy_search_bails_on_missing_duration_logits() {
        let encoder = vec![0.0f32; 1];
        // Shorter than the vocab, and exactly the vocab with no duration head:
        // both mean a non-TDT or truncated decoder and must fail loudly.
        for len in [3usize, 8] {
            let err = greedy_search(&encoder, 1, 1, 0, 8, |_, _, _, _| {
                Ok((vec![0.0; len], Vec::new(), Vec::new()))
            })
            .unwrap_err();
            assert!(err.to_string().contains("joint output"), "len={len}: {err}");
        }
    }
}
