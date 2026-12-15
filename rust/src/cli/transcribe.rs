use anyhow::Result;

use crate::cli::args::AsrArg;
use crate::lang_id::LangDetectResult;
use crate::models::CohereState;
use crate::transcribe::{self, AsrChoice, TranscribeOptionsBuilder, VadMode};

/// Cohere Transcribe 2.0 Nano's languages that Parakeet TDT v3 lacks: `auto` sends these to Cohere.
const COHERE_ONLY: &[&str] = &["ar", "ja", "ko", "vi", "zh"];
/// Both models transcribe these; `auto` keeps them on Parakeet.
const SHARED: &[&str] = &["de", "el", "en", "es", "fr", "it", "nl", "pl", "pt"];
/// The language-mismatch warning in the CLI trusts the same confidence.
const ROUTE_CONFIDENCE: f32 = 0.8;

#[derive(Debug, PartialEq)]
pub struct Route {
    pub choice: AsrChoice,
    /// The detection result, when `route` ran detection and it found a language.
    pub language: Option<LangDetectResult>,
}

fn primary_subtag(lang: &str) -> String {
    lang.trim()
        .split(['-', '_'])
        .next()
        .unwrap_or_default()
        .to_lowercase()
}

/// The `asr` event's language for `--lang-id`: a failed detection is a warning with the remedy `detect-lang` gave, never a failed Transcription.
pub fn lang_id_language(
    detected: std::result::Result<LangDetectResult, String>,
    warn: impl FnOnce(String),
) -> Option<LangDetectResult> {
    match detected {
        Ok(language) => Some(language),
        Err(cause) => {
            warn(format!(
                "Audio language detection failed: {cause}\n  Fix: run `kesha install` to reinstall the engine and its language-ID model."
            ));
            None
        }
    }
}

fn is_cohere_language(code: &str) -> bool {
    COHERE_ONLY.contains(&code) || SHARED.contains(&code)
}

/// Cohere Transcribe 2.0 Nano's languages, sorted: the `asr.models` row `describe` publishes for it.
pub fn cohere_languages() -> Vec<&'static str> {
    let mut all: Vec<&str> = COHERE_ONLY.iter().chain(SHARED).copied().collect();
    all.sort_unstable();
    all
}

/// `--asr`, `--lang` and what is installed, as one choice. `detect` runs only for `auto` with Cohere
/// installed and no `--lang`.
pub fn route(
    asr: AsrArg,
    lang: Option<&str>,
    cohere: CohereState,
    detect: impl FnOnce() -> Option<LangDetectResult>,
) -> Result<Route> {
    let given = lang.map(primary_subtag).filter(|code| !code.is_empty());
    let route = |choice| Route {
        choice,
        language: None,
    };
    match asr {
        AsrArg::Parakeet => Ok(route(AsrChoice::Parakeet)),
        AsrArg::Cohere => {
            match cohere {
                CohereState::Unsupported => crate::coded_bail!(
                    crate::errors::ErrorCode::UnsupportedPlatform,
                    "--asr cohere needs the CoreML engine, which ships for darwin-arm64 only"
                ),
                CohereState::Missing => crate::coded_bail!(
                    crate::errors::ErrorCode::ModelMissing,
                    "--asr cohere: the Cohere Transcribe 2.0 Nano model is not installed. Run: kesha install --cohere"
                ),
                CohereState::Installed => {}
            }
            if let Some(code) = &given {
                if !is_cohere_language(code) {
                    crate::coded_bail!(
                        crate::errors::ErrorCode::InvalidArg,
                        "--asr cohere: Cohere Transcribe does not transcribe \"{code}\"; its languages are {}",
                        cohere_languages().join(", ")
                    );
                }
            }
            Ok(route(AsrChoice::Cohere { language: given }))
        }
        AsrArg::Auto => {
            if cohere != CohereState::Installed {
                return Ok(route(AsrChoice::Parakeet));
            }
            if let Some(code) = given {
                return Ok(route(if COHERE_ONLY.contains(&code.as_str()) {
                    AsrChoice::Cohere {
                        language: Some(code),
                    }
                } else {
                    AsrChoice::Parakeet
                }));
            }
            let detected = detect();
            let choice = match &detected {
                Some(d)
                    if d.confidence >= ROUTE_CONFIDENCE
                        && COHERE_ONLY.contains(&d.code.as_str()) =>
                {
                    AsrChoice::Cohere {
                        language: Some(d.code.clone()),
                    }
                }
                _ => AsrChoice::Parakeet,
            };
            Ok(Route {
                choice,
                language: detected,
            })
        }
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

    fn det(code: &str, confidence: f32) -> Option<LangDetectResult> {
        Some(LangDetectResult {
            code: code.into(),
            confidence,
        })
    }

    fn documented_codes(section: &str) -> Vec<&str> {
        let mut codes: Vec<&str> = section
            .lines()
            .filter(|line| line.starts_with('|'))
            .skip(2)
            .map(|row| row.split('|').nth(3).expect("Code column"))
            .map(|code| code.trim().trim_matches('`'))
            .collect();
        codes.sort_unstable();
        codes
    }

    #[test]
    fn languages_doc_lists_what_each_asr_model_transcribes() {
        let doc = include_str!("../../../docs/languages.md");
        let (_, speech) = doc.split_once("## Speech-to-text").expect("ASR section");
        let (speech, _) = speech.split_once("## Text-to-speech").expect("TTS section");
        let (parakeet, cohere_only) = speech.split_once("### ").expect("Cohere section");
        assert_eq!(documented_codes(parakeet), crate::models::asr_languages());
        assert_eq!(documented_codes(cohere_only), COHERE_ONLY);
    }

    fn cohere(code: &str) -> AsrChoice {
        AsrChoice::Cohere {
            language: Some(code.into()),
        }
    }

    fn no_detect() -> Option<LangDetectResult> {
        panic!("route must not run detection here")
    }

    #[test]
    fn auto_with_cohere_installed_and_no_lang_routes_by_detection() {
        use CohereState::Installed;
        let cases = [
            ("ja 0.93", det("ja", 0.93), cohere("ja")),
            ("ja 0.5", det("ja", 0.5), AsrChoice::Parakeet),
            ("ja 0.8", det("ja", 0.8), cohere("ja")),
            ("en 0.99", det("en", 0.99), AsrChoice::Parakeet),
            ("none", None, AsrChoice::Parakeet),
        ];
        for (name, detected, want) in cases {
            let got = route(AsrArg::Auto, None, Installed, || detected.clone()).unwrap();
            assert_eq!(
                got,
                Route {
                    choice: want,
                    language: detected
                },
                "{name}"
            );
        }
    }

    #[test]
    fn auto_without_an_installed_cohere_stays_on_parakeet_without_detecting() {
        for state in [CohereState::Missing, CohereState::Unsupported] {
            let got = route(AsrArg::Auto, None, state, no_detect).unwrap();
            assert_eq!(got.choice, AsrChoice::Parakeet, "{state:?}");
            assert_eq!(got.language, None, "{state:?}");
            let got = route(AsrArg::Auto, Some("ja"), state, no_detect).unwrap();
            assert_eq!(got.choice, AsrChoice::Parakeet, "{state:?} with --lang ja");
        }
    }

    #[test]
    fn auto_with_lang_uses_its_primary_subtag_and_never_detects() {
        let cases = [
            ("ko-KR", cohere("ko")),
            (" ja ", cohere("ja")),
            ("zh_TW", cohere("zh")),
            ("JA", cohere("ja")),
            ("en", AsrChoice::Parakeet),
            ("de-AT", AsrChoice::Parakeet),
            ("ru", AsrChoice::Parakeet),
        ];
        for (lang, want) in cases {
            let got = route(AsrArg::Auto, Some(lang), CohereState::Installed, no_detect).unwrap();
            assert_eq!(
                got,
                Route {
                    choice: want,
                    language: None
                },
                "--lang {lang}"
            );
        }
    }

    #[test]
    fn a_failed_lang_id_warns_with_the_reinstall_remedy_and_reports_no_language() {
        let mut warned = Vec::new();
        let got = lang_id_language(Err("lang-id model not installed".into()), |m| {
            warned.push(m)
        });
        assert_eq!(got, None);
        assert_eq!(
            warned,
            ["Audio language detection failed: lang-id model not installed\n  Fix: run `kesha install` to reinstall the engine and its language-ID model."]
        );

        let got = lang_id_language(Ok(det("ru", 0.97).unwrap()), |m| {
            panic!("warned on success: {m}")
        });
        assert_eq!(got, det("ru", 0.97));
    }

    #[test]
    fn parakeet_ignores_lang() {
        let got = route(
            AsrArg::Parakeet,
            Some("ja"),
            CohereState::Installed,
            no_detect,
        )
        .unwrap();
        assert_eq!(got.choice, AsrChoice::Parakeet);
    }

    #[test]
    fn cohere_is_told_the_lang_and_refuses_what_it_cannot_run() {
        let got = route(
            AsrArg::Cohere,
            Some("en-US"),
            CohereState::Installed,
            no_detect,
        )
        .unwrap();
        assert_eq!(got.choice, cohere("en"));
        let got = route(AsrArg::Cohere, None, CohereState::Installed, no_detect).unwrap();
        assert_eq!(got.choice, AsrChoice::Cohere { language: None });

        let err = route(
            AsrArg::Cohere,
            Some("ru"),
            CohereState::Installed,
            no_detect,
        )
        .unwrap_err();
        assert_eq!(code_of(&err), ErrorCode::InvalidArg, "{err:#}");
        let msg = format!("{err:#}");
        assert!(
            msg.contains("\"ru\"")
                && msg.contains("ar, de, el, en, es, fr, it, ja, ko, nl, pl, pt, vi, zh"),
            "{msg}"
        );

        let err = route(AsrArg::Cohere, Some("ja"), CohereState::Missing, no_detect).unwrap_err();
        assert_eq!(code_of(&err), ErrorCode::ModelMissing, "{err:#}");
        assert!(format!("{err:#}").contains("kesha install --cohere"));

        let err = route(AsrArg::Cohere, None, CohereState::Unsupported, no_detect).unwrap_err();
        assert_eq!(code_of(&err), ErrorCode::UnsupportedPlatform, "{err:#}");
    }
}
