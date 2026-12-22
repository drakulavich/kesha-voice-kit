//! Kokoro voice embedding files.
//!
//! Layout: 510 rows × 256 cols, f32 little-endian, contiguous. Row index selected by
//! active token count: `min(token_count - 1, 509)`.

use std::path::Path;

use crate::coded_bail;
use crate::errors::{CodedContext, ErrorCode};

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
        .as_chunks::<4>()
        .0
        .iter()
        .map(|c| f32::from_le_bytes(*c))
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

/// Base language of a BCP 47 tag: lowercased, cut at the first `-` or `_`.
fn base_lang(code: &str) -> String {
    code.to_lowercase()
        .split(['-', '_'])
        .next()
        .unwrap_or_default()
        .to_string()
}

/// Every language [`voice_for_lang`] maps on some platform.
const VOICED_LANGS: &[&str] = &["en", "es", "fr", "hi", "it", "ja", "pt", "ru", "zh"];

/// One cell of the `tts-synthesis` routing table. `os`/`arch` are `std::env::consts` values;
/// `hi`, `ja` and `zh` have a voice only on the darwin-arm64 FluidAudio pack.
fn voice_for_lang(code: &str, os: &str, arch: &str) -> Option<&'static str> {
    let darwin = os == "macos";
    let ane = darwin && arch == "aarch64";
    match base_lang(code).as_str() {
        "en" => Some(DEFAULT_VOICE_ID),
        "ru" => Some("ru-giga-m01"),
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

/// The voice `say --voice auto` speaks with, `None` for the Default voice. `lang` is the
/// detected language (`""` for none) at `confidence`.
pub fn route_voice(lang: &str, confidence: f64, os: &str, arch: &str) -> Option<&'static str> {
    if confidence < 0.5 {
        return None;
    }
    voice_for_lang(lang, os, arch)
}

/// The voice of a language stated by `--lang`, or a refusal that says where one is.
pub fn stated_voice(lang: &str, os: &str, arch: &str) -> anyhow::Result<&'static str> {
    if let Some(voice) = voice_for_lang(lang, os, arch) {
        return Ok(voice);
    }
    let code = base_lang(lang);
    let voiced: Vec<_> = VOICED_LANGS
        .iter()
        .copied()
        .filter(|lang| voice_for_lang(lang, os, arch).is_some())
        .collect();
    let hint = if VOICED_LANGS.contains(&code.as_str()) {
        format!("The \"{code}\" voice needs an Apple Silicon Mac.")
    } else {
        "To read the text with another language's voice, pass --voice with an id from `kesha say --list-voices`.".to_string()
    };
    Err(anyhow::anyhow!(
        "no voice here speaks \"{code}\"; the languages with one are {}",
        voiced.join(", ")
    ))
    .coded_with_hint(ErrorCode::VoiceUnknown, hint)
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
    GigaEdge {
        model_dir: std::path::PathBuf,
        voice: super::gigaedge::Voice,
    },
}

impl ResolvedVoice {
    pub fn espeak_lang(&self) -> &'static str {
        match self {
            Self::Kokoro { espeak_lang, .. } => espeak_lang,
            #[cfg(all(system_kokoro, target_arch = "aarch64"))]
            Self::FluidKokoro { espeak_lang, .. } => espeak_lang,
            Self::GigaEdge { .. } => "",
        }
    }
}

/// The prefixes this build's [`resolve_voice`] actually routes, so the unknown-language hint cannot drift from it (T2-2).
fn supported_prefixes() -> &'static str {
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    let prefixes = "'en-*', 'es-*', 'fr-*', 'hi-*', 'it-*', 'ja-*', 'pt-*', 'zh-*', 'ru-*'";
    #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
    let prefixes = "'en-*', 'es-*', 'fr-*', 'it-*', 'pt-*', 'ru-*'";
    prefixes
}

/// Parse a voice id like `en-am_michael` or `ru-giga-m01` into engine + paths.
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
        "ru" => resolve_gigaedge(cache_dir, voice_id, name),
        "macos" => coded_bail!(
            ErrorCode::VoiceUnknown,
            "macOS system voices were removed in 2.13.0 (got '{voice_id}'). \
             run: kesha say --list-voices"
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

fn resolve_gigaedge(cache_dir: &Path, voice_id: &str, name: &str) -> anyhow::Result<ResolvedVoice> {
    use super::gigaedge::Voice;
    use crate::models::{is_cached_in, model_dir_at, ModelKind};
    let voice = match name.strip_prefix("giga-").unwrap_or(name) {
        "" | "m01" => Voice::Male,
        "f01" => Voice::Female,
        _ => coded_bail!(
            ErrorCode::VoiceUnknown,
            "unknown Russian voice '{voice_id}'. valid: ru-giga-f01, ru-giga-m01"
        ),
    };
    let model_dir = model_dir_at(ModelKind::GigaEdgeRu, cache_dir);
    if !is_cached_in(ModelKind::GigaEdgeRu, &model_dir) {
        coded_bail!(
            ErrorCode::ModelMissing,
            "voice '{voice_id}' not installed. run: kesha install --tts ru"
        );
    }
    Ok(ResolvedVoice::GigaEdge { model_dir, voice })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::errors::{code_of, hint_of};
    use crate::tts::gigaedge::Voice;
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

    fn unwrap_gigaedge(r: ResolvedVoice) -> (PathBuf, Voice) {
        match r {
            ResolvedVoice::GigaEdge { model_dir, voice } => (model_dir, voice),
            _ => panic!("expected ResolvedVoice::GigaEdge"),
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

    #[test]
    fn a_macos_voice_id_says_the_system_voices_were_removed() {
        let tmp = tempfile::tempdir().unwrap();
        for id in ["macos-ru-RU", "macos-"] {
            let err = resolve_voice(tmp.path(), id).unwrap_err();
            assert_eq!(crate::errors::code_of(&err), ErrorCode::VoiceUnknown);
            assert_eq!(
                err.to_string(),
                format!(
                    "macOS system voices were removed in 2.13.0 (got '{id}'). \
                     run: kesha say --list-voices"
                )
            );
        }
    }

    fn populate_gigaedge(cache: &Path) {
        for file in crate::tts::gigaedge::FILES {
            let path = cache.join("models/gigaedge-ru").join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"dummy").unwrap();
        }
    }

    #[test]
    fn a_russian_voice_resolves_with_or_without_the_giga_infix() {
        let tmp = tempfile::tempdir().unwrap();
        populate_gigaedge(tmp.path());
        for (id, speaker_row) in [
            ("ru-giga-m01", 2),
            ("ru-giga-f01", 0),
            ("ru-m01", 2),
            ("ru-f01", 0),
            ("ru-giga-", 2),
            ("ru-", 2),
        ] {
            let resolved = resolve_voice(tmp.path(), id).unwrap();
            assert_eq!(resolved.espeak_lang(), "", "{id}");
            let (model_dir, voice) = unwrap_gigaedge(resolved);
            assert!(model_dir.ends_with("models/gigaedge-ru"), "{model_dir:?}");
            assert_eq!(voice as i64, speaker_row, "{id}");
        }
    }

    #[test]
    fn a_russian_model_without_one_of_its_files_is_not_installed() {
        for file in crate::tts::gigaedge::FILES {
            let tmp = tempfile::tempdir().unwrap();
            populate_gigaedge(tmp.path());
            std::fs::remove_file(tmp.path().join("models/gigaedge-ru").join(file)).unwrap();
            let err = resolve_voice(tmp.path(), "ru-giga-f01").unwrap_err();
            assert_eq!(
                crate::errors::code_of(&err),
                ErrorCode::ModelMissing,
                "{file}"
            );
        }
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
            "ru-giga-m01",
            "macos-en-US",
        ] {
            let lang = id.split_once('-').unwrap().0;
            let code = resolve_voice(tmp.path(), id)
                .err()
                .map(|e| crate::errors::code_of(&e));
            let routed = code != Some(ErrorCode::VoiceUnknown);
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

    const DARWIN_ARM64: (&str, &str) = ("macos", "aarch64");
    const DARWIN_X64: (&str, &str) = ("macos", "x86_64");
    const LINUX: (&str, &str) = ("linux", "x86_64");
    const WINDOWS: (&str, &str) = ("windows", "x86_64");

    fn route_stated(lang: &str, (os, arch): (&str, &str)) -> Option<&'static str> {
        route_voice(lang, 1.0, os, arch)
    }

    /// The `tts-synthesis` routing table, one row per language:
    /// darwin-arm64, darwin-x64, Linux, Windows.
    #[test]
    fn route_voice_maps_every_row_of_the_routing_table() {
        let rows: &[(&str, [Option<&str>; 4])] = &[
            ("en", [Some("en-am_michael"); 4]),
            ("ru", [Some("ru-giga-m01"); 4]),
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
                assert_eq!(route_stated(lang, column), *want, "{lang} on {column:?}");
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
            assert_eq!(route_stated(tag, DARWIN_ARM64), Some(want), "{tag}");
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
    fn stated_voice_refuses_a_language_without_one_and_says_where_to_find_it() {
        let refusal = |lang, (os, arch)| {
            let err = stated_voice(lang, os, arch).unwrap_err();
            assert_eq!(code_of(&err), ErrorCode::VoiceUnknown, "{lang}: {err:#}");
            let hint = hint_of(&err).expect("a hint").to_string();
            (format!("{err:#}"), hint)
        };
        for lang in ["de", "uk"] {
            let (message, hint) = refusal(lang, DARWIN_ARM64);
            assert!(
                message.contains(&format!("\"{lang}\""))
                    && message.contains("en, es, fr, hi, it, ja, pt, ru, zh"),
                "{message}"
            );
            assert!(hint.contains("kesha say --list-voices"), "{hint}");
        }
        for lang in ["hi", "ja-JP", "zh"] {
            let (message, hint) = refusal(lang, LINUX);
            assert!(message.contains("en, es, fr, it, pt, ru"), "{message}");
            assert!(hint.contains("Apple Silicon Mac"), "{hint}");
        }
        let (os, arch) = DARWIN_ARM64;
        assert_eq!(stated_voice("ja", os, arch).unwrap(), "ja-jm_kumo");
    }

    #[test]
    fn route_voice_ignores_a_detection_below_half_confidence() {
        let (os, arch) = DARWIN_ARM64;
        assert_eq!(route_voice("es", 0.3, os, arch), None);
        assert_eq!(route_voice("es", 0.5, os, arch), Some("es-em_alex"));
    }

    #[test]
    fn route_voice_gives_a_stated_cyrillic_language_without_a_voice_no_voice() {
        assert_eq!(route_stated("uk", LINUX), None);
    }

    /// The default for every language a build advertises is male, bar the documented exceptions (#791).
    #[test]
    fn route_voice_routes_every_language_to_a_male_voice_bar_the_documented_exceptions() {
        let female_by_design = "fr-ff_siwis";
        let male = |id: &str| {
            id.split_once('-').is_some_and(|(_, name)| {
                name.starts_with("giga-m") || name.as_bytes().get(1) == Some(&b'm')
            })
        };
        let mut offenders = Vec::new();
        for column in [DARWIN_ARM64, DARWIN_X64, LINUX, WINDOWS] {
            for lang in ["en", "ru", "es", "fr", "hi", "it", "ja", "pt", "zh"] {
                if let Some(voice) = route_stated(lang, column) {
                    if !male(voice) && voice != female_by_design {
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
                advertised.contains(&prefix),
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
