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
use download::{parallel_download, refresh_present, remove_speaker_model};
use manifest::*;

use crate::protocol::events;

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
    install_required(&cache, &manifest, no_cache)?;
    fetch_download_counter(&cache, no_cache);
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    {
        let ane = fluidaudio_ane_kokoro_dir()?;
        refresh_present(&ane, ANE_EN_FILES, no_cache)?;
        refresh_present(&ane, ANE_KOKORO_VOICES, no_cache)?;
        refresh_present(&fluidaudio_kokoro_g2p_dir()?, KOKORO_G2P_FILES, no_cache)?;
        let zh = fluidaudio_ane_zh_kokoro_dir()?;
        refresh_present(
            &zh,
            &[ANE_ZH_FILES, ANE_ZH_G2P_ASSETS, ANE_ZH_HMM_ASSETS].concat(),
            no_cache,
        )?;
    }
    Ok(())
}

/// No model reads this file, so an install without it is complete (#1978).
fn fetch_download_counter(cache: &Path, no_cache: bool) {
    if let Err(e) = parallel_download(cache, &[&LANG_ID_CONFIG], no_cache) {
        events::warn(
            events::W_INSTALL,
            format!("could not download a file no model needs: {e:#}"),
        );
    }
}

/// Every opt-in model file this build keeps in the Kesha cache.
fn opt_in_files() -> Vec<ModelFile> {
    let mut files = VAD_FILES.to_vec();
    #[cfg(feature = "coreml")]
    files.extend_from_slice(COHERE_FILES);
    #[cfg(any(portable, darwin_native))]
    files.extend_from_slice(GIGAAM_FILES);
    #[cfg(feature = "tts")]
    files.extend_from_slice(GIGAEDGE_RU_FILES);
    #[cfg(all(feature = "tts", not(all(system_kokoro, target_arch = "aarch64"))))]
    files.extend(kokoro_manifest_for(&["en", "es", "fr", "it", "pt"]));
    files
}

fn install_required(cache: &Path, manifest: &[&ModelFile], no_cache: bool) -> Result<()> {
    parallel_download(cache, manifest, no_cache)?;
    refresh_present(cache, &opt_in_files(), no_cache)?;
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
    fn a_mirror_without_the_counted_file_is_a_warning_and_the_install_goes_on() {
        use crate::util::test_env::{lock, EnvGuard};
        let (base, requests) = mirror_without_files();
        let tmp = tempfile::tempdir().unwrap();
        let env = lock();
        let _mirror = EnvGuard::set(&env, "KESHA_MODEL_MIRROR", &base);

        crate::protocol::events::capture_warnings();
        fetch_download_counter(tmp.path(), false);
        let warnings = crate::protocol::events::take_warnings();

        assert_eq!(requests.try_iter().collect::<Vec<_>>(), ["config.json"]);
        assert_eq!(warnings.len(), 1, "{warnings:?}");
        let (code, message) = &warnings[0];
        assert_eq!(code, "W_INSTALL");
        assert!(
            message.contains("models/lang-id-ecapa/config.json"),
            "{message}"
        );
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

    /// A mirror that answers 404, and the file names it is asked for.
    fn mirror_without_files() -> (String, std::sync::mpsc::Receiver<String>) {
        use std::io::{Read, Write};
        let mirror = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", mirror.local_addr().unwrap());
        let (asked, requests) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for stream in mirror.incoming() {
                let mut stream = stream.unwrap();
                let mut head = [0u8; 1024];
                let n = stream.read(&mut head).unwrap();
                let head = String::from_utf8_lossy(&head[..n]).into_owned();
                let file = head.split(' ').nth(1).unwrap().rsplit('/').next().unwrap();
                asked.send(file.to_owned()).unwrap();
                stream
                    .write_all(
                        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    )
                    .unwrap();
            }
        });
        (base, requests)
    }

    #[test]
    fn an_install_asks_for_a_stale_opt_in_model_until_it_lands_and_for_no_other() {
        use crate::util::test_env::{lock, EnvGuard};
        let (base, requests) = mirror_without_files();
        let tmp = tempfile::tempdir().unwrap();
        let vad = tmp.path().join("models/silero-vad/silero_vad.onnx");
        std::fs::create_dir_all(vad.parent().unwrap()).unwrap();
        std::fs::write(&vad, b"the bytes an older engine pinned").unwrap();

        let env = lock();
        let _mirror = EnvGuard::set(&env, "KESHA_MODEL_MIRROR", &base);
        for _ in 0..2 {
            install_required(tmp.path(), &[], false).unwrap_err();
            assert_eq!(requests.try_iter().collect::<Vec<_>>(), ["silero_vad.onnx"]);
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
