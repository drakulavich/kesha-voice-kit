use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;

use anyhow::{Context, Result};
#[cfg(portable)]
use ndarray::Array1;
use ndarray::{Array2, Array3};
use ort::session::{Session, SessionOutputs};
use ort::value::{DynValue, Value};

use crate::audio;
use crate::debug::stage;
use crate::errors::{CodedContext, ErrorCode};
use crate::util::argmax;

use super::onnx::{
    detokenize, extract_encoder_frame, load_session, load_vocab, preprocess, transducer_search,
};
use super::TranscribeBackend;

const MELS: usize = 64;
const PREDICTION_HIDDEN: usize = 320;
const MAX_TOKENS_PER_STEP: usize = 3;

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
#[cfg(portable)]
const ENCODER: &str = "multilingual_v2_rnnt_encoder.int8.onnx";
const DECODER: &str = "multilingual_v2_rnnt_e2e_decoder.int8.onnx";
const JOINT: &str = "multilingual_v2_rnnt_e2e_joint.int8.onnx";
const VOCAB: &str = "multilingual_v2_rnnt_e2e_vocab.txt";

/// What `GigaAmBackend::new` loads: preprocessor, encoder, decoder, joint, vocabulary.
#[cfg(portable)]
pub const FILES: [&str; 5] = [PREPROCESSOR, ENCODER, DECODER, JOINT, VOCAB];
/// What `GigaAmBackend::new` loads besides the Core ML stages and `languages.f32`.
#[cfg(darwin_native)]
pub const FILES: [&str; 4] = [PREPROCESSOR, DECODER, JOINT, VOCAB];

/// The sessions and Core ML stages GigaAM opens once; each request brings its own language and length.
pub struct GigaAmModels {
    preprocessor: Session,
    encoder: Encoder,
    decoder: Session,
    joint: Session,
    vocab: Vec<String>,
}

impl GigaAmModels {
    pub fn open(model_dir: &Path) -> Result<Self> {
        Ok(Self {
            preprocessor: load_session(&model_dir.join(PREPROCESSOR), "preprocessor")?,
            encoder: Encoder::open(model_dir)?,
            decoder: load_session(&model_dir.join(DECODER), "decoder")?,
            joint: load_session(&model_dir.join(JOINT), "joint")?,
            vocab: load_vocab(&model_dir.join(VOCAB))?,
        })
    }
}

pub struct GigaAmBackend {
    models: Rc<RefCell<GigaAmModels>>,
    language_vector: [f32; LANGUAGE_VECTOR_SIZE],
    long_audio: bool,
}

impl GigaAmBackend {
    pub fn new(model_dir: &Path, hint: &str) -> Result<Self> {
        let language_vector = language_vector(hint)?;
        let models = Rc::new(RefCell::new(GigaAmModels::open(model_dir)?));
        Ok(Self {
            models,
            language_vector,
            long_audio: false,
        })
    }

    /// A request on models another request opened: nothing of that request comes along.
    pub fn on(models: Rc<RefCell<GigaAmModels>>, hint: &str) -> Result<Self> {
        Ok(Self {
            models,
            language_vector: language_vector(hint)?,
            long_audio: false,
        })
    }

    fn recognize(&mut self, samples: &[f32]) -> Result<Vec<usize>> {
        let mut models = self.models.borrow_mut();
        let (features, lengths) = preprocess(&mut models.preprocessor, samples)?;
        let length = valid_length(lengths.first().map(|&l| l as i64), features.len() / MELS)
            .context("preprocessor")?;
        let (encoded, dim, stride, length) = stage("encoder", || {
            models
                .encoder
                .encode(features, length, &self.language_vector, self.long_audio)
        })?;
        let GigaAmModels {
            decoder,
            joint,
            vocab,
            ..
        } = &mut *models;
        stage("decoder", || {
            rnnt_search(
                length,
                vocab.len() - 1,
                |token, state| predict(decoder, token, state),
                |t, state| {
                    let frame = extract_encoder_frame(&encoded, dim, stride, t);
                    join(joint, frame, state, vocab.len())
                },
            )
        })
    }
}

/// The ONNX encoder.
#[cfg(portable)]
struct Encoder {
    session: Session,
}

#[cfg(portable)]
impl Encoder {
    fn open(model_dir: &Path) -> Result<Self> {
        Ok(Self {
            session: load_session(&model_dir.join(ENCODER), "encoder")?,
        })
    }

    /// Encoder output, row-major `[1, D, T]`, with D, T and the valid length.
    fn encode(
        &mut self,
        features: Vec<f32>,
        length: usize,
        language_vector: &[f32; LANGUAGE_VECTOR_SIZE],
        _long_audio: bool,
    ) -> Result<(Vec<f32>, usize, usize, usize)> {
        let frames = features.len() / MELS;
        let outputs = self
            .session
            .run(ort::inputs![
                "audio_signal" => Value::from_array(Array3::from_shape_vec((1, MELS, frames), features)?)?,
                "length" => Value::from_array(Array1::from_vec(vec![length as i64]))?,
                "language_vector" => Value::from_array(Array2::from_shape_vec(
                    (1, LANGUAGE_VECTOR_SIZE),
                    language_vector.to_vec(),
                )?)?,
            ])
            .context("Encoder inference failed")?;
        let (shape, encoded) = output(&outputs, "encoded")?.try_extract_tensor::<f32>()?;
        let (_, encoded_len) = output(&outputs, "encoded_len")?.try_extract_tensor::<i32>()?;
        let (dim, stride, length) = encoder_frames(shape, encoded_len)?;
        Ok((encoded.to_vec(), dim, stride, length))
    }
}

#[cfg(darwin_native)]
use staged::Encoder;

/// Core ML compiles each function on its first run on a Mac, so install runs them all (#1831).
#[cfg(darwin_native)]
pub fn warm_up(model_dir: &Path) -> Result<()> {
    Encoder::open(model_dir)?.warm_up(&language_vector("ru")?)
}

#[cfg(darwin_native)]
mod staged {
    use std::collections::{hash_map::Entry, HashMap};
    use std::fs::File;
    use std::path::{Path, PathBuf};

    use anyhow::{Context, Result};

    use super::super::coreml::{Array, Model, Units};
    use super::super::onnx::load_failed;
    use super::super::readahead::{self, Weights};
    use super::{encoder_frames, LANGUAGE_VECTOR_SIZE, MELS};

    const LANGUAGE_ROW: usize = 128;
    const LANGUAGE_ROWS: usize = 22;
    /// The functions of each Core ML stage, by the mel frames each holds.
    const FUNCTIONS: [(&str, usize); 4] = [
        ("short", 512),
        ("main", 1024),
        ("medium", 2048),
        ("long", 3072),
    ];
    const STAGES: usize = 5;
    const ATTEMPTS: usize = 3;

    /// The stages of one function, opened for the compute units `long_audio` picks.
    type StageKey = (&'static str, bool);

    fn stage_key(function: &'static str, long_audio: bool) -> StageKey {
        (function, long_audio)
    }

    /// The staged Core ML encoder: the stages of each function opened when a clip first needs it.
    pub(super) struct Encoder {
        model_dir: PathBuf,
        table: Vec<f32>,
        stages: HashMap<StageKey, Vec<Model>>,
        /// By function, stage and units: Core ML maps a file once, also for two entries of `stages`.
        weights: HashMap<(&'static str, usize, Units), Vec<Weights>>,
    }

    impl Encoder {
        pub(super) fn open(model_dir: &Path) -> Result<Self> {
            Ok(Self {
                model_dir: model_dir.to_owned(),
                table: read_languages(&model_dir.join("languages.f32"))?,
                stages: HashMap::new(),
                weights: HashMap::new(),
            })
        }

        /// Every function once on silence, on the units audio of up to 30 s takes.
        pub(super) fn warm_up(
            &mut self,
            language_vector: &[f32; LANGUAGE_VECTOR_SIZE],
        ) -> Result<()> {
            for (function, frames) in FUNCTIONS {
                self.encode(vec![0.0; MELS * frames], frames, language_vector, false)
                    .with_context(|| format!("the {function} function"))?;
            }
            Ok(())
        }

        /// Encoder output, row-major `[1, D, T]`, with D, T and the valid length.
        pub(super) fn encode(
            &mut self,
            features: Vec<f32>,
            length: usize,
            language_vector: &[f32; LANGUAGE_VECTOR_SIZE],
            long_audio: bool,
        ) -> Result<(Vec<f32>, usize, usize, usize)> {
            let input = staged_input(&features, length)?;
            let lang = language_row(&self.table, language_vector);
            let key = stage_key(input.function, long_audio);
            let model_dir = self.model_dir.clone();
            with_retries(&model_dir, || {
                let encoded = self.run_stages(&input, &lang, key);
                if encoded.is_err() {
                    self.stages.retain(|(function, _), _| *function != key.0);
                    self.weights.retain(|(function, ..), _| *function != key.0);
                }
                encoded
            })
        }

        fn run_stages(
            &mut self,
            input: &StagedInput,
            lang: &[f32],
            key: StageKey,
        ) -> Result<(Vec<f32>, usize, usize, usize)> {
            let (_, long_audio) = key;
            let stages = match self.stages.entry(key) {
                Entry::Occupied(opened) => opened.into_mut(),
                Entry::Vacant(slot) => {
                    let mut known = readahead::mapped();
                    let models = (0..STAGES)
                        .map(|stage| {
                            let units = stage_units(stage, long_audio);
                            let path = self.model_dir.join(format!("stage-{stage:02}.mlmodelc"));
                            let model = Model::open(&path, input.function, units)?;
                            let weights = readahead::newly_mapped(&mut known);
                            if !weights.is_empty() {
                                self.weights.insert((input.function, stage, units), weights);
                            }
                            Ok(model)
                        })
                        .collect::<Result<_>>()?;
                    slot.insert(models)
                }
            };
            let weights = (0..STAGES)
                .filter_map(|stage| {
                    let units = stage_units(stage, long_audio);
                    self.weights.get(&(input.function, stage, units))
                })
                .flatten();
            let dropped: Vec<bool> = weights.map(Weights::read_ahead).collect();
            crate::dtrace!(
                "gigaam::read_ahead {} weight_files={} dropped={}",
                input.function,
                dropped.len(),
                dropped.iter().filter(|dropped| **dropped).count()
            );
            let mut values = HashMap::from([
                (
                    "features".to_owned(),
                    Array::from_f32(&[1, MELS, input.frames], &input.features)?,
                ),
                (
                    "mask".to_owned(),
                    Array::from_f32(&[1, input.frames], &input.mask)?,
                ),
                (
                    "lang".to_owned(),
                    Array::from_f32(&[1, LANGUAGE_ROW], lang)?,
                ),
            ]);
            for stage in stages.iter() {
                let names = stage.input_names();
                let inputs = names
                    .iter()
                    .map(|name| {
                        let value = values
                            .get(name)
                            .with_context(|| format!("no value for input {name}"))?;
                        Ok((name.as_str(), value))
                    })
                    .collect::<Result<Vec<_>>>()?;
                let outputs = stage.predict(&inputs)?;
                values.extend(outputs);
            }
            let encoded = values.get("encoded").context("no output encoded")?;
            let shape: Vec<i64> = encoded.shape().iter().map(|&n| n as i64).collect();
            let (dim, frames, length) = encoder_frames(&shape, &[input.valid as i32])?;
            Ok((encoded.to_f32()?, dim, frames, length))
        }
    }

    /// The GPU takes longer to load than it saves on up to 30 s of audio. Stage 1 is for the CPU alone.
    fn stage_units(stage: usize, long_audio: bool) -> Units {
        if long_audio && stage != 1 {
            Units::CpuAndGpu
        } else {
            Units::Cpu
        }
    }

    /// Processes that prepare the model together break its Core ML cache, so repeats take turns (#1801).
    fn with_retries<T>(model_dir: &Path, mut attempt: impl FnMut() -> Result<T>) -> Result<T> {
        let mut turn = None;
        for _ in 1..ATTEMPTS {
            match attempt() {
                Ok(value) => return Ok(value),
                Err(err) => crate::dtrace!("gigaam::encode failed, trying again: {err:#}"),
            }
            turn = turn.or_else(|| wait_for_turn(model_dir));
        }
        attempt()
    }

    fn wait_for_turn(model_dir: &Path) -> Option<File> {
        let dir = File::open(model_dir).ok()?;
        dir.lock().ok()?;
        Some(dir)
    }

    /// The inputs of the staged encoder for a clip of n mel frames.
    struct StagedInput {
        function: &'static str,
        frames: usize,
        /// Row-major `[64 × F]`: each mel row zero-padded along time.
        features: Vec<f32>,
        mask: Vec<f32>,
        valid: usize,
    }

    /// `features` row-major `[64 × n]` with `length` real frames.
    fn staged_input(features: &[f32], length: usize) -> Result<StagedInput> {
        let n = features.len() / MELS;
        let &(function, frames) = FUNCTIONS
            .iter()
            .find(|(_, frames)| *frames >= n)
            .with_context(|| {
                let (_, longest) = FUNCTIONS[FUNCTIONS.len() - 1];
                format!("{n} mel frames is more than the {longest} the Core ML encoder holds")
            })?;
        let mut padded = vec![0.0; MELS * frames];
        for (row, mel) in padded
            .chunks_exact_mut(frames)
            .zip(features.chunks_exact(n))
        {
            row[..n].copy_from_slice(mel);
        }
        Ok(StagedInput {
            function,
            frames,
            features: padded,
            mask: (0..frames)
                .map(|t| if t < length { 1.0 } else { 0.0 })
                .collect(),
            valid: length.div_ceil(4),
        })
    }

    /// The rows of `languages.f32`: 22 rows of 128 little-endian fp32 values.
    fn read_languages(path: &Path) -> Result<Vec<f32>> {
        let bytes = std::fs::read(path).map_err(|error| load_failed(path, error))?;
        let size = LANGUAGE_ROWS * LANGUAGE_ROW * 4;
        if bytes.len() != size {
            return Err(load_failed(
                path,
                format!("{} bytes, not {size}", bytes.len()),
            ));
        }
        let (values, _) = bytes.as_chunks::<4>();
        Ok(values
            .iter()
            .map(|&value| f32::from_le_bytes(value))
            .collect())
    }

    /// The rows of `table` weighed by `language_vector`: a row for one language, the mean for a mix.
    fn language_row(table: &[f32], language_vector: &[f32; LANGUAGE_VECTOR_SIZE]) -> Vec<f32> {
        let mut mean = vec![0.0; LANGUAGE_ROW];
        let (rows, _) = table.as_chunks::<LANGUAGE_ROW>();
        for (&weight, row) in language_vector.iter().zip(rows) {
            for (sum, value) in mean.iter_mut().zip(row) {
                *sum += weight * value;
            }
        }
        mean
    }

    #[cfg(test)]
    mod tests {
        use super::super::language_vector;
        use super::*;
        use crate::errors::{CodedError, ErrorCode};

        fn chosen(frames: usize) -> (&'static str, usize) {
            let input = staged_input(&vec![0.5; MELS * frames], frames).unwrap();
            (input.function, input.frames)
        }

        #[test]
        fn a_clip_goes_to_the_smallest_function_that_holds_it() {
            assert_eq!(chosen(512), ("short", 512));
            assert_eq!(chosen(513), ("main", 1024));
            assert_eq!(chosen(1024), ("main", 1024));
            assert_eq!(chosen(1025), ("medium", 2048));
            assert_eq!(chosen(2048), ("medium", 2048));
            assert_eq!(chosen(2049), ("long", 3072));
            assert_eq!(chosen(3072), ("long", 3072));
        }

        #[test]
        fn a_short_clip_after_a_long_one_opens_stages_of_its_own() {
            assert_ne!(stage_key("short", true), stage_key("short", false));
            let (_, long_audio) = stage_key("short", false);
            assert_eq!(stage_units(0, long_audio), Units::Cpu);
        }

        #[test]
        fn only_long_audio_takes_the_gpu_and_never_for_stage_1() {
            use Units::{Cpu, CpuAndGpu};
            let units = |long_audio| [0, 1, 2, 3, 4].map(|stage| stage_units(stage, long_audio));
            assert_eq!(units(false), [Cpu; 5]);
            assert_eq!(
                units(true),
                [CpuAndGpu, Cpu, CpuAndGpu, CpuAndGpu, CpuAndGpu]
            );
        }

        #[test]
        fn a_failed_encode_is_tried_three_times_and_the_repeats_hold_the_lock() {
            let dir = tempfile::tempdir().unwrap();
            let run = |failures: usize| {
                let mut held = Vec::new();
                let result = with_retries(dir.path(), || {
                    held.push(File::open(dir.path()).unwrap().try_lock().is_err());
                    anyhow::ensure!(held.len() > failures, "failure {}", held.len());
                    Ok("encoded")
                });
                (result.map_err(|err| err.to_string()), held)
            };
            assert_eq!(run(0), (Ok("encoded"), vec![false]));
            assert_eq!(run(2), (Ok("encoded"), vec![false, true, true]));
            assert_eq!(
                run(3),
                (Err("failure 3".to_owned()), vec![false, true, true])
            );
        }

        #[test]
        fn a_lock_that_cannot_be_taken_does_not_stop_the_repeat() {
            let dir = tempfile::tempdir().unwrap();
            let mut calls = 0;
            let result = with_retries(&dir.path().join("missing"), || {
                calls += 1;
                anyhow::ensure!(calls > 1, "failure {calls}");
                Ok("encoded")
            });
            assert_eq!(result.unwrap(), "encoded");
        }

        #[test]
        fn a_clip_longer_than_the_longest_function_is_an_error() {
            let error = staged_input(&vec![0.5; MELS * 3073], 3073).err().unwrap();
            assert_eq!(
                error.to_string(),
                "3073 mel frames is more than the 3072 the Core ML encoder holds"
            );
        }

        #[test]
        fn each_mel_row_is_padded_along_time_and_the_mask_marks_the_real_frames() {
            let features: Vec<f32> = (1..=192).map(|v| v as f32).collect();
            let input = staged_input(&features, 3).unwrap();
            assert_eq!(input.features.len(), 64 * 512);
            assert_eq!(input.features[0..3], [1.0, 2.0, 3.0]);
            assert!(input.features[3..512].iter().all(|&v| v == 0.0));
            assert_eq!(input.features[512..515], [4.0, 5.0, 6.0]);
            assert!(input.features[515..1024].iter().all(|&v| v == 0.0));
            assert_eq!(
                input.features[63 * 512..63 * 512 + 3],
                [190.0, 191.0, 192.0]
            );
            assert!(input.features[63 * 512 + 3..].iter().all(|&v| v == 0.0));
            assert_eq!(input.mask.len(), 512);
            assert_eq!(input.mask[0..3], [1.0, 1.0, 1.0]);
            assert!(input.mask[3..].iter().all(|&v| v == 0.0));
        }

        #[test]
        fn a_clip_of_513_frames_has_129_valid_encoder_frames() {
            assert_eq!(
                staged_input(&vec![0.5; MELS * 513], 513).unwrap().valid,
                129
            );
        }

        /// The real layout, zero but for row 1 (`ru`), all 1.0, and row 2 (`en`), all 3.0 with 7.0 last.
        fn table_file(dir: &Path) -> PathBuf {
            let mut table = vec![0.0f32; 22 * 128];
            table[128..256].fill(1.0);
            table[256..384].fill(3.0);
            table[383] = 7.0;
            let path = dir.join("languages.f32");
            let bytes: Vec<u8> = table.iter().flat_map(|v| v.to_le_bytes()).collect();
            std::fs::write(&path, bytes).unwrap();
            path
        }

        #[test]
        fn a_language_is_its_row_and_a_mix_is_the_mean_of_its_rows() {
            let dir = tempfile::tempdir().unwrap();
            let table = read_languages(&table_file(dir.path())).unwrap();
            let row = |hint: &str| language_row(&table, &language_vector(hint).unwrap());
            assert_eq!(row("ru"), vec![1.0; 128]);
            let mut mean = vec![2.0; 128];
            mean[127] = 4.0;
            assert_eq!(row("ru-en"), mean);
            assert_eq!(
                language_vector("xx").err().unwrap().to_string(),
                "GigaAM has no language slot for xx"
            );
        }

        #[test]
        fn a_language_table_of_another_size_does_not_load() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("languages.f32");
            std::fs::write(&path, vec![0u8; 11_260]).unwrap();
            let error = read_languages(&path).err().unwrap();
            let message = format!("{error:#}");
            assert!(message.contains("11260 bytes, not 11264"), "{message}");
            assert_eq!(
                error.downcast_ref::<CodedError>().map(|e| e.code),
                Some(ErrorCode::ModelLoad)
            );
        }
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
) -> Result<Vec<usize>> {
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
    fn transcribe(&mut self, audio_path: &Path) -> Result<String> {
        self.transcribe_samples(&audio::load_audio(audio_path)?)
    }

    fn transcribe_samples(&mut self, samples: &[f32]) -> Result<String> {
        super::ensure_transcribable(samples)?;
        let ids = self.recognize(samples).coded(ErrorCode::TranscribeFailed)?;
        Ok(detokenize(&self.models.borrow().vocab, &ids))
    }

    fn expect_long_audio(&mut self) {
        self.long_audio = true;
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
    fn search(frames: &[&[usize]]) -> Vec<usize> {
        let mut left: Vec<_> = frames.iter().map(|f| f.iter().copied()).collect();
        rnnt_search(
            frames.len(),
            BLANK,
            |_, _: Option<&()>| Ok(()),
            |t, ()| Ok(left[t].next().unwrap_or(BLANK)),
        )
        .unwrap()
    }

    #[test]
    fn a_frame_emits_tokens_until_its_blank() {
        assert_eq!(
            search(&[&[4, 5], &[], &[6]]),
            [4, 5, 6],
            "two tokens on frame 0, none on 1, one on 2"
        );
    }

    #[test]
    fn a_frame_emits_at_most_three_tokens() {
        assert_eq!(search(&[&[1, 2, 3, 4, 5], &[6]]), [1, 2, 3, 6]);
    }

    #[test]
    fn each_token_is_predicted_from_the_one_before_it() {
        let tokens = rnnt_search(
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
        assert_eq!(tokens, [0, 1, 2]);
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
}
