mod download;
mod manifest;
mod paths;
mod progress;
mod staging;

#[cfg(feature = "coreml")]
pub use download::download_cohere;
#[cfg(any(portable, darwin_native))]
pub use download::download_gigaam;
#[cfg(feature = "tts")]
pub use download::download_tts;
pub use download::{apply_mirror, download_vad, init_mirror_logging, model_mirror};
pub use manifest::{asr_languages, ModelFile};
#[cfg(feature = "tts")]
pub use manifest::{tts_engine_for, tts_languages, validate_tts_langs};
#[cfg(test)]
pub(crate) use paths::cache_dir_from;
#[cfg(any(feature = "coreml", feature = "system_kokoro"))]
pub use paths::fluidaudio_bridge;
pub use paths::{
    cache_dir, cohere_state, component_states, fluidaudio_location, fluidaudio_models_root,
    gigaam_installed, is_cached, is_cached_in, join_rel, model_dir, model_dir_at,
    stale_legacy_notice, CohereState, FluidAudioLocation, ModelKind, ModelRoots,
    FLUIDAUDIO_ROOT_DIR, FLUID_ASR_REPO_DIR,
};
#[cfg(feature = "coreml")]
pub use paths::{
    cohere_model_dir, fluidaudio_asr_dir, fluidaudio_asr_location, fluidaudio_asr_ready,
};
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
pub use paths::{
    fluidaudio_ane_kokoro_dir, fluidaudio_ane_zh_kokoro_dir, fluidaudio_kokoro_cache_dir,
    fluidaudio_kokoro_g2p_dir, fluidaudio_kokoro_location,
};
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
pub use staging::{
    incomplete_ane_bundle_names, missing_kokoro_assets, missing_kokoro_assets_in,
    purge_incomplete_ane_bundles,
};

use std::path::Path;

use anyhow::Result;

#[cfg(unix)]
use download::cleanup_orphan_staging;
#[cfg(not(feature = "coreml"))]
use download::remove_fp32_weights;
use download::{parallel_download, remove_speaker_model};
use manifest::*;

pub fn install(no_cache: bool) -> Result<()> {
    let cache = cache_dir()?;

    // Every install repairs the ANE cache, not just `--tts`: a user who already had
    // TTS and only upgrades the engine still carries the incomplete bundle (#709).
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    purge_incomplete_ane_bundles()?;

    // Always hash-verify even on cache hits — catches silent corruption (#174).
    // 4-worker pool (#178) overlaps ASR + lang-id round-trips within HF's per-IP tolerance.
    #[cfg(not(feature = "coreml"))]
    let manifest: Vec<&ModelFile> = ASR_FILES.iter().chain(LANG_ID_FILES.iter()).collect();
    #[cfg(feature = "coreml")]
    let manifest: Vec<&ModelFile> = LANG_ID_FILES.iter().collect();
    install_required(&cache, &manifest, no_cache)
}

fn install_required(cache: &Path, manifest: &[&ModelFile], no_cache: bool) -> Result<()> {
    parallel_download(cache, manifest, no_cache)?;
    for event in remove_speaker_model(cache) {
        event.emit();
    }
    #[cfg(not(feature = "coreml"))]
    remove_fp32_weights(cache);

    #[cfg(unix)]
    cleanup_orphan_staging(cache);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPEAKER_MODEL_DIRS: [&str; 2] = [
        "models/diarize",
        "fluidaudio/fluidaudio-rs/SortformerCompiled",
    ];

    fn stage_speaker_model(cache: &Path) {
        for dir in SPEAKER_MODEL_DIRS {
            let dir = cache.join(dir).join("nested");
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("weights.bin"), b"weights").unwrap();
        }
    }

    #[test]
    fn an_install_removes_the_speaker_model_and_nothing_beside_it() {
        let tmp = tempfile::tempdir().unwrap();
        stage_speaker_model(tmp.path());
        let kept = [
            "models/silero-vad",
            "fluidaudio/parakeet-tdt-0.6b-v3",
            "fluidaudio/kokoro-82m-coreml",
        ];
        for dir in kept {
            std::fs::create_dir_all(tmp.path().join(dir)).unwrap();
        }

        install_required(tmp.path(), &[], false).unwrap();

        for dir in SPEAKER_MODEL_DIRS {
            assert!(!tmp.path().join(dir).exists(), "{dir} is still there");
        }
        for dir in kept {
            assert!(tmp.path().join(dir).exists(), "{dir} is gone");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_speaker_model_that_cannot_be_deleted_is_a_warning_and_the_install_goes_on() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        stage_speaker_model(tmp.path());
        let dir = tmp.path().join("models/diarize");
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();

        crate::protocol::events::capture_warnings();
        let installed = install_required(tmp.path(), &[], false);
        let warnings = crate::protocol::events::take_warnings();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();

        installed.unwrap();
        assert_eq!(warnings.len(), 1, "{warnings:?}");
        let (code, message) = &warnings[0];
        assert_eq!(code, "W_INSTALL");
        let expected = format!("could not remove the unused {}: ", dir.display());
        assert!(message.starts_with(&expected), "{message}");
        assert!(!tmp.path().join(SPEAKER_MODEL_DIRS[1]).exists());
    }

    #[test]
    fn a_failed_required_download_keeps_the_speaker_model() {
        let tmp = tempfile::tempdir().unwrap();
        stage_speaker_model(tmp.path());
        let blocked = tmp.path().join("models/lang-id-ecapa");
        std::fs::write(&blocked, b"a file where the download needs a directory").unwrap();

        install_required(tmp.path(), &[&LANG_ID_FILES[0]], false).unwrap_err();

        for dir in SPEAKER_MODEL_DIRS {
            assert!(tmp.path().join(dir).exists(), "{dir} is gone");
        }
    }
}
