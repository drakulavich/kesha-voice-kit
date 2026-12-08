use std::path::Path;

use anyhow::{Context, Result};
use fluidaudio_rs::{CohereTranscriptMode, FluidAudio};

use crate::fluid_stdout::with_silenced_stdout;

use super::{TranscribeBackend, TranscriptionChunk};

/// Cohere Transcribe 2.0 Nano through FluidAudio's `CoherePipeline`. It keeps no
/// word timings, so every chunk's `words` is `None` (FluidInference/FluidAudio#1237).
pub struct CohereBackend {
    audio: FluidAudio,
    /// ISO 639-1; `None` lets the model detect the language.
    language: Option<String>,
    sink: crate::fluid_stdout::Sink,
    /// Last, so it outlives the FluidAudio instance (#1316).
    _stderr: crate::fluid_stderr::StderrRelay,
}

impl CohereBackend {
    pub fn new(language: Option<String>) -> Result<Self> {
        let model_dir = crate::models::cohere_model_dir()?;
        let audio = crate::fluid_stderr::with_relayed_stderr(|| {
            let audio =
                crate::models::fluidaudio_bridge(&crate::models::fluidaudio_asr_location()?)
                    .context("failed to initialize FluidAudio bridge")?;
            audio.init_cohere(&model_dir).context(
                "failed to load Cohere Transcribe 2.0 Nano (first run compiles models for ANE)",
            )?;
            Ok(audio)
        })?;
        Ok(Self {
            audio,
            language,
            sink: crate::fluid_stdout::oneshot_sink(),
            _stderr: crate::fluid_stderr::StderrRelay::start(),
        })
    }
}

impl TranscribeBackend for CohereBackend {
    fn transcribe(&mut self, audio_path: &Path) -> Result<TranscriptionChunk> {
        let result = with_silenced_stdout(self.sink.fd(), || {
            self.audio.transcribe_cohere_file(
                audio_path,
                self.language.as_deref(),
                CohereTranscriptMode::Clean,
            )
        });
        self.sink.settle();
        Ok(result
            .context("Cohere transcription failed")?
            .text
            .trim()
            .to_string()
            .into())
    }

    fn transcribe_samples(&mut self, samples: &[f32]) -> Result<TranscriptionChunk> {
        let result = with_silenced_stdout(self.sink.fd(), || {
            self.audio.transcribe_cohere_samples(
                samples,
                self.language.as_deref(),
                CohereTranscriptMode::Clean,
            )
        });
        self.sink.settle();
        Ok(result
            .context("Cohere transcription failed")?
            .text
            .trim()
            .to_string()
            .into())
    }
}
