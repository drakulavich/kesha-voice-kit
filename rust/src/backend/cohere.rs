use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;

use anyhow::{Context, Result};
use fluidaudio_rs::{CohereTranscriptMode, FluidAudio};

use crate::fluid_stdout::with_silenced_stdout;

use super::{TranscribeBackend, TranscriptionChunk};

/// The loaded Cohere pipeline; each request brings its own language.
pub struct CohereModel {
    audio: FluidAudio,
    sink: crate::fluid_stdout::Sink,
    /// Last, so it outlives the FluidAudio instance (#1316).
    _stderr: crate::fluid_stderr::StderrRelay,
}

/// Cohere Transcribe 2.0 Nano through FluidAudio's `CoherePipeline`. It keeps no
/// word timings, so every chunk's `words` is `None` (FluidInference/FluidAudio#1237).
pub struct CohereBackend {
    model: Rc<RefCell<CohereModel>>,
    /// ISO 639-1; `None` lets the model detect the language.
    language: Option<String>,
}

impl CohereBackend {
    pub fn new(language: Option<String>) -> Result<Self> {
        Ok(Self::on(
            Rc::new(RefCell::new(CohereModel::open()?)),
            language,
        ))
    }

    /// A request on a model another request loaded: nothing of that request comes along.
    pub fn on(model: Rc<RefCell<CohereModel>>, language: Option<String>) -> Self {
        Self { model, language }
    }
}

impl CohereModel {
    pub fn open() -> Result<Self> {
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
            sink: crate::fluid_stdout::oneshot_sink(),
            _stderr: crate::fluid_stderr::StderrRelay::start(),
        })
    }
}

impl TranscribeBackend for CohereBackend {
    fn transcribe(&mut self, audio_path: &Path) -> Result<TranscriptionChunk> {
        let model = &mut *self.model.borrow_mut();
        let result = with_silenced_stdout(model.sink.fd(), || {
            model.audio.transcribe_cohere_file(
                audio_path,
                self.language.as_deref(),
                CohereTranscriptMode::Clean,
            )
        });
        model.sink.settle();
        Ok(result
            .context("Cohere transcription failed")?
            .trim()
            .to_string()
            .into())
    }

    fn transcribe_samples(&mut self, samples: &[f32]) -> Result<TranscriptionChunk> {
        let model = &mut *self.model.borrow_mut();
        let result = with_silenced_stdout(model.sink.fd(), || {
            model.audio.transcribe_cohere_samples(
                samples,
                self.language.as_deref(),
                CohereTranscriptMode::Clean,
            )
        });
        model.sink.settle();
        Ok(result
            .context("Cohere transcription failed")?
            .trim()
            .to_string()
            .into())
    }
}
