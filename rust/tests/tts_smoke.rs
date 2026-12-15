#![cfg(feature = "tts")]

mod common;

use std::process::Command;

#[test]
fn describe_advertises_tts() {
    let out = Command::new(common::engine_bin())
        .arg("describe")
        .output()
        .expect("run");
    assert!(out.status.success());
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(stdout.contains("\"tts\""), "describe missing tts: {stdout}");
}

#[test]
fn install_has_tts_flag() {
    let out = Command::new(common::engine_bin())
        .args(["install", "--help"])
        .output()
        .expect("run");
    assert!(out.status.success());
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(
        stdout.contains("--tts"),
        "install --help missing --tts: {stdout}"
    );
}

#[test]
fn say_subcommand_exists() {
    let out = Command::new(common::engine_bin())
        .args(["say", "--help"])
        .output()
        .expect("run");
    assert!(
        out.status.success(),
        "say --help should exit 0, got {:?}\nstderr: {}",
        out.status,
        String::from_utf8_lossy(&out.stderr)
    );
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(stdout.contains("--voice"), "help missing --voice: {stdout}");
}

#[test]
fn say_with_explicit_paths_produces_wav() {
    let Some((model, voice)) = common::kokoro_paths_or_skip() else {
        eprintln!("skipping: set KOKORO_MODEL + KOKORO_VOICE");
        return;
    };
    let out = Command::new(common::engine_bin())
        .args([
            "say",
            "Hello, world",
            "--model",
            &model,
            "--voice-file",
            &voice,
            "--lang",
            "en-us",
        ])
        .output()
        .expect("run");
    assert!(
        out.status.success(),
        "exit {:?}\nstderr: {}",
        out.status,
        String::from_utf8_lossy(&out.stderr)
    );
    common::assert_kokoro_speech(&out.stdout, "say_cli");
}

#[test]
fn say_reads_stdin_when_no_positional() {
    let Some((model, voice)) = common::kokoro_paths_or_skip() else {
        eprintln!("skipping: set KOKORO_MODEL + KOKORO_VOICE");
        return;
    };
    use std::io::Write;
    use std::process::Stdio;

    let mut child = Command::new(common::engine_bin())
        .args([
            "say",
            "--model",
            &model,
            "--voice-file",
            &voice,
            "--lang",
            "en-us",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn");
    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(b"Hello")
        .expect("write stdin");
    let out = child.wait_with_output().expect("wait");
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    common::assert_kokoro_speech(&out.stdout, "say_stdin");
}

// ONNX-path behavior: on darwin-arm64 `system_kokoro` the default en voice
// resolves through FluidAudio (separate model cache) and synthesizes, so a
// fresh KESHA_CACHE_DIR neither exits 1 nor prints an install hint.
#[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
#[test]
fn missing_voice_in_cache_exits_1_with_install_hint() {
    let tmp = tempfile::tempdir().unwrap();
    let out = Command::new(common::engine_bin())
        .env("KESHA_CACHE_DIR", tmp.path())
        .args(["say", "Hi"])
        .output()
        .expect("run");
    assert_eq!(
        out.status.code(),
        Some(1),
        "expected exit 1 for missing voice\nstderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(
        stderr.contains("install --tts"),
        "stderr missing install hint: {stderr}"
    );
}

#[test]
fn resolves_from_cache_when_installed() {
    let Some((model, voice)) = common::kokoro_paths_or_skip() else {
        eprintln!("skipping: set KOKORO_MODEL + KOKORO_VOICE");
        return;
    };
    // misaki-rs is embedded — no G2P model cache required post-#211.
    let tmp = tempfile::tempdir().unwrap();
    let voices_dir = tmp.path().join("models/kokoro-82m/voices");
    std::fs::create_dir_all(&voices_dir).unwrap();
    // Copy instead of symlink so the test works cross-platform (Windows symlink
    // creation requires elevated privileges and the os::unix API is not available).
    std::fs::copy(&model, tmp.path().join("models/kokoro-82m/model.onnx")).unwrap();
    // Stage as am_michael.bin since DEFAULT_VOICE_ID = "en-am_michael" (CLAUDE.md
    // "DEFAULT TTS VOICES MUST BE MALE"); the bytes come from KOKORO_VOICE which
    // run-cargo-test.sh now points at am_michael.bin.
    std::fs::copy(&voice, voices_dir.join("am_michael.bin")).unwrap();

    let out = Command::new(common::engine_bin())
        .env("KESHA_CACHE_DIR", tmp.path())
        .env("DYLD_FALLBACK_LIBRARY_PATH", "/opt/homebrew/lib")
        .args(["say", "Hello"])
        .output()
        .expect("run");
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    common::assert_kokoro_speech(&out.stdout, "say_from_cache");
}

#[test]
fn an_auto_voice_names_the_voice_that_spoke_after_synthesis() {
    let Some((model, voice)) = common::kokoro_paths_or_skip() else {
        eprintln!("skipping: set KOKORO_MODEL + KOKORO_VOICE");
        return;
    };
    let tmp = tempfile::tempdir().unwrap();
    let voices_dir = tmp.path().join("models/kokoro-82m/voices");
    std::fs::create_dir_all(&voices_dir).unwrap();
    std::fs::copy(&model, tmp.path().join("models/kokoro-82m/model.onnx")).unwrap();
    std::fs::copy(&voice, voices_dir.join("am_michael.bin")).unwrap();

    let out = Command::new(common::engine_bin())
        .env("KESHA_CACHE_DIR", tmp.path())
        .env("DYLD_FALLBACK_LIBRARY_PATH", "/opt/homebrew/lib")
        .args(["say", "--voice", "auto", "--lang", "en", "Hello"])
        .output()
        .expect("run");
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(out.status.success(), "stderr: {stderr}");
    common::assert_kokoro_speech(&out.stdout, "say_auto_voice");
    assert_eq!(
        stderr.lines().last(),
        Some(r#"{"kind":"voice","voice":"en-am_michael"}"#),
        "stderr: {stderr}"
    );
}

// darwin-arm64 `system_kokoro` builds read the FluidAudio directories, not `KESHA_CACHE_DIR`,
// so this fresh-cache invariant is ONNX/Vosk-only.
#[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
#[test]
fn list_voices_empty_on_fresh_cache() {
    let tmp = tempfile::tempdir().unwrap();
    let out = Command::new(common::engine_bin())
        .env("KESHA_CACHE_DIR", tmp.path())
        .args(["say", "--list-voices"])
        .output()
        .expect("run");
    assert!(out.status.success());
    assert!(
        out.stdout.is_empty(),
        "stdout is the list, so guidance there reads as a voice id (#1168): {}",
        String::from_utf8_lossy(&out.stdout)
    );
    let stderr = String::from_utf8_lossy(&out.stderr);
    let hinted = stderr
        .lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
        .any(|e| {
            e["kind"] == "progress"
                && e["message"]
                    .as_str()
                    .is_some_and(|m| m.contains("install --tts"))
        });
    assert!(
        hinted,
        "expected a progress event with the install hint, got: {stderr}"
    );
}

// The darwin-arm64 system_kokoro build reads the FluidAudio directories and never reads this cache.
#[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
#[test]
fn list_voices_shows_installed() {
    let tmp = tempfile::tempdir().unwrap();
    let voices_dir = tmp.path().join("models/kokoro-82m/voices");
    std::fs::create_dir_all(&voices_dir).unwrap();
    for pack in [
        "af_heart.bin",
        "em_alex.bin",
        "im_nicola.bin",
        "zf_xiaobei.bin",
    ] {
        std::fs::write(voices_dir.join(pack), b"").unwrap();
    }
    std::fs::write(tmp.path().join("models/kokoro-82m/model.onnx"), b"").unwrap();
    let g2p_dir = tmp.path().join("models/g2p/byt5-tiny");
    std::fs::create_dir_all(&g2p_dir).unwrap();
    for graph in [
        "encoder_model.onnx",
        "decoder_model.onnx",
        "decoder_with_past_model.onnx",
    ] {
        std::fs::write(g2p_dir.join(graph), b"").unwrap();
    }
    let out = Command::new(common::engine_bin())
        .env("KESHA_CACHE_DIR", tmp.path())
        .args(["say", "--list-voices"])
        .output()
        .expect("run");
    assert!(out.status.success());
    let stdout = String::from_utf8_lossy(&out.stdout);
    for id in ["en-af_heart", "es-em_alex", "it-im_nicola"] {
        assert!(stdout.contains(id), "expected {id}, got: {stdout}");
    }
    // A pack listed under the wrong language is not a voice id the resolver accepts by contract (#1168).
    assert!(
        !stdout.contains("en-em_alex"),
        "multilingual pack listed as English: {stdout}"
    );
    // A pack this build cannot synthesize is not advertised under any prefix.
    assert!(
        !stdout.contains("zf_xiaobei"),
        "unsynthesizable pack listed: {stdout}"
    );
}

#[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
#[test]
fn list_voices_omits_kokoro_packs_without_the_model() {
    let tmp = tempfile::tempdir().unwrap();
    let voices_dir = tmp.path().join("models/kokoro-82m/voices");
    std::fs::create_dir_all(&voices_dir).unwrap();
    std::fs::write(voices_dir.join("am_michael.bin"), b"").unwrap();
    let out = say_with_models(&["--list-voices"], tmp.path());
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(
        !stdout.contains("en-am_michael"),
        "say --voice en-am_michael fails without model.onnx, got: {stdout}"
    );
}

#[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
#[test]
fn list_voices_omits_romance_packs_without_their_g2p() {
    let tmp = tempfile::tempdir().unwrap();
    let voices_dir = tmp.path().join("models/kokoro-82m/voices");
    std::fs::create_dir_all(&voices_dir).unwrap();
    std::fs::write(tmp.path().join("models/kokoro-82m/model.onnx"), b"").unwrap();
    for pack in [
        "am_michael.bin",
        "em_alex.bin",
        "ff_siwis.bin",
        "im_nicola.bin",
        "pm_alex.bin",
    ] {
        std::fs::write(voices_dir.join(pack), b"").unwrap();
    }
    let out = say_with_models(&["--list-voices"], tmp.path());
    let stdout = String::from_utf8_lossy(&out.stdout);
    let kokoro: Vec<&str> = stdout
        .lines()
        .filter(|id| !id.starts_with("macos-"))
        .collect();
    assert_eq!(
        kokoro,
        ["en-am_michael"],
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn say_with_models(args: &[&str], cache: &std::path::Path) -> std::process::Output {
    Command::new(common::engine_bin())
        .arg("say")
        .args(args)
        .env("KESHA_CACHE_DIR", cache)
        .output()
        .expect("run")
}

fn zero_voice_file() -> tempfile::NamedTempFile {
    let voice = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(voice.path(), vec![0u8; 510 * 256 * 4]).unwrap();
    voice
}

/// #1262: a model that is not there is the user's to install, not an engine bug (was E_INTERNAL, exit 4).
#[test]
fn a_missing_model_path_is_model_missing_with_an_install_hint() {
    let cache = tempfile::tempdir().unwrap();
    let voice = zero_voice_file();
    let out = say_with_models(
        &[
            "Hi",
            "--model",
            "/nonexistent-model",
            "--voice-file",
            voice.path().to_str().unwrap(),
        ],
        cache.path(),
    );
    assert_eq!(out.status.code(), Some(1), "{out:?}");
    let v = common::sole_error_event(&out);
    assert_eq!(v["code"], "E_MODEL_MISSING", "{v}");
    let message = v["message"].as_str().unwrap();
    assert!(message.contains("/nonexistent-model"), "{v}");
    assert!(message.contains("kesha install --tts"), "{v}");
}

/// #1262: es/fr/it/pt need the CharsiuG2P pack, which only `kesha install --tts <lang>` fetches.
#[test]
fn a_missing_g2p_model_is_model_missing_with_an_install_hint() {
    let cache = tempfile::tempdir().unwrap();
    let voice = zero_voice_file();
    let model = tempfile::NamedTempFile::new().unwrap();
    let out = say_with_models(
        &[
            "hola",
            "--lang",
            "es",
            "--model",
            model.path().to_str().unwrap(),
            "--voice-file",
            voice.path().to_str().unwrap(),
        ],
        cache.path(),
    );
    assert_eq!(out.status.code(), Some(1), "{out:?}");
    let v = common::sole_error_event(&out);
    assert_eq!(v["code"], "E_MODEL_MISSING", "{v}");
    assert!(
        v["message"]
            .as_str()
            .unwrap()
            .contains("kesha install --tts es"),
        "{v}"
    );
}

#[test]
fn say_writes_to_file_with_out_flag() {
    let Some((model, voice)) = common::kokoro_paths_or_skip() else {
        eprintln!("skipping: set KOKORO_MODEL + KOKORO_VOICE");
        return;
    };
    let tmp = tempfile::NamedTempFile::new().unwrap();
    let out = Command::new(common::engine_bin())
        .args([
            "say",
            "Hi",
            "--model",
            &model,
            "--voice-file",
            &voice,
            "--out",
            tmp.path().to_str().unwrap(),
        ])
        .output()
        .expect("run");
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    // stdout should be empty when --out is set
    assert!(out.stdout.is_empty(), "stdout should be empty with --out");
    let written = std::fs::read(tmp.path()).unwrap();
    common::assert_kokoro_speech(&written, "say_out_file");
}
