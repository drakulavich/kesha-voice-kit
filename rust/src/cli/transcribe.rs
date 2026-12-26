use anyhow::Result;

use crate::backend::TranscribeBackend;
use crate::cli::args::AsrArg;
use crate::errors::{CodedContext, ErrorCode};
use crate::lang_id::{Detection, LangDetectResult};
use crate::models::CohereState;
use crate::transcribe::{self, AsrChoice, Load, TranscribeOptions, VadMode};
use crate::util::mostly_cyrillic_words;

/// Cohere Transcribe 2.0 Nano's languages that Parakeet TDT v3 lacks: `auto` sends these to Cohere.
const COHERE_ONLY: &[&str] = &["ar", "ja", "ko", "vi", "zh"];
/// Both models transcribe these; `auto` keeps them on Parakeet.
const SHARED: &[&str] = &["de", "el", "en", "es", "fr", "it", "nl", "pl", "pt"];
/// GigaAM's languages: `auto` sends these to it when it is installed, `ru` and `be` too.
pub const GIGAAM: &[&str] = &[
    "az", "ba", "be", "hy", "ka", "kk", "ky", "ru", "tg", "tk", "tt", "uz",
];
const ROUTE_CONFIDENCE: f32 = 0.8;
/// What GigaAM's languages must add up to: detection splits short Russian speech among them.
const GIGAAM_SHARE: f32 = 0.6;

/// Why a model ran: the `asr` event's `reason`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Reason {
    Asked,
    Lang,
    Audio,
    Text,
    Default,
}

impl Reason {
    pub fn as_str(self) -> &'static str {
        match self {
            Reason::Asked => "asked",
            Reason::Lang => "lang",
            Reason::Audio => "audio",
            Reason::Text => "text",
            Reason::Default => "default",
        }
    }
}

#[derive(Debug, PartialEq)]
pub struct Route {
    pub choice: AsrChoice,
    pub reason: Reason,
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

/// The `asr` event's language for `--lang-id` or a routing whose detection failed: a failed detection is a warning with the remedy `detect-lang` gave, never a failed Transcription.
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

/// Cohere Transcribe 2.0 Nano's languages, sorted: the `asr.models` row `describe` publishes for it.
pub fn cohere_languages() -> Vec<&'static str> {
    let mut all: Vec<&str> = COHERE_ONLY.iter().chain(SHARED).copied().collect();
    all.sort_unstable();
    all
}

/// Parakeet writes Russian in Russian letters whatever label detection gave the speech.
fn has_russian_letters(text: &str, top_label: &str) -> bool {
    let text = text.to_lowercase();
    mostly_cyrillic_words(&text)
        && !text.contains(['і', 'ї', 'є', 'ґ'])
        && text
            .split('ъ')
            .skip(1)
            .all(|rest| rest.starts_with(['е', 'ё', 'ю', 'я']))
        && (top_label != "bg" || text.contains(['ы', 'э', 'ё']))
}

/// A model named by `--asr` runs a stated language only if it lists it.
fn require_language(
    asr: &str,
    model: &str,
    stated: Option<&str>,
    languages: &[&str],
) -> Result<()> {
    match stated {
        Some(code) if !languages.contains(&code) => crate::coded_bail!(
            ErrorCode::InvalidArg,
            "--asr {asr}: {model} does not transcribe \"{code}\"; its languages are {}",
            languages.join(", ")
        ),
        _ => Ok(()),
    }
}

/// Refuses a stated language that nothing `--asr auto` may pick transcribes, with the way to a model when there is one.
fn no_model_for(code: &str, cohere: CohereState) -> Result<Route> {
    if GIGAAM.contains(&code) {
        crate::coded_bail!(
            ErrorCode::ModelMissing,
            "--lang {code}: only GigaAM Multilingual v2 transcribes it, and that model or the VAD model is not installed. Run: kesha install --gigaam"
        );
    }
    if COHERE_ONLY.contains(&code) {
        if cohere == CohereState::Unsupported {
            crate::coded_bail!(
                ErrorCode::UnsupportedPlatform,
                "--lang {code}: only Cohere Transcribe 2.0 Nano transcribes it, and that model runs on darwin-arm64 only"
            );
        }
        crate::coded_bail!(
            ErrorCode::ModelMissing,
            "--lang {code}: only Cohere Transcribe 2.0 Nano transcribes it, and that model is not installed. Run: kesha install --cohere"
        );
    }
    Err(anyhow::anyhow!(
        "--lang {code}: no speech model transcribes it"
    ))
    .coded_with_hint(
        ErrorCode::InvalidArg,
        "The languages and their two-letter codes are in docs/languages.md.",
    )
}

/// `--asr`, `--lang` and what is installed, as one choice. `detect` runs only for `auto` with Cohere
/// or GigaAM installed and no `--lang`; `opening_text`, only when `detect` leaves GigaAM in doubt.
pub fn route(
    asr: Option<AsrArg>,
    lang: Option<&str>,
    cohere: CohereState,
    gigaam_installed: bool,
    detect: impl FnOnce() -> Option<Detection>,
    opening_text: impl FnOnce() -> Option<String>,
) -> Result<Route> {
    let given = lang.map(primary_subtag).filter(|code| !code.is_empty());
    let route = |choice, reason| Route {
        choice,
        reason,
        language: None,
    };
    match asr.unwrap_or(AsrArg::Auto) {
        AsrArg::Parakeet => {
            let languages = crate::models::asr_languages();
            require_language("parakeet", "Parakeet TDT v3", given.as_deref(), languages)?;
            Ok(route(AsrChoice::Parakeet, Reason::Asked))
        }
        AsrArg::Cohere => {
            let languages = cohere_languages();
            require_language("cohere", "Cohere Transcribe", given.as_deref(), &languages)?;
            match cohere {
                CohereState::Unsupported => crate::coded_bail!(
                    ErrorCode::UnsupportedPlatform,
                    "--asr cohere needs the CoreML engine, which ships for darwin-arm64 only"
                ),
                CohereState::Missing => crate::coded_bail!(
                    ErrorCode::ModelMissing,
                    "--asr cohere: the Cohere Transcribe 2.0 Nano model is not installed. Run: kesha install --cohere"
                ),
                CohereState::Installed => {}
            }
            Ok(route(AsrChoice::Cohere { language: given }, Reason::Asked))
        }
        AsrArg::Gigaam => {
            require_language("gigaam", "GigaAM Multilingual v2", given.as_deref(), GIGAAM)?;
            if !gigaam_installed {
                crate::coded_bail!(
                    ErrorCode::ModelMissing,
                    "--asr gigaam: the GigaAM Multilingual v2 or the VAD model is not installed. Run: kesha install --gigaam"
                );
            }
            let hint = "auto".into();
            Ok(route(AsrChoice::GigaAm { hint }, Reason::Asked))
        }
        AsrArg::Auto => {
            let cohere_installed = cohere == CohereState::Installed;
            // No --asr means a CLI older than GigaAM, which rejects an `asr` event that names it.
            let gigaam = gigaam_installed && asr.is_some();
            let default = route(AsrChoice::Parakeet, Reason::Default);
            if let Some(code) = given {
                return Ok(if gigaam && GIGAAM.contains(&code.as_str()) {
                    let hint = if code == "ru" { "ru-en".into() } else { code };
                    route(AsrChoice::GigaAm { hint }, Reason::Lang)
                } else if cohere_installed && COHERE_ONLY.contains(&code.as_str()) {
                    let language = Some(code);
                    route(AsrChoice::Cohere { language }, Reason::Lang)
                } else if crate::models::asr_languages().contains(&code.as_str()) {
                    default
                } else {
                    return no_model_for(&code, cohere);
                });
            }
            if !cohere_installed && !gigaam {
                return Ok(default);
            }
            let Some(heard) = detect() else {
                return Ok(default);
            };
            let code = heard.top.code.as_str();
            let sure = heard.top.confidence >= ROUTE_CONFIDENCE;
            let gigaam_auto = || AsrChoice::GigaAm {
                hint: "auto".into(),
            };
            let (choice, reason) = if gigaam && heard.share_of(GIGAAM) >= GIGAAM_SHARE {
                (gigaam_auto(), Reason::Audio)
            } else if cohere_installed && sure && COHERE_ONLY.contains(&code) {
                let language = Some(code.into());
                (AsrChoice::Cohere { language }, Reason::Audio)
            } else if gigaam
                && !sure
                && opening_text().is_some_and(|text| has_russian_letters(&text, code))
            {
                (gigaam_auto(), Reason::Text)
            } else {
                (AsrChoice::Parakeet, Reason::Default)
            };
            Ok(Route {
                choice,
                reason,
                language: Some(heard.top),
            })
        }
    }
}

/// One `transcribe` request, as its flags give it.
pub struct Request {
    pub audio_path: String,
    pub vad: bool,
    pub no_vad: bool,
    pub itn: bool,
    pub asr: Option<AsrArg>,
    pub lang: Option<String>,
    pub lang_id: bool,
}

/// What a successful request prints: its stdout payload, and the rendered `asr` event when the flags ask for one.
pub struct Transcribed {
    pub stdout: String,
    pub asr: Option<String>,
}

pub enum Failed {
    /// The request itself rules the model out: a usage error.
    Route(anyhow::Error),
    Run(anyhow::Error),
}

/// Routes the request and transcribes it; the caller prints what it gets back.
pub fn execute(req: Request) -> std::result::Result<Transcribed, Failed> {
    execute_on(
        req,
        crate::models::cohere_state(),
        crate::models::gigaam_installed(),
        |path| crate::lang_id::detect_for_routing(path).map_err(|err| format!("{err:#}")),
        &transcribe::load_backend,
    )
}

fn execute_on(
    req: Request,
    cohere: CohereState,
    gigaam_installed: bool,
    detect_lang: impl Fn(&str) -> std::result::Result<Detection, String>,
    load: &Load,
) -> std::result::Result<Transcribed, Failed> {
    // Only a CLI that sends --asr or --lang-id knows the asr event; protocol 4 CLIs reject unknown kinds.
    let announce = req.asr.is_some() || req.lang_id;
    let audio_path = req.audio_path;
    let detected = std::cell::OnceCell::new();
    let detect = || detected.get_or_init(|| detect_lang(&audio_path)).clone();
    let mut parakeet = None;
    let routed = route(
        req.asr,
        req.lang.as_deref(),
        cohere,
        gigaam_installed,
        || detect().ok(),
        || match transcribe::opening_text(&audio_path, load) {
            Ok((text, opened)) => {
                parakeet = Some(opened);
                Some(text)
            }
            Err(err) => {
                crate::dtrace!("asr::opening_text failed: {err:#}");
                None
            }
        },
    )
    .map_err(Failed::Route)?;
    // Freed before the other model loads, or peak memory holds both.
    if routed.choice != AsrChoice::Parakeet {
        parakeet = None;
    }
    let model = match routed.choice {
        AsrChoice::Parakeet => "parakeet",
        AsrChoice::Cohere { .. } => "cohere",
        AsrChoice::GigaAm { .. } => "gigaam",
    };
    let stdout = run(
        audio_path.clone(),
        req.vad,
        req.no_vad,
        req.itn,
        routed.choice,
        parakeet,
        load,
    )
    .map_err(Failed::Run)?;
    // After success only: a failed run's stderr is its one error event.
    let asr = announce.then(|| {
        let failed = matches!(detected.get(), Some(Err(_)));
        let language = if req.lang_id || failed {
            lang_id_language(detect(), |message| {
                crate::protocol::events::warn(crate::protocol::events::W_GENERIC, message)
            })
        } else {
            routed.language
        };
        crate::protocol::events::Event::asr(
            model,
            language.as_ref(),
            cohere.as_str(),
            routed.reason.as_str(),
        )
        .render()
    });
    Ok(Transcribed { stdout, asr })
}

/// The stdout payload of one run, newline included.
pub fn run(
    audio_path: String,
    vad: bool,
    no_vad: bool,
    itn: bool,
    asr: AsrChoice,
    opened: Option<Box<dyn TranscribeBackend>>,
    load: &Load,
) -> Result<String> {
    let opts = TranscribeOptions {
        mode: VadMode::from_flags(vad, no_vad),
        itn,
        asr,
    };
    let text = transcribe::transcribe_with_options(&audio_path, &opts, opened, load)?;
    Ok(format!("{text}\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::errors::code_of;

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

    fn no_opening_text() -> Option<String> {
        panic!("route must not start the second look here")
    }

    #[test]
    fn auto_without_an_installed_cohere_stays_on_parakeet_without_detecting() {
        for state in [CohereState::Missing, CohereState::Unsupported] {
            let got = route(
                Some(AsrArg::Auto),
                None,
                state,
                false,
                no_detect,
                no_opening_text,
            )
            .unwrap();
            assert_eq!(got.choice, AsrChoice::Parakeet, "{state:?}");
            assert_eq!(got.language, None, "{state:?}");
        }
    }

    fn refusal(
        asr: AsrArg,
        lang: &str,
        cohere: CohereState,
        gigaam: bool,
    ) -> (ErrorCode, String, Option<String>) {
        let err = route(
            Some(asr),
            Some(lang),
            cohere,
            gigaam,
            no_detect,
            no_opening_text,
        )
        .unwrap_err();
        let hint = crate::errors::hint_of(&err).map(String::from);
        (code_of(&err), format!("{err:#}"), hint)
    }

    #[test]
    fn auto_refuses_a_stated_language_whose_model_is_not_installed() {
        use CohereState::{Installed, Missing, Unsupported};
        let auto = AsrArg::Auto;
        for (lang, cohere) in [("kk", Missing), ("KK-kz", Installed), ("tt", Unsupported)] {
            let (code, message, _) = refusal(auto, lang, cohere, false);
            assert_eq!(code, ErrorCode::ModelMissing, "{message}");
            assert!(message.contains("kesha install --gigaam"), "{message}");
        }
        for gigaam in [false, true] {
            let (code, message, _) = refusal(auto, "ja", Missing, gigaam);
            assert_eq!(code, ErrorCode::ModelMissing, "{message}");
            assert!(message.contains("kesha install --cohere"), "{message}");

            let (code, message, _) = refusal(auto, "ja", Unsupported, gigaam);
            assert_eq!(code, ErrorCode::UnsupportedPlatform, "{message}");
            assert!(
                message.contains("--lang ja") && message.contains("darwin-arm64"),
                "{message}"
            );
        }
    }

    #[test]
    fn auto_refuses_a_stated_language_no_model_transcribes() {
        for lang in ["hi", "eng"] {
            for (cohere, gigaam) in [
                (CohereState::Missing, false),
                (CohereState::Installed, true),
            ] {
                let (code, message, hint) = refusal(AsrArg::Auto, lang, cohere, gigaam);
                assert_eq!(code, ErrorCode::InvalidArg, "{message}");
                assert!(message.contains(&format!("--lang {lang}")), "{message}");
                assert!(hint.unwrap().contains("docs/languages.md"), "{lang}");
            }
        }
    }

    #[test]
    fn a_named_model_refuses_a_language_it_lacks() {
        let cases = [
            (AsrArg::Parakeet, "ja", "\"ja\"", "bg, cs, da, de"),
            (
                AsrArg::Gigaam,
                "en-US",
                "\"en\"",
                "az, ba, be, hy, ka, kk, ky, ru, tg, tk, tt, uz",
            ),
            (
                AsrArg::Cohere,
                "ru",
                "\"ru\"",
                "ar, de, el, en, es, fr, it, ja, ko, nl, pl, pt, vi, zh",
            ),
        ];
        let installs = [
            (CohereState::Installed, true),
            (CohereState::Missing, false),
            (CohereState::Unsupported, false),
        ];
        for (asr, lang, named, languages) in cases {
            for (cohere, gigaam) in installs {
                let (code, message, _) = refusal(asr, lang, cohere, gigaam);
                assert_eq!(code, ErrorCode::InvalidArg, "{cohere:?}: {message}");
                assert!(
                    message.contains(named) && message.contains(languages),
                    "{message}"
                );
            }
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
                no_detect,
                no_opening_text,
            )
            .unwrap();
            assert_eq!((got.choice, got.language), (want, None), "--lang {lang}");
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
            (det("ru", 0.59), [Parakeet, Parakeet, Parakeet]),
            (det("ru", 0.6), [gigaam("auto"), Parakeet, gigaam("auto")]),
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
                let got = route(
                    auto,
                    None,
                    cohere,
                    gigaam,
                    || detected.clone(),
                    || {
                        assert!(gigaam, "a second look without GigaAM");
                        None
                    },
                )
                .unwrap();
                let name = format!("{detected:?}, Cohere {cohere:?}, GigaAM {gigaam}");
                assert_eq!(got.choice, want, "{name}");
                assert_eq!(got.language, top(&detected), "{name}");
            }
        }
    }

    /// Detection whose top label has `confidence` while GigaAM's languages add up to `share`.
    fn split(code: &str, confidence: f32, share: f32) -> Option<Detection> {
        let mut heard = det(code, confidence).unwrap();
        let rest = if GIGAAM.contains(&code) {
            ("tt", share - confidence)
        } else {
            ("ru", share)
        };
        heard.probabilities.push((rest.0.into(), rest.1));
        Some(heard)
    }

    #[test]
    fn unsure_speech_goes_to_gigaam_by_the_group_or_by_its_russian_letters() {
        let not_asked = None;
        let reads = |text| Some(Some(text));
        let (g, p) = (gigaam("auto"), AsrChoice::Parakeet);
        let cases = [
            (split("be", 0.44, 0.74), not_asked, &g, "audio"),
            (split("ru", 0.60, 0.60), not_asked, &g, "audio"),
            (
                split("ru", 0.55, 0.59),
                reads("Привет, как дела"),
                &g,
                "text",
            ),
            (
                split("lt", 0.79, 0.10),
                reads("Привет, как дела"),
                &g,
                "text",
            ),
            (split("lt", 0.80, 0.10), not_asked, &p, "default"),
            (
                split("be", 0.42, 0.55),
                reads("Please check my calendar"),
                &p,
                "default",
            ),
            (
                split("lt", 0.40, 0.30),
                reads("Привет hello"),
                &p,
                "default",
            ),
            (
                split("uk", 0.55, 0.40),
                reads("Привіт, як справи"),
                &p,
                "default",
            ),
            (
                split("uk", 0.55, 0.40),
                reads("ПРИВІТ, ЯК СПРАВИ"),
                &p,
                "default",
            ),
            (
                split("uk", 0.55, 0.40),
                reads("Моя її родина"),
                &p,
                "default",
            ),
            (split("uk", 0.55, 0.40), reads("Де моє море"), &p, "default"),
            (split("uk", 0.55, 0.40), reads("Новий ґанок"), &p, "default"),
            (
                split("bg", 0.60, 0.30),
                reads("Здравей, как си"),
                &p,
                "default",
            ),
            (split("sl", 0.60, 0.30), reads("Той е първи"), &p, "default"),
            (split("sl", 0.60, 0.30), reads("ТОЙ Е ПЪРВИ"), &p, "default"),
            (
                split("sl", 0.60, 0.30),
                reads("Отивам със теб"),
                &p,
                "default",
            ),
            (split("lt", 0.40, 0.30), reads("Объект готов"), &g, "text"),
            (split("lt", 0.40, 0.30), reads("Съёмка готова"), &g, "text"),
            (split("lt", 0.40, 0.30), reads("Конъюнктура"), &g, "text"),
            (split("lt", 0.40, 0.30), reads("Объявление"), &g, "text"),
            (split("bg", 0.60, 0.30), reads("Привет, это мы"), &g, "text"),
            (split("bg", 0.60, 0.30), reads("Ты дома"), &g, "text"),
            (split("bg", 0.60, 0.30), reads("ЭТО ОН"), &g, "text"),
            (split("bg", 0.60, 0.30), reads("Ещё нет"), &g, "text"),
            (split("lt", 0.40, 0.30), reads(""), &p, "default"),
            (split("lt", 0.40, 0.30), Some(None), &p, "default"),
            (None, not_asked, &p, "default"),
        ];
        for (heard, text, want, reason) in cases {
            let name = format!("{heard:?}, {text:?}");
            let opening = || text.expect("no second look here").map(String::from);
            let auto = Some(AsrArg::Auto);
            let missing = CohereState::Missing;
            let got = route(auto, None, missing, true, || heard.clone(), opening).unwrap();
            assert_eq!((&got.choice, got.reason.as_str()), (want, reason), "{name}");
            assert_eq!(got.language, top(&heard), "{name}");
        }
    }

    type Log = std::rc::Rc<std::cell::RefCell<Vec<String>>>;

    /// Logs when it opens and closes; reads `opening` in samples and "the file" in a file.
    struct Logged {
        model: &'static str,
        opening: &'static str,
        log: Log,
        removes: Option<std::path::PathBuf>,
    }

    impl TranscribeBackend for Logged {
        fn transcribe(&mut self, _: &std::path::Path) -> Result<String> {
            Ok("the file".into())
        }

        fn transcribe_samples(&mut self, _: &[f32]) -> Result<String> {
            Ok(self.opening.into())
        }
    }

    impl Drop for Logged {
        fn drop(&mut self) {
            self.log.borrow_mut().push(format!("close {}", self.model));
            if let Some(file) = &self.removes {
                let _ = std::fs::remove_file(file);
            }
        }
    }

    /// The transcript of an unsure recording whose opening reads `opening`, and the models' log.
    /// With `file_goes`, a closing model removes the recording, so a later decode fails.
    fn unsure_run(
        opening: &'static str,
        seconds: u32,
        mode: VadMode,
        file_goes: bool,
    ) -> (Result<String>, Vec<String>) {
        use crate::util::test_env::{lock, EnvGuard};
        let dir = tempfile::tempdir().unwrap();
        let env = lock();
        let _cache = EnvGuard::set(&env, "KESHA_CACHE_DIR", dir.path().to_str().unwrap());
        if mode == VadMode::On {
            let vad = dir.path().join("models/silero-vad");
            std::fs::create_dir_all(&vad).unwrap();
            std::fs::write(vad.join("silero_vad.onnx"), b"").unwrap();
        }
        let wav = dir.path().join("unsure.wav");
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 16_000,
            bits_per_sample: 8,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::create(&wav, spec).unwrap();
        for _ in 0..seconds * 16_000 {
            writer.write_sample(0i8).unwrap();
        }
        writer.finalize().unwrap();
        let request = Request {
            audio_path: wav.to_str().unwrap().into(),
            vad: mode == VadMode::On,
            no_vad: mode == VadMode::Off,
            itn: false,
            asr: Some(AsrArg::Auto),
            lang: None,
            lang_id: false,
        };
        let log = Log::default();
        let load = |asr: &AsrChoice| -> Result<Box<dyn TranscribeBackend>> {
            let model = match asr {
                AsrChoice::Parakeet => "parakeet",
                AsrChoice::Cohere { .. } => "cohere",
                AsrChoice::GigaAm { .. } => "gigaam",
            };
            log.borrow_mut().push(format!("open {model}"));
            Ok(Box::new(Logged {
                model,
                opening,
                log: log.clone(),
                removes: file_goes.then(|| wav.clone()),
            }))
        };
        let unsure = |_: &str| Ok(split("lt", 0.40, 0.30).unwrap());
        let done = execute_on(request, CohereState::Missing, true, unsure, &load);
        let stdout = match done {
            Ok(done) => Ok(done.stdout),
            Err(Failed::Route(err) | Failed::Run(err)) => Err(err),
        };
        let log = log.borrow().clone();
        (stdout, log)
    }

    /// Past the single-pass ceiling of either build, so `auto` without VAD goes in fixed windows.
    const LONG_SECONDS: u32 = if cfg!(portable) { 5 } else { 24 } * 60 + 1;

    #[test]
    fn parakeet_opened_for_the_second_look_transcribes_the_file_too() {
        let (stdout, log) = unsure_run("Please check my calendar", 1, VadMode::Off, false);
        assert_eq!(stdout.unwrap(), "the file\n");
        assert_eq!(log, ["open parakeet", "close parakeet"]);
    }

    #[test]
    fn a_long_recording_in_windows_opens_parakeet_again() {
        let (stdout, log) = unsure_run("One two", LONG_SECONDS, VadMode::Auto, false);
        assert!(stdout.unwrap().starts_with("One two"));
        let twice = [
            "open parakeet",
            "close parakeet",
            "open parakeet",
            "close parakeet",
        ];
        assert_eq!(log, twice);
    }

    #[test]
    fn parakeet_is_closed_before_the_whole_file_is_decoded() {
        for (seconds, mode) in [(LONG_SECONDS, VadMode::Auto), (1, VadMode::On)] {
            let (stdout, log) = unsure_run("One two", seconds, mode, true);
            let err = format!("{:#}", stdout.expect_err("the file went with Parakeet"));
            assert!(!err.contains("Silero"), "{mode:?} decoded the file: {err}");
            assert_eq!(log, ["open parakeet", "close parakeet"], "{mode:?}");
        }
    }

    #[test]
    fn parakeet_is_closed_before_gigaam_opens() {
        let (stdout, log) = unsure_run("Привет, как дела", 1, VadMode::Off, false);
        assert_eq!(stdout.unwrap(), "Привет, как дела\n");
        let expected = [
            "open parakeet",
            "close parakeet",
            "open gigaam",
            "close gigaam",
        ];
        assert_eq!(log, expected);
    }

    #[test]
    fn the_reason_names_who_picked_the_model() {
        let (auto, installed) = (Some(AsrArg::Auto), CohereState::Installed);
        let reason = |asr, lang, heard: Option<Detection>| {
            let got = route(asr, lang, installed, true, || heard, no_opening_text);
            got.unwrap().reason.as_str()
        };
        assert_eq!(reason(Some(AsrArg::Parakeet), Some("ru"), None), "asked");
        assert_eq!(reason(Some(AsrArg::Cohere), Some("ja"), None), "asked");
        assert_eq!(reason(auto, Some("ru"), None), "lang");
        assert_eq!(reason(auto, Some("ja"), None), "lang");
        assert_eq!(reason(auto, Some("en"), None), "default");
        assert_eq!(reason(auto, None, det("ru", 0.9)), "audio");
        assert_eq!(reason(auto, None, det("ja", 0.9)), "audio");
        assert_eq!(reason(auto, None, det("en", 0.9)), "default");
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
                no_detect,
                no_opening_text,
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
                let got = route(asr, lang, unsupported, true, no_detect, no_opening_text).unwrap();
                assert_eq!(got.choice, AsrChoice::Parakeet, "{asr:?}, --lang {lang:?}");
            }
        }
        let ja = || det("ja", 0.93);
        let got = route(
            None,
            None,
            CohereState::Installed,
            true,
            ja,
            no_opening_text,
        )
        .unwrap();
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
    fn a_named_gigaam_keeps_its_auto_hint_and_never_detects() {
        for lang in [None, Some("ru"), Some("RU_ru")] {
            let asr = Some(AsrArg::Gigaam);
            let cohere = CohereState::Installed;
            let got = route(asr, lang, cohere, true, no_detect, no_opening_text).unwrap();
            let want = (gigaam("auto"), "asked", None);
            assert_eq!(
                (got.choice, got.reason.as_str(), got.language),
                want,
                "--lang {lang:?}"
            );
        }
    }

    #[test]
    fn a_named_gigaam_needs_its_model() {
        let err = route(
            Some(AsrArg::Gigaam),
            None,
            CohereState::Missing,
            false,
            no_detect,
            no_opening_text,
        )
        .unwrap_err();
        assert_eq!(code_of(&err), ErrorCode::ModelMissing, "{err:#}");
        assert!(
            format!("{err:#}").contains("kesha install --gigaam"),
            "{err:#}"
        );
    }

    #[test]
    fn a_named_parakeet_takes_a_language_it_has() {
        let got = route(
            Some(AsrArg::Parakeet),
            Some("uk"),
            CohereState::Installed,
            false,
            no_detect,
            no_opening_text,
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
            no_detect,
            no_opening_text,
        )
        .unwrap();
        assert_eq!(got.choice, cohere("en"));
        let got = route(
            Some(AsrArg::Cohere),
            None,
            CohereState::Installed,
            false,
            no_detect,
            no_opening_text,
        )
        .unwrap();
        assert_eq!(got.choice, AsrChoice::Cohere { language: None });

        let err = route(
            Some(AsrArg::Cohere),
            Some("ja"),
            CohereState::Missing,
            false,
            no_detect,
            no_opening_text,
        )
        .unwrap_err();
        assert_eq!(code_of(&err), ErrorCode::ModelMissing, "{err:#}");
        assert!(format!("{err:#}").contains("kesha install --cohere"));

        let err = route(
            Some(AsrArg::Cohere),
            None,
            CohereState::Unsupported,
            false,
            no_detect,
            no_opening_text,
        )
        .unwrap_err();
        assert_eq!(code_of(&err), ErrorCode::UnsupportedPlatform, "{err:#}");
    }
}
