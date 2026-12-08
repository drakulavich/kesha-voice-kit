//! Cohere Transcribe 2.0 Nano end to end: `install --cohere`, then a Japanese clip
//! (`say -v Kyoko "今日は良い天気ですね。午後から会議があります。"`, 16 kHz mono)
//! through `transcribe --asr cohere`, with `--lang ja` and with the model detecting it.
//! Ignored because it downloads ~530 MB; `coreml-regression.sh` runs it on macOS CI.

#![cfg(feature = "coreml")]

mod common;

use std::process::{Command, Output};

fn engine(args: &[&str]) -> Output {
    Command::new(common::engine_bin())
        .args(args)
        .output()
        .expect("spawn kesha-engine")
}

#[test]
#[ignore = "downloads Cohere Transcribe 2.0 Nano (~530 MB)"]
fn cohere_transcribes_japanese_after_install_cohere() {
    let install = engine(&["install", "--cohere", "--no-warmup"]);
    assert!(
        install.status.success(),
        "install --cohere failed: {}",
        String::from_utf8_lossy(&install.stderr)
    );
    let clip = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/cohere-ja-kyoko.wav"
    );
    for args in [
        &["transcribe", "--asr", "cohere", "--lang", "ja", "--", clip][..],
        &["transcribe", "--asr", "cohere", "--", clip][..],
    ] {
        let out = engine(args);
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(
            out.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(stdout.contains("天気"), "{args:?} printed {stdout:?}");
    }
}
