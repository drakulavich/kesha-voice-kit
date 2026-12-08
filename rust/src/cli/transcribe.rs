use anyhow::Result;

use crate::cli::args::AsrArg;
use crate::transcribe::{self, AsrChoice, TranscribeOptionsBuilder, VadMode};

/// `--asr`/`--lang` as one choice; `--lang` names a language only Cohere is told.
pub fn asr_choice(asr: AsrArg, lang: Option<&str>) -> Result<AsrChoice> {
    match (asr, lang) {
        (AsrArg::Parakeet, None) => Ok(AsrChoice::Parakeet),
        (AsrArg::Parakeet, Some(_)) => crate::coded_bail!(
            crate::errors::ErrorCode::InvalidArg,
            "--lang requires --asr cohere"
        ),
        (AsrArg::Cohere, None) => Ok(AsrChoice::Cohere { language: None }),
        (AsrArg::Cohere, Some(code)) => match transcribe::cohere_language(code) {
            Some(language) => Ok(AsrChoice::Cohere {
                language: Some(language),
            }),
            None => crate::coded_bail!(
                crate::errors::ErrorCode::InvalidArg,
                "--asr cohere: Cohere Transcribe does not transcribe {code:?}"
            ),
        },
    }
}

pub fn run(
    audio_path: String,
    json: bool,
    vad: bool,
    no_vad: bool,
    speakers: bool,
    itn: bool,
    asr: AsrChoice,
) -> Result<()> {
    if speakers && !json {
        crate::coded_bail!(
            crate::errors::ErrorCode::InvalidArg,
            "--speakers requires --json"
        );
    }
    let mode = VadMode::from_flags(vad, no_vad);
    let base = TranscribeOptionsBuilder::new().vad(mode).itn(itn).asr(asr);
    let opts = if json {
        let mut b = base.with_segments();
        if speakers {
            b = b.with_speakers();
        }
        b.build()
    } else {
        base.build()
    };
    // The diarization path (`--speakers`, CoreML only) triggers FluidAudio's
    // Espresso runtime to print an `E5RT ... STL exception` to stdout during
    // asynchronous model teardown — after the synchronous call returns, so the
    // scoped guard inside `diarize` can't catch it. Shield fd 1 for the rest of
    // the process and emit the JSON through the saved original stdout. See
    // `fluid_stdout::StdoutShield`. `--speakers` always implies `--json`, so the
    // only stdout write on this path is the single JSON blob.
    #[cfg(system_diarize)]
    if speakers {
        let shield = crate::fluid_stdout::StdoutShield::new();
        let output = transcribe::transcribe_with_options(&audio_path, &opts)?;
        let payload = format!("{}\n", serde_json::to_string(&output)?);
        shield.write_stdout(payload.as_bytes())?;
        return Ok(());
    }

    let output = transcribe::transcribe_with_options(&audio_path, &opts)?;
    if json {
        println!("{}", serde_json::to_string(&output)?);
    } else {
        println!("{}", output.text);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::errors::{code_of, ErrorCode};

    #[test]
    fn asr_choice_tells_cohere_only_a_language_it_transcribes() {
        assert_eq!(
            asr_choice(AsrArg::Parakeet, None).unwrap(),
            AsrChoice::Parakeet
        );
        assert_eq!(
            asr_choice(AsrArg::Cohere, None).unwrap(),
            AsrChoice::Cohere { language: None }
        );
        assert_eq!(
            asr_choice(AsrArg::Cohere, Some("ja")).unwrap(),
            AsrChoice::Cohere {
                language: Some("ja")
            }
        );
        let ru = asr_choice(AsrArg::Cohere, Some("ru")).expect_err("Cohere lacks ru");
        assert_eq!(code_of(&ru), ErrorCode::InvalidArg, "{ru:#}");
        assert!(format!("{ru:#}").contains("\"ru\""), "{ru:#}");
        let lang_alone = asr_choice(AsrArg::Parakeet, Some("ja")).expect_err("--lang needs cohere");
        assert_eq!(
            code_of(&lang_alone),
            ErrorCode::InvalidArg,
            "{lang_alone:#}"
        );
    }
}
