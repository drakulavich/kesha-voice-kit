use serde::Serialize;

// Mirror runtime gate: system_diarize on Linux has no code path; advertising without it would lie.
#[cfg(system_diarize)]
use crate::transcribe::TRANSCRIBE_DIARIZE_FEATURE;
#[cfg(any(feature = "coreml", feature = "onnx"))]
use crate::transcribe::TRANSCRIBE_WORDS_FEATURE;
use crate::transcribe::{TRANSCRIBE_ITN_FEATURE, TRANSCRIBE_SEGMENTS_FEATURE};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsLanguage {
    pub code: &'static str,
    /// Downloadable engines for this language, default first.
    pub engines: Vec<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsCapabilities {
    pub languages: Vec<TtsLanguage>,
}

#[derive(Serialize)]
pub struct AsrModel {
    pub name: &'static str,
    pub languages: Vec<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<&'static str>,
}

#[derive(Serialize)]
pub struct AsrCapabilities {
    pub models: Vec<AsrModel>,
}

/// The compile-time feature table `describe` serves.
pub struct Capabilities {
    pub backend: &'static str,
    pub features: Vec<&'static str>,
    pub tts: Option<TtsCapabilities>,
    pub asr: AsrCapabilities,
}

pub fn get_capabilities() -> Capabilities {
    #[allow(unused_mut)]
    let mut features = vec![
        "transcribe",
        TRANSCRIBE_SEGMENTS_FEATURE,
        TRANSCRIBE_ITN_FEATURE,
        crate::transcribe::TRANSCRIBE_LANG_ID_FEATURE,
        crate::transcribe::TRANSCRIBE_STDIN_LOOP_FEATURE,
        "detect-lang",
        "vad",
        crate::cli::models::MODELS_FEATURE,
    ];

    #[cfg(target_os = "macos")]
    features.push("detect-text-lang");

    // Mirrors the runtime gate in cli::record::run_live exactly — advertising
    // this where the streaming session does not compile would lie.
    #[cfg(darwin_native)]
    features.extend([
        crate::record::RECORD_LIVE_FEATURE,
        crate::record::RECORD_LIVE_AUTO_STOP_FEATURE,
    ]);

    #[cfg(feature = "tts")]
    features.push("tts");
    #[cfg(feature = "tts")]
    features.push("tts.en_acronym_expansion");
    #[cfg(feature = "tts")]
    features.push("tts.ru_emphasis_marker");
    // Applies to GigaEdge + Kokoro (incl. FluidAudio, fixed in #481); AVSpeech rejects SSML upstream so callers get a clear error (#236).
    #[cfg(feature = "tts")]
    features.push("tts.prosody_rate");
    #[cfg(feature = "tts")]
    features.push("tts.voice_routing");

    #[cfg(system_diarize)]
    features.push(TRANSCRIBE_DIARIZE_FEATURE);

    #[cfg(feature = "coreml")]
    features.push(crate::transcribe::TRANSCRIBE_COHERE_FEATURE);

    #[cfg(any(portable, darwin_native))]
    features.push(crate::transcribe::TRANSCRIBE_GIGAAM_FEATURE);

    // Mirrors `create_backend`: both decoders keep the emission frame of every
    // token, so any build with an ASR backend can time its words (#720).
    #[cfg(any(feature = "coreml", feature = "onnx"))]
    features.push(TRANSCRIBE_WORDS_FEATURE);

    #[cfg(feature = "tts")]
    let tts = Some(TtsCapabilities {
        languages: crate::models::tts_languages()
            .into_iter()
            .map(|code| TtsLanguage {
                code,
                engines: vec![crate::models::tts_engine_for(code)],
            })
            .collect(),
    });
    #[cfg(not(feature = "tts"))]
    let tts = None;

    Capabilities {
        backend: backend_name(),
        features,
        tts,
        asr: asr_capabilities(),
    }
}

fn asr_capabilities() -> AsrCapabilities {
    #[allow(unused_mut)]
    let mut models = vec![AsrModel {
        name: "parakeet",
        languages: crate::models::asr_languages().to_vec(),
        state: None,
    }];
    #[cfg(feature = "coreml")]
    models.push(AsrModel {
        name: "cohere",
        languages: crate::cli::transcribe::cohere_languages(),
        state: Some(crate::models::cohere_state().as_str()),
    });
    #[cfg(any(portable, darwin_native))]
    models.push(AsrModel {
        name: "gigaam",
        languages: crate::cli::transcribe::GIGAAM.to_vec(),
        state: Some(if crate::models::gigaam_installed() {
            "installed"
        } else {
            "missing"
        }),
    });
    AsrCapabilities { models }
}

fn backend_name() -> &'static str {
    #[cfg(feature = "coreml")]
    {
        "coreml"
    }
    #[cfg(not(feature = "coreml"))]
    {
        "onnx"
    }
}

#[cfg(test)]
mod caps_tests {
    use super::*;

    /// Ungated: every build shape must expose the core features exactly once —
    /// the vector is a wire contract for the TS CLI and the Raycast extension.
    #[test]
    fn feature_list_core_invariants() {
        let caps = get_capabilities();
        // `transcribe.itn` is here rather than in a coreml-only row on purpose:
        // the ITN pass is pure Rust, so every build shape must advertise it.
        for must in [
            "transcribe",
            "detect-lang",
            "vad",
            TRANSCRIBE_ITN_FEATURE,
            crate::transcribe::TRANSCRIBE_LANG_ID_FEATURE,
        ] {
            assert!(
                caps.features.contains(&must),
                "{must} missing: {:?}",
                caps.features
            );
        }
        let mut seen = std::collections::HashSet::new();
        for f in &caps.features {
            assert!(seen.insert(f), "duplicate feature entry {f:?}");
        }
    }

    /// The name must be the backend actually compiled in, not merely non-empty:
    /// the CLI routes on this string and the two backends never coexist.
    #[test]
    fn backend_names_the_compiled_asr_path() {
        let expected = if cfg!(feature = "coreml") {
            "coreml"
        } else {
            "onnx"
        };
        assert_eq!(get_capabilities().backend, expected);
    }

    /// The flag must track the compiled backend rather than the platform: a
    /// build with no ASR backend at all emitting it would promise a `words` key
    /// that never appears (#720).
    #[test]
    fn transcribe_words_is_advertised_only_where_the_backend_produces_it() {
        let advertised = get_capabilities()
            .features
            .contains(&crate::transcribe::TRANSCRIBE_WORDS_FEATURE);
        let servable = cfg!(any(feature = "coreml", feature = "onnx"));
        assert_eq!(
            advertised, servable,
            "transcribe.words advertisement diverged from the compiled ASR backend"
        );
    }

    /// The flag must track the compiled streaming path, not the OS alone —
    /// a macOS ONNX build cannot serve `--live` either.
    #[test]
    fn record_live_is_advertised_only_where_it_compiles() {
        let advertised = get_capabilities()
            .features
            .contains(&crate::record::RECORD_LIVE_FEATURE);
        let servable = cfg!(darwin_native);
        assert_eq!(
            advertised, servable,
            "record.live advertisement diverged from the compiled streaming path"
        );
    }

    #[test]
    fn record_live_auto_stop_tracks_the_live_path() {
        let advertised = get_capabilities()
            .features
            .contains(&crate::record::RECORD_LIVE_AUTO_STOP_FEATURE);
        let servable = cfg!(darwin_native);
        assert_eq!(
            advertised, servable,
            "record.live.auto-stop advertisement diverged from the compiled streaming path"
        );
    }
}

#[cfg(all(test, feature = "tts"))]
mod tts_caps_tests {
    use super::*;

    #[test]
    fn capabilities_expose_tts_languages() {
        let caps = get_capabilities();
        let tts = caps.tts.expect("tts field present on a tts build");
        let codes: Vec<&str> = tts.languages.iter().map(|l| l.code).collect();
        assert!(codes.contains(&"en"));
        assert!(codes.contains(&"ru"));
        for lang in &tts.languages {
            assert!(!lang.engines.is_empty(), "{} has no engines", lang.code);
        }
        let ru = tts.languages.iter().find(|l| l.code == "ru").unwrap();
        assert_eq!(ru.engines, vec!["gigaedge"]);
        let en = tts.languages.iter().find(|l| l.code == "en").unwrap();
        assert_eq!(en.engines, vec!["kokoro"]);
    }

    #[test]
    fn a_tts_build_advertises_voice_routing() {
        assert!(get_capabilities().features.contains(&"tts.voice_routing"));
    }
}
