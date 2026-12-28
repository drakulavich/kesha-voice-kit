use std::path::Path;

use anyhow::Result;

#[cfg(feature = "coreml")]
pub mod cohere;
#[cfg(darwin_native)]
pub mod coreml;
#[cfg(feature = "coreml")]
pub mod fluidaudio;
#[cfg(any(portable, darwin_native))]
pub mod gigaam;
#[cfg(any(portable, darwin_native))]
pub mod onnx;
#[cfg(any(darwin_native, all(test, target_os = "macos")))]
mod readahead;
pub mod resident;

/// Shorter than one featuriser frame can use, so the file is the problem rather
/// than the engine — both backends code it as input, not `E_INTERNAL` (#995).
pub const MIN_TRANSCRIBABLE_SAMPLES: usize = 1600;

pub fn ensure_transcribable(samples: &[f32]) -> Result<()> {
    if samples.len() < MIN_TRANSCRIBABLE_SAMPLES {
        crate::coded_bail!(
            crate::errors::ErrorCode::BadAudio,
            "audio too short: {} samples ({:.2}s) — minimum is {:.2}s at 16 kHz",
            samples.len(),
            samples.len() as f64 / 16_000.0,
            MIN_TRANSCRIBABLE_SAMPLES as f64 / 16_000.0
        )
    }
    Ok(())
}

/// A transcribe call that two threads may make at once.
pub type SharedTranscribe<'a> = dyn Fn(&[f32]) -> Result<String> + Sync + 'a;

pub trait TranscribeBackend {
    fn transcribe(&mut self, audio_path: &Path) -> Result<String>;
    /// Transcribe a pre-decoded 16 kHz mono f32 waveform without re-reading
    /// from disk. Used by the VAD-segmented path to feed per-segment slices.
    fn transcribe_samples(&mut self, samples: &[f32]) -> Result<String>;
    /// Called before the first pass on audio over 30 s; GigaAM on a Mac then loads the GPU.
    fn expect_long_audio(&mut self) {}
    /// Runs `work` once on a backend two threads may call at a time; the others leave it unrun.
    fn with_shared(&mut self, _work: &mut dyn FnMut(&SharedTranscribe)) {}
}

/// The model invents "Thank you." in some lengths of pure zeros (#1578).
pub struct SilenceGuard(pub Box<dyn TranscribeBackend>);

impl TranscribeBackend for SilenceGuard {
    fn transcribe(&mut self, audio_path: &Path) -> Result<String> {
        if crate::audio::is_digital_silence(audio_path)? {
            return Ok(String::new());
        }
        self.0.transcribe(audio_path)
    }

    fn transcribe_samples(&mut self, samples: &[f32]) -> Result<String> {
        if crate::audio::samples_are_digital_silence(samples) {
            return Ok(String::new());
        }
        self.0.transcribe_samples(samples)
    }

    fn expect_long_audio(&mut self) {
        self.0.expect_long_audio();
    }

    fn with_shared(&mut self, work: &mut dyn FnMut(&SharedTranscribe)) {
        self.0.with_shared(&mut |transcribe| {
            work(&|samples| {
                if crate::audio::samples_are_digital_silence(samples) {
                    return Ok(String::new());
                }
                transcribe(samples)
            })
        });
    }
}

/// The backend for `asr`: Parakeet through [`create_backend`], Cohere on CoreML builds, GigaAM on portable and darwin ones.
pub fn create_backend_for(
    model_dir: &Path,
    asr: &crate::transcribe::AsrChoice,
) -> Result<Box<dyn TranscribeBackend>> {
    match asr {
        crate::transcribe::AsrChoice::Parakeet => create_backend(model_dir),
        #[cfg(feature = "coreml")]
        crate::transcribe::AsrChoice::Cohere { language } => {
            Ok(Box::new(cohere::CohereBackend::new(language.clone())?))
        }
        #[cfg(not(feature = "coreml"))]
        crate::transcribe::AsrChoice::Cohere { .. } => crate::coded_bail!(
            crate::errors::ErrorCode::UnsupportedPlatform,
            "--asr cohere needs the CoreML engine, which ships for darwin-arm64 only"
        ),
        #[cfg(any(portable, darwin_native))]
        crate::transcribe::AsrChoice::GigaAm { hint } => Ok(Box::new(gigaam::GigaAmBackend::new(
            &crate::models::model_dir(crate::models::ModelKind::GigaAm)?,
            hint,
        )?)),
        #[cfg(not(any(portable, darwin_native)))]
        crate::transcribe::AsrChoice::GigaAm { .. } => crate::coded_bail!(
            crate::errors::ErrorCode::UnsupportedPlatform,
            "GigaAM is for Linux, Windows and darwin-arm64"
        ),
    }
}

pub fn create_backend(model_dir: &Path) -> Result<Box<dyn TranscribeBackend>> {
    #[cfg(feature = "coreml")]
    {
        let _ = model_dir;
        Ok(Box::new(fluidaudio::FluidAudioBackend::new()?))
    }
    #[cfg(portable)]
    {
        Ok(Box::new(onnx::OnnxBackend::new(model_dir)?))
    }
    #[cfg(not(any(feature = "onnx", feature = "coreml")))]
    {
        use crate::coded_bail;
        use crate::errors::ErrorCode;
        let _ = model_dir;
        coded_bail!(
            ErrorCode::NoBackend,
            "No backend available — build with --features onnx or coreml"
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::errors::{code_of, ErrorCode};

    #[test]
    fn a_clip_below_the_floor_is_the_user_s_input_not_an_engine_fault() {
        let err = ensure_transcribable(&vec![0.0; MIN_TRANSCRIBABLE_SAMPLES - 1])
            .expect_err("below the floor must fail");
        assert_eq!(code_of(&err), ErrorCode::BadAudio, "{err:#}");
        assert!(format!("{err:#}").contains("0.10s"), "{err:#}");
    }

    #[test]
    fn a_clip_at_the_floor_passes() {
        assert!(ensure_transcribable(&vec![0.0; MIN_TRANSCRIBABLE_SAMPLES]).is_ok());
    }

    struct StubBackend;

    impl TranscribeBackend for StubBackend {
        fn transcribe(&mut self, audio_path: &Path) -> Result<String> {
            Ok(audio_path.display().to_string())
        }

        fn transcribe_samples(&mut self, _samples: &[f32]) -> Result<String> {
            unimplemented!("not exercised by this test")
        }
    }

    struct InventsThanks;

    impl TranscribeBackend for InventsThanks {
        fn transcribe(&mut self, _audio_path: &Path) -> Result<String> {
            Ok("Thank you.".to_string())
        }

        fn transcribe_samples(&mut self, _samples: &[f32]) -> Result<String> {
            Ok("Thank you.".to_string())
        }

        fn with_shared(&mut self, work: &mut dyn FnMut(&SharedTranscribe)) {
            work(&|_| Ok("Thank you.".to_string()));
        }
    }

    #[test]
    fn digital_silence_never_reaches_the_model() {
        let dir = tempfile::tempdir().unwrap();
        let zeros = dir.path().join("zeros.wav");
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 16_000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut w = hound::WavWriter::create(&zeros, spec).unwrap();
        for _ in 0..3_200 {
            w.write_sample(0i16).unwrap();
        }
        w.finalize().unwrap();

        let mut be = SilenceGuard(Box::new(InventsThanks));
        assert_eq!(be.transcribe(&zeros).unwrap(), "");
        assert_eq!(be.transcribe_samples(&[0.0; 3_200]).unwrap(), "");
        let mut speech = vec![0.0; 3_200];
        speech[100] = 0.2;
        assert_eq!(be.transcribe_samples(&speech).unwrap(), "Thank you.");

        // As `kesha serve` holds it.
        let kept = std::rc::Rc::new(std::cell::RefCell::new(
            Box::new(InventsThanks) as Box<dyn TranscribeBackend>
        ));
        let mut heard = vec![];
        SilenceGuard(Box::new(resident::Shared(kept))).with_shared(&mut |transcribe| {
            heard.push(transcribe(&[0.0; 3_200]).unwrap());
            heard.push(transcribe(&speech).unwrap());
        });
        assert_eq!(heard, ["", "Thank you."]);
    }

    // Guards a revert to `&str`; a generic `AsRef<Path>` signature would also satisfy this, and that's fine (#958).
    #[test]
    fn transcribe_takes_a_path_argument() {
        let mut be = StubBackend;
        let text = be
            .transcribe(Path::new("/tmp/958.wav"))
            .expect("stub never fails");
        assert_eq!(text, "/tmp/958.wav");
    }
}
