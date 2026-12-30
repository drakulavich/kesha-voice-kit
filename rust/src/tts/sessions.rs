//! The Kokoro session one `tts::say()` call speaks with.

use std::path::{Path, PathBuf};

use super::{
    kokoro::{self, Kokoro},
    seam,
    tokenizer::{self, Tokenizer},
    voices,
};

/// Kokoro inference state: one ONNX session, one tokenizer, one voice.
pub struct KokoroSession {
    kokoro: Kokoro,
    tokenizer: Tokenizer,
    pub(super) voice_path: PathBuf,
    /// Read at the first phonemes, so SSML that only pauses needs no voice file.
    voice: Option<Vec<f32>>,
}

impl KokoroSession {
    /// Load the Kokoro model at `model_path` and the embedded tokenizer.
    pub fn load(model_path: &Path, voice_path: &Path) -> anyhow::Result<Self> {
        let tokenizer = Tokenizer::load().map_err(|e| anyhow::anyhow!("tokenizer load: {e}"))?;
        let kokoro = Kokoro::load(model_path)?;
        Ok(Self {
            kokoro,
            tokenizer,
            voice_path: voice_path.to_path_buf(),
            voice: None,
        })
    }

    /// Synthesise raw IPA. Returns mono f32 PCM at [`super::kokoro::SAMPLE_RATE`].
    /// Returns an empty `Vec` (not an error) when the IPA contains no recognisable
    /// phonemes — callers decide whether that's a hard error (one-shot) or a
    /// silent skip (SSML segments).
    ///
    /// IPA past Kokoro's active-token cap is split with
    /// [`tokenizer::chunk_ipa`] and the chunks' samples joined by
    /// [`seam::join_chunks`], so long input synthesizes in full instead of
    /// being cut at the cap (#715) without a dead-air join (#808).
    pub fn infer_ipa(&mut self, ipa: &str, speed: f32) -> anyhow::Result<Vec<f32>> {
        let mut rendered = Vec::new();
        for chunk in tokenizer::chunk_ipa(ipa, tokenizer::KOKORO_MAX_ACTIVE) {
            let ids = self.tokenizer.encode(&chunk);
            if ids.is_empty() {
                continue;
            }
            // `pad_to_context` truncates past the cap, which is how #715 lost
            // audio silently; fail loudly in debug if chunking stops holding.
            debug_assert!(
                ids.len() <= tokenizer::KOKORO_MAX_ACTIVE,
                "chunk encoded to {} ids, past the {} cap",
                ids.len(),
                tokenizer::KOKORO_MAX_ACTIVE
            );
            let active = ids.len();
            let padded = Tokenizer::pad_to_context(ids);

            let voice = match &mut self.voice {
                Some(voice) => voice,
                unread => unread.insert(voices::load_voice(&self.voice_path)?),
            };
            let style = voices::select_style(voice, active);
            rendered.push(self.kokoro.infer(&padded, style, speed)?);
        }
        Ok(seam::join_chunks(rendered, kokoro::SAMPLE_RATE))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The mini pins what is read when, never audio fidelity — no quality assertion belongs here.
    #[test]
    fn a_session_reads_its_model_once_and_its_voice_once_at_the_first_phonemes() {
        let mini =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/mini-models/kokoro");
        let staged = tempfile::tempdir().expect("tempdir");
        let model = staged.path().join("model.onnx");
        let voice = staged.path().join("voice.bin");
        std::fs::copy(mini.join("model.onnx"), &model).expect("stage the model");

        let mut session = KokoroSession::load(&model, &voice).expect("loads without the voice");
        let silent = session.infer_ipa("", 1.0).expect("no phonemes, no voice");
        assert!(silent.is_empty());

        std::fs::copy(mini.join("am_michael.bin"), &voice).expect("stage the voice");
        let first = session.infer_ipa("həlˈoʊ", 1.0).expect("mini synthesises");
        assert!(!first.is_empty(), "mini returned no samples");

        std::fs::remove_file(&model).expect("unstage the model");
        std::fs::remove_file(&voice).expect("unstage the voice");
        let second = session
            .infer_ipa("həlˈoʊ", 1.0)
            .expect("neither file is read again");
        assert_eq!(first, second, "the same phonemes gave different samples");
    }
}
