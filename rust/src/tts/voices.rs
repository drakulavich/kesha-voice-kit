//! Kokoro voice embedding files.
//!
//! Layout: 510 rows × 256 cols, f32 little-endian, contiguous. Row index selected by
//! active token count: `min(token_count - 1, 509)`.

use std::path::Path;

use crate::coded_bail;
use crate::errors::ErrorCode;

pub const VOICE_ROWS: usize = 510;
/// Dimensions per row (voice embedding width).
pub const VOICE_COLS: usize = 256;
/// Expected voice file size in bytes.
pub const VOICE_FILE_BYTES: usize = VOICE_ROWS * VOICE_COLS * 4;

/// Load a Kokoro voice file into a flat Vec of [`VOICE_ROWS`] * [`VOICE_COLS`] floats.
pub fn load_voice(path: &Path) -> anyhow::Result<Vec<f32>> {
    let bytes =
        std::fs::read(path).map_err(|e| super::model_load_failed("Kokoro voice", path, e))?;
    if bytes.len() != VOICE_FILE_BYTES {
        return Err(super::model_load_failed(
            "Kokoro voice",
            path,
            format!(
                "voice file size {} != expected {} ({} rows × {} cols × 4 bytes)",
                bytes.len(),
                VOICE_FILE_BYTES,
                VOICE_ROWS,
                VOICE_COLS
            ),
        ));
    }
    Ok(bytes
        .chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect())
}

/// Select the style embedding row for a given active-token count.
/// Indexes `voice[token_count]` (clamped to `VOICE_ROWS - 1`) to match
/// `kokoro-onnx` upstream — earlier code used `token_count - 1` (off-by-one),
/// see #207.
pub fn select_style(voice: &[f32], token_count: usize) -> &[f32] {
    let row = token_count.min(VOICE_ROWS - 1);
    &voice[row * VOICE_COLS..(row + 1) * VOICE_COLS]
}

/// Default voice id used when neither `--voice` nor auto-routing resolves one.
pub const DEFAULT_VOICE_ID: &str = "en-am_michael";

/// Darwin's `ru` default: AVSpeech Milena, zero install. Female by design, like `fr-ff_siwis`.
const RU_DARWIN_VOICE: &str = "macos-com.apple.voice.compact.ru-RU.Milena";
const RU_VOSK_VOICE: &str = "ru-vosk-m02";

/// Base language of a BCP 47 tag: lowercased, cut at the first `-` or `_`.
fn base_lang(code: &str) -> String {
    code.to_lowercase()
        .split(['-', '_'])
        .next()
        .unwrap_or_default()
        .to_string()
}

/// One cell of the `tts-synthesis` routing table. `os`/`arch` are `std::env::consts` values;
/// `hi`, `ja` and `zh` have a voice only on the darwin-arm64 FluidAudio pack.
fn voice_for_lang(code: &str, os: &str, arch: &str) -> Option<&'static str> {
    let darwin = os == "macos";
    let ane = darwin && arch == "aarch64";
    match base_lang(code).as_str() {
        "en" => Some(DEFAULT_VOICE_ID),
        "ru" if darwin => Some(RU_DARWIN_VOICE),
        "ru" => Some(RU_VOSK_VOICE),
        "es" => Some("es-em_alex"),
        "fr" => Some("fr-ff_siwis"),
        "it" => Some("it-im_nicola"),
        "pt" => Some("pt-pm_alex"),
        "hi" if ane => Some("hi-hm_omega"),
        "ja" if ane => Some("ja-jm_kumo"),
        "zh" if ane => Some("zh-zm_050"),
        _ => None,
    }
}

fn is_cyrillic(c: char) -> bool {
    matches!(c, '\u{0400}'..='\u{052F}' | '\u{1C80}'..='\u{1C8F}' | '\u{2DE0}'..='\u{2DFF}' | '\u{A640}'..='\u{A69F}')
}

fn is_devanagari(c: char) -> bool {
    matches!(c, '\u{0900}'..='\u{097F}')
}

fn is_japanese(c: char) -> bool {
    matches!(c, '\u{3040}'..='\u{30FF}' | '\u{3400}'..='\u{4DBF}' | '\u{4E00}'..='\u{9FFF}')
}

/// More than half of the words that hold a letter hold a Cyrillic one (#1387).
fn mostly_cyrillic_words(text: &str) -> bool {
    let words: Vec<&str> = text
        .split_whitespace()
        .filter(|w| w.chars().any(char::is_alphabetic))
        .collect();
    words.iter().filter(|w| w.chars().any(is_cyrillic)).count() * 2 > words.len()
}

/// The Kokoro packs for `ja` and `hi` read Latin input only, so native-script text goes to
/// an AVSpeech voice of the locale (T2-10).
struct NativeScriptRoute {
    locale: &'static str,
    /// Apple's male voice for the locale, preferred at any quality variant.
    preferred_name: Option<&'static str>,
    is_native: fn(char) -> bool,
}

fn native_script_route(base: &str) -> Option<NativeScriptRoute> {
    match base {
        // macOS ships Lekha (female) as its only hi-IN voice: a documented exception, like Milena.
        "hi" => Some(NativeScriptRoute {
            locale: "hi-IN",
            preferred_name: None,
            is_native: is_devanagari,
        }),
        "ja" => Some(NativeScriptRoute {
            locale: "ja-JP",
            preferred_name: Some("Otoya"),
            is_native: is_japanese,
        }),
        _ => None,
    }
}

fn native_script_override(
    base: &str,
    text: &str,
    os: &str,
    avspeech_voices: impl FnOnce() -> Vec<String>,
) -> Option<String> {
    if os != "macos" {
        return None;
    }
    let route = native_script_route(base)?;
    let native = text.chars().filter(|&c| (route.is_native)(c)).count();
    let latin = text.chars().filter(char::is_ascii_alphabetic).count();
    if native <= latin {
        return None;
    }
    let marker = format!(".{}.", route.locale);
    let for_locale: Vec<String> = avspeech_voices()
        .into_iter()
        .filter(|id| id.starts_with("macos-") && id.contains(&marker))
        .collect();
    let preferred = route.preferred_name.and_then(|name| {
        let suffix = format!(".{name}");
        for_locale.iter().find(|id| id.ends_with(&suffix)).cloned()
    });
    preferred.or_else(|| for_locale.into_iter().next())
}

/// The voice `say --voice auto` speaks with, `None` for the Default voice. `lang` is the
/// stated or detected language (`""` for none) at `confidence`; a stated one counts as 1.0.
/// `avspeech_voices` is called only for native-script `ja`/`hi` text on macOS, and an
/// empty list keeps the Kokoro voice.
pub fn route_voice(
    lang: &str,
    confidence: f64,
    text: &str,
    os: &str,
    arch: &str,
    avspeech_voices: impl FnOnce() -> Vec<String>,
) -> Option<String> {
    if confidence < 0.5 {
        if !mostly_cyrillic_words(text) {
            return None;
        }
        return voice_for_lang("ru", os, arch).map(str::to_string);
    }
    native_script_override(&base_lang(lang), text, os, avspeech_voices)
        .or_else(|| voice_for_lang(lang, os, arch).map(str::to_string))
}

/// Resolved engine + paths for a given voice id.
#[derive(Debug)]
pub enum ResolvedVoice {
    Kokoro {
        model_path: std::path::PathBuf,
        voice_path: std::path::PathBuf,
        espeak_lang: &'static str,
    },
    /// Kokoro via FluidAudio CoreML sidecar on darwin-arm64.
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    FluidKokoro {
        voice_id: String,
        espeak_lang: &'static str,
    },
    /// Vosk-TTS multi-speaker Russian (replaces Piper-ru per spec/PR for #210).
    Vosk {
        model_dir: std::path::PathBuf,
        speaker_id: u32,
    },
    /// macOS system TTS via AVSpeechSynthesizer (#141). The voice id is
    /// whatever the user passed after the `macos-` prefix — forwarded to the
    /// Swift helper, which tries `AVSpeechSynthesisVoice(identifier:)` first
    /// and falls back to `AVSpeechSynthesisVoice(language:)`.
    #[cfg(system_tts)]
    AVSpeech { voice_id: String },
}

impl ResolvedVoice {
    pub fn espeak_lang(&self) -> &'static str {
        match self {
            Self::Kokoro { espeak_lang, .. } => espeak_lang,
            #[cfg(all(system_kokoro, target_arch = "aarch64"))]
            Self::FluidKokoro { espeak_lang, .. } => espeak_lang,
            Self::Vosk { .. } => "",
            // AVSpeech does its own G2P; the espeak language tag is unused.
            #[cfg(system_tts)]
            Self::AVSpeech { .. } => "",
        }
    }
}

/// The prefixes this build's [`resolve_voice`] actually routes, so the unknown-language hint cannot drift from it (T2-2).
fn supported_prefixes() -> String {
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    let kokoro = "'en-*', 'es-*', 'fr-*', 'hi-*', 'it-*', 'ja-*', 'pt-*', 'zh-*'";
    #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
    let kokoro = "'en-*', 'es-*', 'fr-*', 'it-*', 'pt-*'";
    #[cfg(system_tts)]
    let system = ", 'macos-*'";
    #[cfg(not(system_tts))]
    let system = "";
    format!("{kokoro}, 'ru-*'{system}")
}

/// Parse a voice id like `en-am_michael` or `ru-ruslan` into engine + paths.
pub fn resolve_voice(cache_dir: &Path, voice_id: &str) -> anyhow::Result<ResolvedVoice> {
    let Some((lang, name)) = voice_id.split_once('-') else {
        coded_bail!(
            ErrorCode::VoiceUnknown,
            "voice id must be in 'lang-name' form (got '{voice_id}')"
        );
    };
    match lang {
        "en" => resolve_kokoro(cache_dir, voice_id, name),
        #[cfg(all(system_kokoro, target_arch = "aarch64"))]
        "es" | "fr" | "hi" | "it" | "ja" | "pt" | "zh" => resolve_fluid_kokoro(voice_id),
        #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
        "es" | "fr" | "it" | "pt" => resolve_multilang_kokoro(cache_dir, voice_id, lang, name),
        "ru" => {
            let suffix = name.strip_prefix("vosk-").unwrap_or(name);
            resolve_vosk_ru(cache_dir, voice_id, suffix)
        }
        #[cfg(system_tts)]
        "macos" => {
            if name.is_empty() {
                coded_bail!(
                    ErrorCode::VoiceUnknown,
                    "'macos-' voice id requires a suffix (identifier or language code, e.g. macos-en-US)"
                );
            }
            Ok(ResolvedVoice::AVSpeech {
                voice_id: name.to_string(),
            })
        }
        #[cfg(not(system_tts))]
        "macos" => coded_bail!(
            ErrorCode::UnsupportedPlatform,
            "'macos-*' voices require a macOS build with --features system_tts (got '{voice_id}')"
        ),
        other => {
            coded_bail!(
                ErrorCode::VoiceUnknown,
                "language '{other}' not supported (use {})",
                supported_prefixes()
            )
        }
    }
}

/// Shared Kokoro path-construction + existence-check for both English and multilingual paths.
/// Unconditional (no cfg gate): `resolve_kokoro` references it on `system_kokoro` builds
/// inside its `#[allow(unreachable_code)]` ONNX fallback, so gating it out breaks that build.
fn build_kokoro_voice(
    cache_dir: &Path,
    voice_id: &str,
    pack_name: &str,
    espeak_lang: &'static str,
) -> anyhow::Result<ResolvedVoice> {
    let model_path = crate::models::join_rel(cache_dir, "models/kokoro-82m/model.onnx");
    let voice_path = crate::models::join_rel(cache_dir, "models/kokoro-82m/voices")
        .join(format!("{pack_name}.bin"));
    if !voice_path.exists() {
        coded_bail!(
            ErrorCode::ModelMissing,
            "voice '{voice_id}' not installed. run: kesha install --tts"
        );
    }
    if !model_path.exists() {
        coded_bail!(
            ErrorCode::ModelMissing,
            "kokoro model not installed at {}. run: kesha install --tts",
            model_path.display()
        );
    }
    Ok(ResolvedVoice::Kokoro {
        model_path,
        voice_path,
        espeak_lang,
    })
}

/// ONNX Kokoro path for es/fr/it/pt voices.
/// Only compiled on non-`system_kokoro` builds; on darwin-arm64 these route through `resolve_fluid_kokoro`.
#[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
fn resolve_multilang_kokoro(
    cache_dir: &Path,
    voice_id: &str,
    lang: &str,
    name: &str,
) -> anyhow::Result<ResolvedVoice> {
    let resolved_name = if name.is_empty() {
        default_voice_for_lang(lang)
    } else {
        name
    };

    let espeak_lang: &'static str = match lang {
        "es" => "es",
        // BRAND-RULE EXCEPTION (CLAUDE.md "default voices must be male"):
        // Kokoro v1.0 ships NO male French voice — only ff_siwis (female). fr
        // therefore defaults to ff_siwis until a male fr voice exists. es/it/pt
        // default to male (em_alex/im_nicola/pm_alex). Revisit on a male fr voice.
        "fr" => "fr",
        "it" => "it",
        "pt" => "pt",
        _ => unreachable!("resolve_multilang_kokoro called with unexpected lang '{lang}'"),
    };

    build_kokoro_voice(cache_dir, voice_id, resolved_name, espeak_lang)
}

/// Default voice pack name (without `.bin`) for each supported non-English Kokoro language.
#[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
fn default_voice_for_lang(lang: &str) -> &'static str {
    match lang {
        "es" => "em_alex",   // male ✓
        "fr" => "ff_siwis", // female — Kokoro v1.0 has no male fr voice (CLAUDE.md brand-rule exception)
        "it" => "im_nicola", // male ✓
        "pt" => "pm_alex",  // male ✓
        _ => unreachable!("default_voice_for_lang called with unexpected lang '{lang}'"),
    }
}

fn resolve_kokoro(_cache_dir: &Path, voice_id: &str, name: &str) -> anyhow::Result<ResolvedVoice> {
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    {
        let _ = name;
        return resolve_fluid_kokoro(voice_id);
    }
    #[allow(unreachable_code)]
    build_kokoro_voice(_cache_dir, voice_id, name, "en-us")
}

#[cfg(all(system_kokoro, target_arch = "aarch64"))]
fn resolve_fluid_kokoro(voice_id: &str) -> anyhow::Result<ResolvedVoice> {
    let Some(spec) = crate::tts::fluid_kokoro::resolve_voice(voice_id) else {
        coded_bail!(
            ErrorCode::VoiceUnknown,
            "unknown FluidAudio Kokoro voice '{voice_id}'. run: kesha say --list-voices"
        );
    };
    Ok(ResolvedVoice::FluidKokoro {
        voice_id: spec.fluid_id.to_string(),
        espeak_lang: spec.lang,
    })
}

fn resolve_vosk_ru(
    cache_dir: &Path,
    voice_id: &str,
    suffix: &str,
) -> anyhow::Result<ResolvedVoice> {
    let speaker_id: u32 = match suffix {
        "f01" => 0,
        "f02" => 1,
        "f03" => 2,
        "m01" => 3,
        "m02" => 4,
        _ => coded_bail!(
            ErrorCode::VoiceUnknown,
            "unknown Russian voice '{voice_id}'. valid: ru-vosk-f01, ru-vosk-f02, \
             ru-vosk-f03, ru-vosk-m01, ru-vosk-m02"
        ),
    };
    let model_dir = crate::models::model_dir_at(crate::models::ModelKind::VoskRu, cache_dir);
    if !crate::models::is_cached_in(crate::models::ModelKind::VoskRu, &model_dir) {
        coded_bail!(
            ErrorCode::ModelMissing,
            "voice '{voice_id}' not installed. run: kesha install --tts"
        );
    }
    Ok(ResolvedVoice::Vosk {
        model_dir,
        speaker_id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::path::PathBuf;

    fn write_bytes(bytes: &[u8]) -> tempfile::NamedTempFile {
        let mut tmp = tempfile::NamedTempFile::new().unwrap();
        tmp.write_all(bytes).unwrap();
        tmp
    }

    #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
    fn unwrap_kokoro(r: ResolvedVoice) -> (PathBuf, PathBuf, &'static str) {
        match r {
            ResolvedVoice::Kokoro {
                model_path,
                voice_path,
                espeak_lang,
            } => (model_path, voice_path, espeak_lang),
            _ => panic!("expected ResolvedVoice::Kokoro"),
        }
    }

    fn unwrap_vosk(r: ResolvedVoice) -> (PathBuf, u32) {
        match r {
            ResolvedVoice::Vosk {
                model_dir,
                speaker_id,
            } => (model_dir, speaker_id),
            _ => panic!("expected ResolvedVoice::Vosk"),
        }
    }

    #[test]
    fn load_rejects_wrong_size() {
        let tmp = write_bytes(&[0u8; 100]);
        let err = load_voice(tmp.path()).unwrap_err();
        assert!(err.to_string().contains("voice file size"));
    }

    #[test]
    fn load_ok_for_correct_size() {
        let tmp = write_bytes(&vec![0u8; VOICE_FILE_BYTES]);
        let voice = load_voice(tmp.path()).unwrap();
        assert_eq!(voice.len(), VOICE_ROWS * VOICE_COLS);
    }

    #[test]
    fn select_style_clamps_high_indices() {
        let voice = vec![0.0; VOICE_ROWS * VOICE_COLS];
        let s = select_style(&voice, 10_000);
        assert_eq!(s.len(), VOICE_COLS);
    }

    #[test]
    fn select_style_picks_correct_row() {
        let mut voice = Vec::with_capacity(VOICE_ROWS * VOICE_COLS);
        for row in 0..VOICE_ROWS {
            for _ in 0..VOICE_COLS {
                voice.push(row as f32);
            }
        }
        // token_count = 8 picks row 8 (kokoro-onnx uses voice[len(tokens)]).
        let s = select_style(&voice, 8);
        assert_eq!(s[0], 8.0);
        assert_eq!(s[VOICE_COLS - 1], 8.0);
    }

    #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
    fn populate_cache(cache: &Path) {
        let voices = cache.join("models/kokoro-82m/voices");
        std::fs::create_dir_all(&voices).unwrap();
        std::fs::write(voices.join("am_michael.bin"), vec![0u8; VOICE_FILE_BYTES]).unwrap();
        std::fs::write(cache.join("models/kokoro-82m/model.onnx"), b"dummy").unwrap();
    }

    #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
    #[test]
    fn resolve_installed_kokoro_voice() {
        let tmp = tempfile::tempdir().unwrap();
        populate_cache(tmp.path());
        let r = resolve_voice(tmp.path(), "en-am_michael").unwrap();
        let (model_path, voice_path, espeak_lang) = unwrap_kokoro(r);
        assert!(voice_path.ends_with("am_michael.bin"));
        assert!(model_path.ends_with("model.onnx"));
        assert_eq!(espeak_lang, "en-us");
    }

    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    #[test]
    fn resolve_kokoro_voice_uses_fluid_audio_on_darwin() {
        let tmp = tempfile::tempdir().unwrap();
        let r = resolve_voice(tmp.path(), "en-am_michael").unwrap();
        match r {
            ResolvedVoice::FluidKokoro {
                voice_id,
                espeak_lang,
            } => {
                assert_eq!(voice_id, "am_michael");
                assert_eq!(espeak_lang, "en-us");
            }
            other => panic!("expected FluidKokoro, got {other:?}"),
        }
    }

    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    #[test]
    fn resolve_multilingual_kokoro_voice_uses_fluid_audio_on_darwin() {
        let tmp = tempfile::tempdir().unwrap();
        let r = resolve_voice(tmp.path(), "es-em_alex").unwrap();
        match r {
            ResolvedVoice::FluidKokoro {
                voice_id,
                espeak_lang,
            } => {
                assert_eq!(voice_id, "em_alex");
                assert_eq!(espeak_lang, "es");
            }
            other => panic!("expected FluidKokoro, got {other:?}"),
        }
    }

    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    #[test]
    fn reject_cross_language_fluid_kokoro_alias() {
        let tmp = tempfile::tempdir().unwrap();
        let err = resolve_voice(tmp.path(), "en-em_alex")
            .unwrap_err()
            .to_string();
        assert!(
            err.contains("unknown FluidAudio Kokoro voice"),
            "msg: {err}"
        );
    }

    #[cfg(system_tts)]
    #[test]
    fn resolve_macos_voice_returns_avspeech() {
        let tmp = tempfile::tempdir().unwrap();
        let r = resolve_voice(tmp.path(), "macos-com.apple.voice.compact.en-US.Samantha").unwrap();
        match r {
            ResolvedVoice::AVSpeech { voice_id } => {
                // Prefix stripped; the rest (including embedded dashes) passes through.
                assert_eq!(voice_id, "com.apple.voice.compact.en-US.Samantha");
            }
            other => panic!("expected AVSpeech, got {other:?}"),
        }
    }

    #[cfg(system_tts)]
    #[test]
    fn resolve_macos_empty_suffix_errors() {
        // `macos-` alone would forward an empty string to the Swift helper,
        // which then fails with an unhelpful "voice not found". Reject early.
        let tmp = tempfile::tempdir().unwrap();
        let err = resolve_voice(tmp.path(), "macos-").unwrap_err().to_string();
        assert!(err.contains("requires a suffix"), "msg: {err}");
    }

    #[cfg(system_tts)]
    #[test]
    fn resolve_macos_short_voice_id_works() {
        let tmp = tempfile::tempdir().unwrap();
        let r = resolve_voice(tmp.path(), "macos-en-US").unwrap();
        match r {
            ResolvedVoice::AVSpeech { voice_id } => assert_eq!(voice_id, "en-US"),
            other => panic!("expected AVSpeech, got {other:?}"),
        }
    }

    #[cfg(not(system_tts))]
    #[test]
    fn resolve_macos_voice_errors_without_feature() {
        let tmp = tempfile::tempdir().unwrap();
        let err = resolve_voice(tmp.path(), "macos-en-US").unwrap_err();
        assert!(err.to_string().contains("system_tts"), "msg: {err}");
        // Missing the macOS feature is a platform failure, not an unknown voice.
        assert_eq!(crate::errors::code_of(&err), ErrorCode::UnsupportedPlatform);
    }

    fn populate_vosk_ru(cache: &Path) {
        let dir = cache.join("models/vosk-ru");
        std::fs::create_dir_all(dir.join("bert")).unwrap();
        std::fs::write(dir.join("model.onnx"), b"dummy").unwrap();
        std::fs::write(dir.join("dictionary"), b"dummy").unwrap();
        std::fs::write(dir.join("config.json"), b"{}").unwrap();
        std::fs::write(dir.join("bert/model.onnx"), b"dummy").unwrap();
        std::fs::write(dir.join("bert/vocab.txt"), b"v").unwrap();
    }

    #[test]
    fn resolve_vosk_ru_default_voice() {
        let tmp = tempfile::tempdir().unwrap();
        populate_vosk_ru(tmp.path());
        let r = resolve_voice(tmp.path(), "ru-vosk-m02").unwrap();
        let (model_dir, speaker_id) = unwrap_vosk(r);
        assert!(model_dir.ends_with("models/vosk-ru"));
        assert_eq!(speaker_id, 4);
    }

    #[test]
    fn espeak_lang_vosk_returns_empty() {
        let tmp = tempfile::tempdir().unwrap();
        populate_vosk_ru(tmp.path());
        let r = resolve_voice(tmp.path(), "ru-vosk-m01").unwrap();
        assert_eq!(r.espeak_lang(), "");
    }

    /// Through the accessor rather than the variant field: `say` hands this tag to
    /// G2P, so an empty string phonemises an English voice as the default language.
    #[test]
    fn espeak_lang_reports_the_kokoro_language_tag() {
        let tmp = tempfile::tempdir().unwrap();
        #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
        populate_cache(tmp.path());
        let r = resolve_voice(tmp.path(), "en-am_michael").unwrap();
        assert_eq!(r.espeak_lang(), "en-us");
    }

    #[test]
    fn resolve_vosk_ru_all_speaker_ids() {
        let tmp = tempfile::tempdir().unwrap();
        populate_vosk_ru(tmp.path());
        for (id, n) in [
            ("f01", 0u32),
            ("f02", 1),
            ("f03", 2),
            ("m01", 3),
            ("m02", 4),
        ] {
            let voice = format!("ru-vosk-{id}");
            let (_, speaker_id) = unwrap_vosk(resolve_voice(tmp.path(), &voice).unwrap());
            assert_eq!(speaker_id, n, "{voice}");
        }
    }

    #[test]
    fn resolve_vosk_ru_unknown_speaker_errors() {
        let tmp = tempfile::tempdir().unwrap();
        populate_vosk_ru(tmp.path());
        let err = resolve_voice(tmp.path(), "ru-vosk-zzz")
            .unwrap_err()
            .to_string();
        assert!(err.contains("vosk"), "msg: {err}");
    }

    #[test]
    fn resolve_vosk_ru_missing_model_errors_with_install_hint() {
        let tmp = tempfile::tempdir().unwrap();
        let err = resolve_voice(tmp.path(), "ru-vosk-m02")
            .unwrap_err()
            .to_string();
        assert!(err.contains("install --tts"), "msg: {err}");
    }

    // ONNX Kokoro install-check path: en voices resolve to a cached model file
    // here, but on darwin-arm64 `system_kokoro` they resolve through FluidAudio
    // (which validates the id and defers model loading), so the "install --tts"
    // hint doesn't apply — gate this test off the fluid build.
    #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
    #[test]
    fn resolve_missing_voice_errors_with_hint() {
        let tmp = tempfile::tempdir().unwrap();
        // Cache exists but voice does not
        let err = resolve_voice(tmp.path(), "en-am_michael").unwrap_err();
        assert!(err.to_string().contains("install --tts"), "msg: {err}");
    }

    #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
    #[test]
    fn resolve_missing_model_errors() {
        let tmp = tempfile::tempdir().unwrap();
        let voices = tmp.path().join("models/kokoro-82m/voices");
        std::fs::create_dir_all(&voices).unwrap();
        std::fs::write(voices.join("am_michael.bin"), vec![0u8; VOICE_FILE_BYTES]).unwrap();
        let err = resolve_voice(tmp.path(), "en-am_michael").unwrap_err();
        assert!(err.to_string().contains("install --tts"), "msg: {err}");
    }

    #[test]
    fn resolve_bad_id_format() {
        let tmp = tempfile::tempdir().unwrap();
        let err = resolve_voice(tmp.path(), "gibberish").unwrap_err();
        assert!(err.to_string().contains("lang-name"));
        assert_eq!(crate::errors::code_of(&err), ErrorCode::VoiceUnknown);
    }

    #[test]
    fn the_unknown_language_hint_lists_exactly_the_prefixes_this_build_routes() {
        let tmp = tempfile::tempdir().unwrap();
        let hint = supported_prefixes();
        for id in [
            "en-am_michael",
            "es-em_alex",
            "fr-ff_siwis",
            "hi-hm_omega",
            "it-im_nicola",
            "ja-jm_kumo",
            "pt-pm_alex",
            "zh-zm_050",
            "ru-vosk-m02",
            "macos-en-US",
        ] {
            let lang = id.split_once('-').unwrap().0;
            let code = resolve_voice(tmp.path(), id)
                .err()
                .map(|e| crate::errors::code_of(&e));
            let routed = !matches!(
                code,
                Some(ErrorCode::VoiceUnknown) | Some(ErrorCode::UnsupportedPlatform)
            );
            assert_eq!(
                hint.contains(&format!("'{lang}-*'")),
                routed,
                "'{lang}-*' is {} by this build but {} in the hint: {hint}",
                if routed { "routed" } else { "refused" },
                if routed { "missing" } else { "listed" }
            );
        }
    }

    #[test]
    fn resolve_unsupported_language() {
        let tmp = tempfile::tempdir().unwrap();
        // Use a language that is unsupported on all builds (zh is only available
        // on darwin-arm64 system_kokoro; de is never supported).
        let err = resolve_voice(tmp.path(), "de-something").unwrap_err();
        // The error code is the stable contract across builds (docs/errors.md).
        assert_eq!(
            crate::errors::code_of(&err),
            ErrorCode::VoiceUnknown,
            "msg: {err}"
        );
    }

    #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
    fn populate_multilang_cache(cache: &Path) {
        let voices = cache.join("models/kokoro-82m/voices");
        std::fs::create_dir_all(&voices).unwrap();
        for name in ["em_alex", "ff_siwis", "im_nicola", "pm_alex"] {
            std::fs::write(
                voices.join(format!("{name}.bin")),
                vec![0u8; VOICE_FILE_BYTES],
            )
            .unwrap();
        }
        std::fs::write(cache.join("models/kokoro-82m/model.onnx"), b"dummy").unwrap();
    }

    #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
    #[test]
    fn resolve_multilang_voices_on_onnx_path() {
        let tmp = tempfile::tempdir().unwrap();
        populate_multilang_cache(tmp.path());

        let cases = [
            ("es-em_alex", "em_alex", "es"),
            ("fr-ff_siwis", "ff_siwis", "fr"),
            ("it-im_nicola", "im_nicola", "it"),
            ("pt-pm_alex", "pm_alex", "pt"),
        ];
        for (voice_id, expected_pack, expected_lang) in cases {
            let r = resolve_voice(tmp.path(), voice_id)
                .unwrap_or_else(|e| panic!("{voice_id} failed: {e}"));
            let (model_path, voice_path, espeak_lang) = unwrap_kokoro(r);
            assert!(
                voice_path.ends_with(format!("{expected_pack}.bin")),
                "{voice_id}: wrong voice_path {voice_path:?}"
            );
            assert!(
                model_path.ends_with("model.onnx"),
                "{voice_id}: wrong model_path {model_path:?}"
            );
            assert_eq!(espeak_lang, expected_lang, "{voice_id}: wrong espeak_lang");
        }
    }

    #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
    #[test]
    fn multilang_missing_voice_errors_with_install_hint() {
        let tmp = tempfile::tempdir().unwrap();
        let err = resolve_voice(tmp.path(), "es-em_alex").unwrap_err();
        assert!(err.to_string().contains("install --tts"), "msg: {err}");
        assert_eq!(crate::errors::code_of(&err), ErrorCode::ModelMissing);
    }

    // "es-" splits to lang="es", name="" — triggers default_voice_for_lang; verifies espeak_lang matches.
    #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
    #[test]
    fn multilang_default_voice_for_lang() {
        let cases: &[(&str, &str, &str)] = &[
            ("es", "em_alex", "es"),
            ("fr", "ff_siwis", "fr"), // female — sole French voice in Kokoro v1.0
            ("it", "im_nicola", "it"),
            ("pt", "pm_alex", "pt"),
        ];
        let tmp = tempfile::tempdir().unwrap();
        populate_multilang_cache(tmp.path());
        for &(lang, expected_pack, expected_espeak) in cases {
            let voice_id = format!("{lang}-");
            let r = resolve_voice(tmp.path(), &voice_id)
                .unwrap_or_else(|e| panic!("{voice_id} failed: {e}"));
            let (_, voice_path, espeak_lang) = unwrap_kokoro(r);
            assert!(
                voice_path.ends_with(format!("{expected_pack}.bin").as_str()),
                "{lang}: wrong voice_path {voice_path:?}"
            );
            assert_eq!(espeak_lang, expected_espeak, "{lang}: wrong espeak_lang");
        }
    }

    const MILENA: &str = "macos-com.apple.voice.compact.ru-RU.Milena";
    const DARWIN_ARM64: (&str, &str) = ("macos", "aarch64");
    const DARWIN_X64: (&str, &str) = ("macos", "x86_64");
    const LINUX: (&str, &str) = ("linux", "x86_64");
    const WINDOWS: (&str, &str) = ("windows", "x86_64");

    fn no_voices() -> Vec<String> {
        Vec::new()
    }

    fn route_stated(lang: &str, (os, arch): (&str, &str)) -> Option<String> {
        route_voice(lang, 1.0, "text", os, arch, no_voices)
    }

    /// The `tts-synthesis` routing table, one row per language: darwin-arm64, darwin-x64, Linux, Windows.
    #[test]
    fn route_voice_maps_every_row_of_the_routing_table() {
        let rows: &[(&str, [Option<&str>; 4])] = &[
            ("en", [Some("en-am_michael"); 4]),
            (
                "ru",
                [
                    Some(MILENA),
                    Some(MILENA),
                    Some("ru-vosk-m02"),
                    Some("ru-vosk-m02"),
                ],
            ),
            ("es", [Some("es-em_alex"); 4]),
            ("fr", [Some("fr-ff_siwis"); 4]),
            ("hi", [Some("hi-hm_omega"), None, None, None]),
            ("it", [Some("it-im_nicola"); 4]),
            ("ja", [Some("ja-jm_kumo"), None, None, None]),
            ("pt", [Some("pt-pm_alex"); 4]),
            ("zh", [Some("zh-zm_050"), None, None, None]),
        ];
        for (lang, expected) in rows {
            for (column, want) in [DARWIN_ARM64, DARWIN_X64, LINUX, WINDOWS]
                .into_iter()
                .zip(expected)
            {
                assert_eq!(
                    route_stated(lang, column).as_deref(),
                    *want,
                    "{lang} on {column:?}"
                );
            }
        }
    }

    #[test]
    fn route_voice_reads_the_base_language_of_a_tag() {
        for (tag, want) in [
            ("es-ES", "es-em_alex"),
            ("fr-CA", "fr-ff_siwis"),
            ("pt-BR", "pt-pm_alex"),
            ("zh-Hans", "zh-zm_050"),
            ("EN_us", "en-am_michael"),
            ("en-US", "en-am_michael"),
        ] {
            assert_eq!(
                route_stated(tag, DARWIN_ARM64).as_deref(),
                Some(want),
                "{tag}"
            );
        }
    }

    #[test]
    fn route_voice_gives_the_default_voice_to_an_unmapped_or_missing_language() {
        assert_eq!(route_stated("de", LINUX), None);
        assert_eq!(route_stated("ko", DARWIN_ARM64), None);
        assert_eq!(route_stated("xx", DARWIN_ARM64), None);
        assert_eq!(route_stated("", DARWIN_ARM64), None);
    }

    #[test]
    fn route_voice_ignores_a_detection_below_half_confidence() {
        let (os, arch) = DARWIN_ARM64;
        assert_eq!(route_voice("es", 0.3, "Hola", os, arch, no_voices), None);
        assert_eq!(
            route_voice("es", 0.5, "Hola", os, arch, no_voices).as_deref(),
            Some("es-em_alex")
        );
    }

    // #1387: a short Russian sentence carrying a URL and a product name leaves detection inconclusive.
    const ISSUE_TEXT: &str =
        "Ссылка на документ: docs.google.com/document/d/abc, пароль в 1Password.";

    #[test]
    fn route_voice_sends_mostly_cyrillic_text_to_russian_when_detection_is_inconclusive() {
        let (os, arch) = DARWIN_ARM64;
        assert_eq!(
            route_voice("en", 0.367, ISSUE_TEXT, os, arch, no_voices).as_deref(),
            Some(MILENA)
        );
        let (os, arch) = LINUX;
        assert_eq!(
            route_voice("", 0.0, ISSUE_TEXT, os, arch, no_voices).as_deref(),
            Some("ru-vosk-m02")
        );
    }

    #[test]
    fn route_voice_keeps_the_default_voice_unless_most_words_are_cyrillic() {
        let mixed = "Say привет to the new release notes";
        let (os, arch) = DARWIN_ARM64;
        assert_eq!(
            route_voice("en", 0.9, mixed, os, arch, no_voices).as_deref(),
            Some("en-am_michael")
        );
        let (os, arch) = LINUX;
        assert_eq!(route_voice("", 0.0, mixed, os, arch, no_voices), None);
        assert_eq!(
            route_voice("", 0.0, "Привет Hello", os, arch, no_voices),
            None
        );
        assert_eq!(
            route_voice(
                "uk",
                0.9,
                "Привіт, як справи у вас сьогодні?",
                os,
                arch,
                no_voices
            ),
            None
        );
    }

    const INSTALLED: &[&str] = &[
        "en-am_michael",
        "hi-hm_omega",
        "ja-jm_kumo",
        "macos-com.apple.eloquence.ja-JP.Eddy",
        "macos-com.apple.voice.compact.ja-JP.Otoya",
        "macos-com.apple.voice.super-compact.hi-IN.Lekha",
        "macos-com.apple.voice.super-compact.ja-JP.Kyoko",
    ];

    fn installed_without(drop: &str) -> Vec<String> {
        INSTALLED
            .iter()
            .filter(|v| !v.contains(drop))
            .map(|v| v.to_string())
            .collect()
    }

    fn route_on_mac(lang: &str, text: &str, voices: Vec<String>) -> Option<String> {
        let (os, arch) = DARWIN_ARM64;
        route_voice(lang, 1.0, text, os, arch, || voices)
    }

    #[test]
    fn route_voice_sends_native_script_japanese_to_the_male_ja_jp_voice() {
        assert_eq!(
            route_on_mac("ja", "こんにちは世界", installed_without("none")).as_deref(),
            Some("macos-com.apple.voice.compact.ja-JP.Otoya")
        );
    }

    #[test]
    fn route_voice_sends_devanagari_hindi_to_lekha() {
        assert_eq!(
            route_on_mac("hi", "नमस्ते दुनिया", installed_without("none")).as_deref(),
            Some("macos-com.apple.voice.super-compact.hi-IN.Lekha")
        );
    }

    #[test]
    fn route_voice_takes_the_first_locale_voice_when_the_male_one_is_missing() {
        assert_eq!(
            route_on_mac("ja", "こんにちは世界", installed_without(".Otoya")).as_deref(),
            Some("macos-com.apple.eloquence.ja-JP.Eddy")
        );
    }

    #[test]
    fn route_voice_keeps_kokoro_for_romanized_japanese() {
        assert_eq!(
            route_on_mac("ja", "konnichiwa sekai", installed_without("none")).as_deref(),
            Some("ja-jm_kumo")
        );
    }

    // The two cases where the override fails: the Kokoro voice stays, so the engine refuses with its own hint.
    #[test]
    fn route_voice_keeps_kokoro_when_no_ja_jp_voice_is_installed() {
        assert_eq!(
            route_on_mac("ja", "こんにちは世界", installed_without(".ja-JP.")).as_deref(),
            Some("ja-jm_kumo")
        );
    }

    #[test]
    fn route_voice_keeps_kokoro_when_the_avspeech_list_cannot_be_read() {
        assert_eq!(
            route_on_mac("hi", "नमस्ते दुनिया", Vec::new()).as_deref(),
            Some("hi-hm_omega")
        );
    }

    #[test]
    fn route_voice_lists_avspeech_voices_only_for_native_script_text_on_macos() {
        let (os, arch) = DARWIN_ARM64;
        let refuse = || -> Vec<String> { panic!("the AVSpeech list must not be read") };
        assert_eq!(
            route_voice("es", 1.0, "Hola mundo", os, arch, refuse).as_deref(),
            Some("es-em_alex")
        );
        let (os, arch) = LINUX;
        assert_eq!(
            route_voice("ja", 1.0, "こんにちは世界", os, arch, refuse),
            None
        );
    }

    /// The default for every language a build advertises is male, bar the documented exceptions (#791).
    #[test]
    fn route_voice_routes_every_language_to_a_male_voice_bar_the_documented_exceptions() {
        let female_by_design = ["fr-ff_siwis", MILENA];
        let male = |id: &str| {
            id.split_once('-').is_some_and(|(_, name)| {
                name.starts_with("vosk-m") || name.as_bytes().get(1) == Some(&b'm')
            })
        };
        let mut offenders = Vec::new();
        for column in [DARWIN_ARM64, DARWIN_X64, LINUX, WINDOWS] {
            for lang in ["en", "ru", "es", "fr", "hi", "it", "ja", "pt", "zh"] {
                if let Some(voice) = route_stated(lang, column) {
                    if !male(&voice) && !female_by_design.contains(&voice.as_str()) {
                        offenders.push(format!("{column:?} {lang} -> {voice}"));
                    }
                }
            }
        }
        assert!(offenders.is_empty(), "{offenders:?}");
    }

    /// A language this build advertises without a route would fall back to English (#769),
    /// and a route to a language it cannot synthesise would only ever be refused.
    #[test]
    fn route_voice_covers_exactly_what_this_build_can_synthesise() {
        let (os, arch) = (std::env::consts::OS, std::env::consts::ARCH);
        let advertised = crate::models::tts_languages();
        for lang in &advertised {
            let voice = route_stated(lang, (os, arch))
                .unwrap_or_else(|| panic!("{lang} is advertised but routes nowhere"));
            let prefix = voice.split('-').next().unwrap();
            assert!(
                prefix == "macos" || advertised.contains(&prefix),
                "{lang} -> {voice}, which this build does not advertise"
            );
        }
    }

    // Test the "voice file present but model.onnx missing" branch in resolve_multilang_kokoro.
    // This exercises lines 198-203 (model_path check), which the "no files at all" test skips.
    #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
    #[test]
    fn multilang_missing_model_errors_with_install_hint() {
        let tmp = tempfile::tempdir().unwrap();
        let voices = tmp.path().join("models/kokoro-82m/voices");
        std::fs::create_dir_all(&voices).unwrap();
        std::fs::write(voices.join("em_alex.bin"), vec![0u8; VOICE_FILE_BYTES]).unwrap();
        let err = resolve_voice(tmp.path(), "es-em_alex").unwrap_err();
        assert!(err.to_string().contains("install --tts"), "msg: {err}");
        assert_eq!(crate::errors::code_of(&err), ErrorCode::ModelMissing);
    }
}
