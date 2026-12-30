use crate::audio;
use crate::coded_bail;
use crate::debug::stage;
use crate::errors::{CodedContext, ErrorCode};
use crate::models;
use anyhow::{Context, Result};
use serde::Serialize;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct LangDetectResult {
    pub code: String,
    pub confidence: f32,
}

/// What detection heard: the top label and the probability of every label.
#[derive(Clone, Debug, PartialEq)]
pub struct Detection {
    pub top: LangDetectResult,
    pub probabilities: Vec<(String, f32)>,
}

impl Detection {
    pub fn share_of(&self, codes: &[&str]) -> f32 {
        self.probabilities
            .iter()
            .filter(|(code, _)| codes.contains(&code.as_str()))
            .map(|(_, p)| p)
            .sum()
    }
}

pub const MAX_SECONDS: f32 = 10.0;

/// Lang-id inside `transcribe`, whose stderr must stay events only: onnxruntime's own lines come back as warn events.
pub fn detect_for_routing(audio_path: &str) -> Result<Detection> {
    #[cfg(any(darwin_native, all(system_kokoro, target_arch = "aarch64")))]
    {
        crate::fluid_stderr::with_relayed_stderr(|| detect_audio_language(audio_path))
    }
    #[cfg(not(any(darwin_native, all(system_kokoro, target_arch = "aarch64"))))]
    {
        detect_audio_language(audio_path)
    }
}

/// The ECAPA session and its labels.
pub struct LangIdModel {
    session: std::cell::RefCell<ort::session::Session>,
    labels: Vec<String>,
}

impl LangIdModel {
    fn open() -> Result<Self> {
        let dir = lang_id_model_dir(models::cache_dir())?;
        let session = crate::ort_env::session_builder()
            .context("failed to create lang-id session builder")
            .coded(ErrorCode::ModelLoad)?
            .commit_from_file(dir.join("lang-id-ecapa.onnx"))
            .context("failed to load lang-id model")
            .coded(ErrorCode::ModelLoad)?;
        let labels: Vec<String> = {
            let data = std::fs::read_to_string(dir.join("labels.json"))?;
            serde_json::from_str(&data)?
        };
        Ok(Self {
            session: std::cell::RefCell::new(session),
            labels,
        })
    }
}

pub fn detect_audio_language(audio_path: &str) -> Result<Detection> {
    audio::ensure_audio_track(audio_path)?;

    let model = crate::backend::resident::lang_id(LangIdModel::open)?;
    let mut session = model.session.borrow_mut();
    let labels = &model.labels;

    // Load audio (first 10s)
    let samples = audio::load_audio_truncated(audio_path, MAX_SECONDS)?;

    // Run inference
    // Input: "waveform" [1, samples] float32
    // Output: "language_probs" [1, 107] float32
    let input_len = samples.len();
    let waveform =
        ort::value::Value::from_array(ndarray::Array2::from_shape_vec((1, input_len), samples)?)?;

    let outputs = stage("lang-id", || {
        session.run(ort::inputs!["waveform" => waveform])
    })?;

    // Extract probs - same pattern as onnx.rs: try_extract_tensor returns (&Shape, &[T])
    let (_, probs_data) = outputs[0]
        .try_extract_tensor::<f32>()
        .context("failed to extract language_probs tensor")?;

    // Find argmax
    let mut best_idx = 0;
    let mut best_val = f32::NEG_INFINITY;
    for (i, &val) in probs_data.iter().enumerate() {
        if val > best_val {
            best_val = val;
            best_idx = i;
        }
    }

    Ok(Detection {
        top: LangDetectResult {
            code: labels.get(best_idx).cloned().unwrap_or_default(),
            confidence: best_val,
        },
        probabilities: labels
            .iter()
            .cloned()
            .zip(probs_data.iter().copied())
            .collect(),
    })
}

/// The lang-id model dir, or the reason there isn't one. Takes the cache-root
/// resolution rather than reading it, so the null-home failure #953 coded as
/// `E_INTERNAL` stays an environment error instead of being reported as a
/// missing model (#969) — and so that ordering is testable.
fn lang_id_model_dir(cache: Result<std::path::PathBuf>) -> Result<std::path::PathBuf> {
    let dir = models::model_dir_at(models::ModelKind::LangId, &cache?);
    if !models::is_cached_in(models::ModelKind::LangId, &dir) {
        coded_bail!(
            ErrorCode::ModelMissing,
            "Lang-ID model not installed. Run: kesha install"
        );
    }
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::errors::code_of;

    #[test]
    fn missing_audio_fails_before_model_lookup() {
        let err = match detect_audio_language("/nonexistent/kesha/lang-id.wav") {
            Ok(_) => panic!("missing audio should fail before lang-id model lookup"),
            Err(err) => err,
        };
        let msg = format!("{err:#}");
        assert!(
            !msg.contains("Lang-ID model not installed"),
            "input validation must happen before model lookup, got: {msg}"
        );
    }

    // #969: no resolvable home means we cannot tell whether the model is there,
    // so the verdict is the environment failure, never "install the model".
    #[test]
    fn unresolvable_home_is_coded_internal_not_model_missing() {
        let err = lang_id_model_dir(models::cache_dir_from(None, None))
            .expect_err("a null home cannot yield a lang-id model dir");
        assert_eq!(code_of(&err), ErrorCode::Internal);
        let msg = format!("{err:#}");
        assert!(
            !msg.contains("not installed"),
            "a home failure must not be reported as a missing model: {msg}"
        );
        assert!(
            msg.contains("KESHA_CACHE_DIR"),
            "message must name the escape hatch: {msg}"
        );
    }

    #[test]
    fn a_model_installed_before_config_json_was_pinned_still_detects() {
        let tmp = tempfile::tempdir().expect("temp cache root");
        let dir = tmp.path().join("models").join("lang-id-ecapa");
        std::fs::create_dir_all(&dir).unwrap();
        for name in [
            "lang-id-ecapa.onnx",
            "lang-id-ecapa.onnx.data",
            "labels.json",
        ] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        assert_eq!(
            lang_id_model_dir(Ok(tmp.path().to_path_buf())).unwrap(),
            dir
        );
    }

    // The other half of #969: a cache root that resolves fine but holds no
    // weights is still the user's missing model, not an environment failure.
    #[test]
    fn resolved_cache_without_model_stays_model_missing() {
        let tmp = tempfile::tempdir().expect("temp cache root");
        let err = lang_id_model_dir(Ok(tmp.path().to_path_buf()))
            .expect_err("an empty cache root holds no lang-id model");
        assert_eq!(code_of(&err), ErrorCode::ModelMissing);
        let msg = format!("{err:#}");
        assert!(
            msg.contains("kesha install"),
            "message must keep the install hint: {msg}"
        );
    }
}
