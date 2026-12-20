use anyhow::Result;

use crate::cli::args::AsrArg;
use crate::lang_id::{Detection, LangDetectResult};
use crate::models::CohereState;
use crate::transcribe::{self, AsrChoice, TranscribeOptionsBuilder, VadMode};

/// Cohere Transcribe 2.0 Nano's languages that Parakeet TDT v3 lacks: `auto` sends these to Cohere.
const COHERE_ONLY: &[&str] = &["ar", "ja", "ko", "vi", "zh"];
/// Both models transcribe these; `auto` keeps them on Parakeet.
const SHARED: &[&str] = &["de", "el", "en", "es", "fr", "it", "nl", "pl", "pt"];
/// GigaAM's languages: `auto` sends these to it when it is installed, `ru` and `be` too.
pub const GIGAAM: &[&str] = &[
    "az", "ba", "be", "hy", "ka", "kk", "ky", "ru", "tg", "tk", "tt", "uz",
];
/// The language-mismatch warning in the CLI trusts the same confidence.
const ROUTE_CONFIDENCE: f32 = 0.8;
/// At 0.8 half of Russian speech would stay on Parakeet.
const GIGAAM_CONFIDENCE: f32 = 0.5;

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
    detected: std::result::Result<Detection, String>,
    warn: impl FnOnce(String),
) -> Option<LangDetectResult> {
    match detected {
        Ok(detection) => Some(detection.top),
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
/// or GigaAM installed and no `--lang`.
pub fn route(
    asr: Option<AsrArg>,
    lang: Option<&str>,
    cohere: CohereState,
    gigaam_installed: bool,
    speakers: bool,
    detect: impl FnOnce() -> Option<Detection>,
) -> Result<Route> {
    let given = lang.map(primary_subtag).filter(|code| !code.is_empty());
    let route = |choice| Route {
        choice,
        language: None,
    };
    match asr.unwrap_or(AsrArg::Auto) {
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
            let cohere = cohere == CohereState::Installed;
            // No --asr means a CLI older than GigaAM, which rejects an `asr` event that names it.
            // Diarization runs on Parakeet or Cohere, so `--speakers` routes as without GigaAM.
            let gigaam = gigaam_installed && !speakers && asr.is_some();
            if !cohere && !gigaam {
                return Ok(route(AsrChoice::Parakeet));
            }
            let detected = if given.is_none() { detect() } else { None };
            let (code, confidence) = match (&given, &detected) {
                (Some(code), _) => (code.as_str(), 1.0),
                (None, Some(d)) => (d.top.code.as_str(), d.top.confidence),
                (None, None) => return Ok(route(AsrChoice::Parakeet)),
            };
            let choice = if gigaam && confidence >= GIGAAM_CONFIDENCE && GIGAAM.contains(&code) {
                let hint = match given.as_deref() {
                    None => "auto",
                    Some("ru") => "ru-en",
                    Some(code) => code,
                };
                AsrChoice::GigaAm { hint: hint.into() }
            } else if cohere && confidence >= ROUTE_CONFIDENCE && COHERE_ONLY.contains(&code) {
                AsrChoice::Cohere {
                    language: Some(code.into()),
                }
            } else {
                AsrChoice::Parakeet
            };
            Ok(Route {
                choice,
                language: detected.map(|d| d.top),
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

    fn det(code: &str, confidence: f32) -> Option<Detection> {
        Some(Detection {
            top: LangDetectResult {
                code: code.into(),
                confidence,
            },
            probabilities: vec![(code.into(), confidence)],
        })
    }

    fn top(detected: &Option<Detection>) -> Option<LangDetectResult> {
        detected.as_ref().map(|d| d.top.clone())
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
        let tables: Vec<_> = speech.split("\n### ").map(documented_codes).collect();
        assert_eq!(
            tables,
            [crate::models::asr_languages(), COHERE_ONLY, GIGAAM]
        );
    }

    fn cohere(code: &str) -> AsrChoice {
        AsrChoice::Cohere {
            language: Some(code.into()),
        }
    }

    fn no_detect() -> Option<Detection> {
        panic!("route must not run detection here")
    }

    #[test]
    fn auto_without_an_installed_cohere_stays_on_parakeet_without_detecting() {
        for state in [CohereState::Missing, CohereState::Unsupported] {
            let got = route(Some(AsrArg::Auto), None, state, false, false, no_detect).unwrap();
            assert_eq!(got.choice, AsrChoice::Parakeet, "{state:?}");
            assert_eq!(got.language, None, "{state:?}");
            let got = route(
                Some(AsrArg::Auto),
                Some("ja"),
                state,
                false,
                false,
                no_detect,
            )
            .unwrap();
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
            let got = route(
                Some(AsrArg::Auto),
                Some(lang),
                CohereState::Installed,
                false,
                false,
                no_detect,
            )
            .unwrap();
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

    fn gigaam(hint: &str) -> AsrChoice {
        AsrChoice::GigaAm { hint: hint.into() }
    }

    #[test]
    fn auto_routes_by_the_models_installed_and_their_thresholds() {
        use AsrChoice::Parakeet;
        use CohereState::{Installed, Missing};
        // Detected, then the choice with GigaAM alone, with Cohere alone and with both.
        let cases = [
            (det("ru", 0.49), [Parakeet, Parakeet, Parakeet]),
            (det("ru", 0.5), [gigaam("auto"), Parakeet, gigaam("auto")]),
            (det("be", 0.62), [gigaam("auto"), Parakeet, gigaam("auto")]),
            (det("ja", 0.79), [Parakeet, Parakeet, Parakeet]),
            (det("ja", 0.8), [Parakeet, cohere("ja"), cohere("ja")]),
            (det("uk", 0.9), [Parakeet, Parakeet, Parakeet]),
            (det("en", 0.9), [Parakeet, Parakeet, Parakeet]),
            (None, [Parakeet, Parakeet, Parakeet]),
        ];
        for (detected, wants) in cases {
            let installed = [(Missing, true), (Installed, false), (Installed, true)];
            for ((cohere, gigaam), want) in installed.into_iter().zip(wants) {
                let auto = Some(AsrArg::Auto);
                let got = route(auto, None, cohere, gigaam, false, || detected.clone()).unwrap();
                let name = format!("{detected:?}, Cohere {cohere:?}, GigaAM {gigaam}");
                assert_eq!(got.choice, want, "{name}");
                assert_eq!(got.language, top(&detected), "{name}");
            }
        }
    }

    #[test]
    fn speakers_route_as_if_gigaam_were_not_installed() {
        use AsrChoice::Parakeet;
        use CohereState::{Installed, Missing};
        // Detected, then the choice with `--speakers` on GigaAM alone, on Cohere alone and on both.
        let cases = [
            (det("ru", 0.49), [Parakeet, Parakeet, Parakeet]),
            (det("ru", 0.5), [Parakeet, Parakeet, Parakeet]),
            (det("ru", 0.97), [Parakeet, Parakeet, Parakeet]),
            (det("be", 0.62), [Parakeet, Parakeet, Parakeet]),
            (det("ja", 0.79), [Parakeet, Parakeet, Parakeet]),
            (det("ja", 0.8), [Parakeet, cohere("ja"), cohere("ja")]),
            (None, [Parakeet, Parakeet, Parakeet]),
        ];
        for (detected, wants) in cases {
            let installed = [(Missing, true), (Installed, false), (Installed, true)];
            for ((cohere, gigaam), want) in installed.into_iter().zip(wants) {
                let auto = Some(AsrArg::Auto);
                let got = route(auto, None, cohere, gigaam, true, || detected.clone()).unwrap();
                let name = format!("{detected:?}, Cohere {cohere:?}, GigaAM {gigaam}");
                assert_eq!(got.choice, want, "{name}");
                let language = if cohere == Installed {
                    top(&detected)
                } else {
                    None
                };
                assert_eq!(got.language, language, "{name}");
            }
        }
    }

    #[test]
    fn speakers_with_gigaam_alone_skips_detection() {
        let got = route(
            Some(AsrArg::Auto),
            None,
            CohereState::Missing,
            true,
            true,
            no_detect,
        );
        assert_eq!(got.unwrap().choice, AsrChoice::Parakeet);
    }

    #[test]
    fn speakers_with_lang_follow_the_route_without_gigaam() {
        let cases = [
            (CohereState::Installed, "ru", true, AsrChoice::Parakeet),
            (CohereState::Installed, "ru", false, gigaam("ru-en")),
            (CohereState::Installed, "ja", true, cohere("ja")),
            (CohereState::Installed, "ja", false, cohere("ja")),
            (CohereState::Missing, "be", true, AsrChoice::Parakeet),
            (CohereState::Missing, "be", false, gigaam("be")),
        ];
        for (state, lang, speakers, want) in cases {
            let auto = Some(AsrArg::Auto);
            let got = route(auto, Some(lang), state, true, speakers, no_detect).unwrap();
            assert_eq!(
                got.choice, want,
                "{state:?}, --lang {lang}, --speakers {speakers}"
            );
        }
    }

    #[test]
    fn auto_with_lang_names_gigaams_hint_without_detecting() {
        let cases = [
            ("ru-RU", gigaam("ru-en")),
            ("be", gigaam("be")),
            ("KK", gigaam("kk")),
            ("uk", AsrChoice::Parakeet),
            ("ja", cohere("ja")),
        ];
        for (lang, want) in cases {
            let auto = Some(AsrArg::Auto);
            let got = route(
                auto,
                Some(lang),
                CohereState::Installed,
                true,
                false,
                no_detect,
            )
            .unwrap();
            assert_eq!(got.choice, want, "--lang {lang}");
        }
    }

    #[test]
    fn only_a_caller_that_passes_asr_auto_gets_gigaam() {
        let unsupported = CohereState::Unsupported;
        for lang in [None, Some("ru")] {
            for asr in [None, Some(AsrArg::Parakeet)] {
                let got = route(asr, lang, unsupported, true, false, no_detect).unwrap();
                assert_eq!(got.choice, AsrChoice::Parakeet, "{asr:?}, --lang {lang:?}");
            }
        }
        let ja = || det("ja", 0.93);
        let got = route(None, None, CohereState::Installed, true, false, ja).unwrap();
        assert_eq!(got.choice, cohere("ja"), "Cohere still needs no flag");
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
        assert_eq!(got, top(&det("ru", 0.97)));
    }

    #[test]
    fn parakeet_ignores_lang() {
        let got = route(
            Some(AsrArg::Parakeet),
            Some("ja"),
            CohereState::Installed,
            false,
            false,
            no_detect,
        )
        .unwrap();
        assert_eq!(got.choice, AsrChoice::Parakeet);
    }

    #[test]
    fn cohere_is_told_the_lang_and_refuses_what_it_cannot_run() {
        let got = route(
            Some(AsrArg::Cohere),
            Some("en-US"),
            CohereState::Installed,
            false,
            false,
            no_detect,
        )
        .unwrap();
        assert_eq!(got.choice, cohere("en"));
        let got = route(
            Some(AsrArg::Cohere),
            None,
            CohereState::Installed,
            false,
            false,
            no_detect,
        )
        .unwrap();
        assert_eq!(got.choice, AsrChoice::Cohere { language: None });

        let err = route(
            Some(AsrArg::Cohere),
            Some("ru"),
            CohereState::Installed,
            false,
            false,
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

        let err = route(
            Some(AsrArg::Cohere),
            Some("ja"),
            CohereState::Missing,
            false,
            false,
            no_detect,
        )
        .unwrap_err();
        assert_eq!(code_of(&err), ErrorCode::ModelMissing, "{err:#}");
        assert!(format!("{err:#}").contains("kesha install --cohere"));

        let err = route(
            Some(AsrArg::Cohere),
            None,
            CohereState::Unsupported,
            false,
            false,
            no_detect,
        )
        .unwrap_err();
        assert_eq!(code_of(&err), ErrorCode::UnsupportedPlatform, "{err:#}");
    }
}
