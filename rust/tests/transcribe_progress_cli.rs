//! Exploratory S8-8: a plain transcribe emits protocol-4 `progress` events, so a library caller
//! wiring `TranscribeOptions.onProgressLine` to a spinner sees it move instead of reading as hung.
//! Runs the freshly built engine against the cached ASR weights; skips when they are not installed.
mod common;
use std::path::PathBuf;
use std::process::Command;

fn fixture() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("rust/ has a parent")
        .join("tests/fixtures/benchmark-en/01-check-email.ogg")
}

#[test]
fn a_plain_transcribe_narrates_its_progress_on_stderr() {
    if !common::asr_model_or_skip("a_plain_transcribe_narrates_its_progress_on_stderr") {
        return;
    }
    let path = fixture();

    let out = Command::new(common::engine_bin())
        .arg("transcribe")
        .arg(&path)
        .output()
        .expect("spawn engine");
    assert_eq!(
        out.status.code(),
        Some(0),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );

    let stderr = String::from_utf8_lossy(&out.stderr);
    let progressed = stderr.lines().any(|line| {
        serde_json::from_str::<serde_json::Value>(line)
            .ok()
            .is_some_and(|v| v["kind"] == "progress")
    });
    assert!(
        progressed,
        "a plain transcribe emitted no progress event; stderr was:\n{stderr}"
    );
}

#[test]
fn an_empty_plain_pass_retried_through_vad_loads_the_speech_model_once() {
    let test = "an_empty_plain_pass_retried_through_vad_loads_the_speech_model_once";
    if !common::asr_model_or_skip(test) {
        return;
    }
    if !kesha_engine::models::is_cached(kesha_engine::models::ModelKind::Vad) {
        eprintln!("Silero VAD not installed (`kesha install --vad`) — skipping {test}");
        return;
    }
    let silence = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("rust/ has a parent")
        .join("tests/fixtures/silence.wav");

    let out = Command::new(common::engine_bin())
        .arg("transcribe")
        .arg(&silence)
        .output()
        .expect("spawn engine");
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(0), "stderr: {stderr}");

    let loads = stderr
        .lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .filter(|v| v["kind"] == "progress" && v["message"] == "loading the speech model")
        .count();
    assert_eq!(loads, 1, "stderr was:\n{stderr}");
    assert_eq!(
        String::from_utf8_lossy(&out.stdout).trim(),
        "",
        "stderr was:\n{stderr}"
    );
}

#[test]
fn forced_vad_on_silence_falls_back_to_an_empty_transcript() {
    let test = "forced_vad_on_silence_falls_back_to_an_empty_transcript";
    if !common::asr_model_or_skip(test) {
        return;
    }
    if !kesha_engine::models::is_cached(kesha_engine::models::ModelKind::Vad) {
        eprintln!("Silero VAD not installed (`kesha install --vad`) — skipping {test}");
        return;
    }
    let silence = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("rust/ has a parent")
        .join("tests/fixtures/silence.wav");

    let out = Command::new(common::engine_bin())
        .args(["transcribe", "--vad"])
        .arg(&silence)
        .output()
        .expect("spawn engine");
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(0), "stderr: {stderr}");

    let warned = stderr
        .lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .any(|v| v["kind"] == "warn" && v["code"] == "W_VAD_NO_SPEECH");
    assert!(warned, "stderr was:\n{stderr}");
    assert_eq!(
        String::from_utf8_lossy(&out.stdout).trim(),
        "",
        "stderr was:\n{stderr}"
    );
}

/// A protocol-4 CLI sends no `--asr` and rejects event kinds it does not know.
#[test]
fn the_asr_event_is_written_only_when_asr_is_given() {
    if !common::asr_model_or_skip("the_asr_event_is_written_only_when_asr_is_given") {
        return;
    }
    let asr_events = |extra: &[&str]| {
        let out = Command::new(common::engine_bin())
            .arg("transcribe")
            .args(extra)
            .arg(fixture())
            .output()
            .expect("spawn engine");
        assert_eq!(
            out.status.code(),
            Some(0),
            "stderr: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stderr)
            .lines()
            .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
            .filter(|v| v["kind"] == "asr")
            .collect::<Vec<_>>()
    };

    assert!(asr_events(&[]).is_empty());
    let announced = asr_events(&["--asr", "parakeet"]);
    assert_eq!(announced.len(), 1, "{announced:?}");
    assert_eq!(announced[0]["model"], "parakeet");
}

/// `--lang-id` is the CLI's opt-in to the event: it comes without `--asr` and carries the audio language.
#[test]
fn lang_id_reports_the_audio_language_in_the_asr_event() {
    let test = "lang_id_reports_the_audio_language_in_the_asr_event";
    if !common::asr_model_or_skip(test) {
        return;
    }
    if !kesha_engine::models::is_cached(kesha_engine::models::ModelKind::LangId) {
        eprintln!("lang-id model not installed (`kesha install`) — skipping {test}");
        return;
    }
    let out = Command::new(common::engine_bin())
        .args(["transcribe", "--lang-id"])
        .arg(fixture())
        .output()
        .expect("spawn engine");
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(0), "stderr: {stderr}");
    let events: Vec<serde_json::Value> = stderr
        .lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .filter(|v| v["kind"] == "asr")
        .collect();
    assert_eq!(events.len(), 1, "{stderr}");
    assert_eq!(events[0]["language"]["code"], "en", "{stderr}");
}
