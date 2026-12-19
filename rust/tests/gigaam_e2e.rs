//! GigaAM end to end on the real model, which only the weekly canary stages (`ci/download-gigaam.sh`).

#![cfg(portable)]

mod common;

use std::path::Path;
use std::process::Command;

/// Stdout and the stderr events of `transcribe --asr auto --lang ru <args>`; `None` without the model.
fn transcribe_russian(args: &[&str]) -> Option<(String, Vec<serde_json::Value>)> {
    if !kesha_engine::models::gigaam_installed() {
        assert!(
            std::env::var_os("KESHA_REQUIRE_GIGAAM_TESTS").is_none(),
            "GigaAM or the VAD model is not staged while KESHA_REQUIRE_GIGAAM_TESTS is set"
        );
        eprintln!("GigaAM is not installed — skipping");
        return None;
    }
    let out = Command::new(common::engine_bin())
        .args(["transcribe", "--asr", "auto", "--lang", "ru"])
        .args(args)
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures"))
        .output()
        .expect("spawn kesha-engine");
    let stderr = String::from_utf8(out.stderr).unwrap();
    assert_eq!(out.status.code(), Some(0), "{stderr}");
    let events = stderr
        .lines()
        .map(|line| serde_json::from_str(line).unwrap());
    let stdout = String::from_utf8(out.stdout).unwrap();
    Some((stdout.trim().to_owned(), events.collect()))
}

/// Not every clip can serve: near ties in the int8 model change a word of 04, 06 and 09 between CPUs.
#[test]
fn a_russian_clip_comes_out_of_gigaam_as_it_was_read() {
    let Some((text, events)) = transcribe_russian(&["benchmark/01-poverkhnost-luny.ogg"]) else {
        return;
    };
    assert!(
        events
            .iter()
            .any(|e| e["kind"] == "asr" && e["model"] == "gigaam"),
        "{events:?}"
    );
    assert_eq!(
        text,
        "Поверхность Луны состоит из камней и пыли. Внешний слой Луны называется корой."
    );
}

#[test]
fn vad_without_speech_warns_and_leaves_the_transcript_empty() {
    let Some((text, events)) = transcribe_russian(&["--vad", "silence.wav"]) else {
        return;
    };
    assert_eq!(text, "");
    assert!(
        events.iter().any(|e| e["code"] == "W_VAD_NO_SPEECH"),
        "{events:?}"
    );
}
