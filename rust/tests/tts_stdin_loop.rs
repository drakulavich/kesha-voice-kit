//! Integration tests for `kesha-engine say --stdin-loop` (issue #213).
//!
//! Frame format:
//!
//! ```text
//! <status:u8><id:u32 LE><len:u32 LE><payload:[u8; len]>
//! ```
//!
//! The interesting tests need real Kokoro model files and run when
//! `KOKORO_MODEL` + `KOKORO_VOICE` env vars are set (matching the convention
//! in `tts_smoke.rs`). The protocol-only tests (malformed JSON, empty text,
//! framing layout) run unconditionally.

#![cfg(feature = "tts")]

mod common;

use std::io::{Read, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::Duration;

const STATUS_OK: u8 = 0;
const STATUS_ERR: u8 = 1;

/// A response frame parsed off the engine's stdout.
struct Frame {
    status: u8,
    id: u32,
    payload: Vec<u8>,
}

/// Read exactly `n` bytes or return an Err on early EOF.
fn read_exact(r: &mut impl Read, n: usize) -> std::io::Result<Vec<u8>> {
    let mut buf = vec![0u8; n];
    r.read_exact(&mut buf)?;
    Ok(buf)
}

fn read_frame(r: &mut impl Read) -> std::io::Result<Frame> {
    let header = read_exact(r, 9)?;
    let status = header[0];
    let id = u32::from_le_bytes([header[1], header[2], header[3], header[4]]);
    let len = u32::from_le_bytes([header[5], header[6], header[7], header[8]]) as usize;
    let payload = read_exact(r, len)?;
    Ok(Frame {
        status,
        id,
        payload,
    })
}

struct LoopChild {
    child: Child,
    stdin: ChildStdin,
    stdout: ChildStdout,
}

impl LoopChild {
    fn spawn() -> Self {
        Self::spawn_with_cache(None)
    }

    fn spawn_with_cache(cache_dir: Option<&std::path::Path>) -> Self {
        let mut cmd = Command::new(common::engine_bin());
        // Stderr is `null` so ORT runtime warnings can't fill a 64 KB pipe
        // we never drain — that would deadlock the engine on its next write
        // and the test would hang forever waiting for a frame.
        cmd.args(["say", "--stdin-loop"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(p) = cache_dir {
            cmd.env("KESHA_CACHE_DIR", p);
            // Mirror the macOS dev runtime convention from tts_smoke.rs.
            cmd.env("DYLD_FALLBACK_LIBRARY_PATH", "/opt/homebrew/lib");
        }
        let mut child = cmd.spawn().expect("spawn engine");
        let stdin = child.stdin.take().expect("stdin");
        let stdout = child.stdout.take().expect("stdout");
        LoopChild {
            child,
            stdin,
            stdout,
        }
    }

    fn send(&mut self, json_line: &str) {
        self.stdin.write_all(json_line.as_bytes()).unwrap();
        self.stdin.write_all(b"\n").unwrap();
        self.stdin.flush().unwrap();
    }

    fn recv(&mut self) -> Frame {
        read_frame(&mut self.stdout).expect("read frame")
    }

    fn close(mut self) {
        // Dropping stdin closes the pipe; the loop sees EOF and exits 0.
        drop(self.stdin);
        // Poll for up to 2 s for clean exit before killing.
        for _ in 0..20 {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

// ---------------------------------------------------------------------------
// Protocol-only tests (no model required)
// ---------------------------------------------------------------------------

#[test]
fn malformed_json_returns_err_frame_with_zero_id() {
    let mut c = LoopChild::spawn();
    c.send("{not json");
    let f = c.recv();
    assert_eq!(f.status, STATUS_ERR, "expected err status for bad json");
    assert_eq!(f.id, 0, "pre-parse errors should carry id=0");
    let msg = String::from_utf8_lossy(&f.payload);
    assert!(
        msg.starts_with("json:"),
        "error payload should be tagged 'json:': {msg}"
    );
    c.close();
}

#[test]
fn empty_text_returns_err_frame_with_request_id() {
    let mut c = LoopChild::spawn();
    c.send(r#"{"id": 42, "text": "", "voice": "en-am_michael"}"#);
    let f = c.recv();
    assert_eq!(f.status, STATUS_ERR);
    assert_eq!(f.id, 42, "post-parse errors should echo the request id");
    let msg = String::from_utf8_lossy(&f.payload);
    assert!(msg.contains("text is empty"), "unexpected error: {msg}");
    c.close();
}

#[test]
fn loop_synthesises_kokoro_and_caches_session() {
    // The loop-mode JSON request takes voice-by-name only — no `--model`
    // override path. So the test must materialise the runtime cache layout
    // (`$KESHA_CACHE_DIR/models/kokoro-82m/{model.onnx,voices/am_michael.bin}`)
    // and point the spawned engine at it. Same approach as
    // `tts_smoke.rs::resolves_from_cache_when_installed`.
    let Some((model, voice)) = common::kokoro_paths_or_skip() else {
        eprintln!("skipping: KOKORO_MODEL + KOKORO_VOICE not set");
        return;
    };
    if !std::path::Path::new(&model).exists() || !std::path::Path::new(&voice).exists() {
        assert!(
            common::models_required().is_none(),
            "KOKORO_MODEL/KOKORO_VOICE point at missing files while \
             KESHA_REQUIRE_MODEL_TESTS is set — this lane stages models, so skipping \
             here would be a green run of nothing (#741)"
        );
        eprintln!("skipping: KOKORO_MODEL / KOKORO_VOICE files missing");
        return;
    }

    let tmp = tempfile::tempdir().expect("tempdir");
    let voices_dir = tmp.path().join("models/kokoro-82m/voices");
    std::fs::create_dir_all(&voices_dir).expect("mkdir voices");
    std::fs::copy(&model, tmp.path().join("models/kokoro-82m/model.onnx")).expect("copy model");
    std::fs::copy(&voice, voices_dir.join("am_michael.bin")).expect("copy voice");

    let mut c = LoopChild::spawn_with_cache(Some(tmp.path()));
    let req1 = r#"{"id": 1, "text": "Hello", "voice": "en-am_michael", "format": "wav"}"#;
    let req2 = r#"{"id": 2, "text": "World", "voice": "en-am_michael", "format": "wav"}"#;

    c.send(req1);
    let f1 = c.recv();
    c.send(req2);
    let f2 = c.recv();

    // Surface the engine's err message into the test failure for diagnosis,
    // since stderr is null and CI can't show what went wrong otherwise.
    let f1_msg = if f1.status == STATUS_ERR {
        String::from_utf8_lossy(&f1.payload).to_string()
    } else {
        String::new()
    };
    let f2_msg = if f2.status == STATUS_ERR {
        String::from_utf8_lossy(&f2.payload).to_string()
    } else {
        String::new()
    };
    assert_eq!(f1.status, STATUS_OK, "first request failed: {f1_msg}");
    assert_eq!(f1.id, 1);
    common::assert_kokoro_speech(&f1.payload, "loop_frame_1");

    assert_eq!(f2.status, STATUS_OK, "second request failed: {f2_msg}");
    assert_eq!(f2.id, 2);
    common::assert_kokoro_speech(&f2.payload, "loop_frame_2");

    // No timing assertion: CI noise + small input ("Hello"/"World") makes
    // warm-vs-cold ratios unreliable. Two real (non-silent, 24kHz mono) speech
    // frames from one process prove the reused-session path synthesises audibly,
    // not just that it returns a WAV header.
    c.close();
}

/// A voice loaded twice would read the files this test ruins after the first request.
#[cfg(unix)]
#[test]
fn the_loop_loads_the_russian_voice_once() {
    let Some(cache) = common::gigaedge_cache_or_skip("the cached Russian voice") else {
        return;
    };
    let mut c = LoopChild::spawn_with_cache(Some(cache.path()));
    let request = |id: u32, voice: &str| {
        serde_json::json!({"id": id, "text": "Привет", "voice": voice}).to_string()
    };
    c.send(&request(1, "ru-giga-m01"));
    let first = c.recv();
    for file in kesha_engine::tts::gigaedge::FILES {
        let path = common::gigaedge_file(cache.path(), file);
        std::fs::remove_file(&path).unwrap();
        std::fs::write(&path, b"ruined").unwrap();
    }
    c.send(&request(2, "ru-giga-f01"));
    let second = c.recv();
    for (frame, id) in [(first, 1), (second, 2)] {
        let message = || String::from_utf8_lossy(&frame.payload[..frame.payload.len().min(300)]);
        assert_eq!(frame.status, STATUS_OK, "request {id}: {}", message());
        assert_eq!(frame.id, id);
        common::assert_kokoro_speech(&frame.payload, "loop_russian");
    }
    c.close();
}

#[test]
fn a_rate_outside_the_engine_safe_range_returns_an_err_frame() {
    let mut c = LoopChild::spawn();
    c.send(r#"{"id": 7, "text": "Hello there", "voice": "en-am_michael", "rate": 0}"#);
    let f = c.recv();
    assert_eq!(f.status, STATUS_ERR);
    assert_eq!(f.id, 7);
    let msg = String::from_utf8_lossy(&f.payload);
    assert!(
        msg.contains("rate") && msg.contains("0.5"),
        "unexpected error: {msg}"
    );
    c.close();
}
