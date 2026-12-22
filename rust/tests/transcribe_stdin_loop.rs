//! `kesha-engine transcribe --stdin-loop` against cold runs of the same files (serve-keep-alive design Examples).

#![cfg(any(portable, darwin_native))]

mod common;

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

const RU_7_5S: &str = "benchmark/01-poverkhnost-luny.ogg";
const RU_6S: &str = "benchmark/03-klaviatura-i-tekhnologii.ogg";
/// The fixture whose text changes with the language GigaAM and Cohere are given, so a language kept from the previous request shows.
const RU_LANGUAGE_PROBE: &str = "benchmark/02-apia-stolitsa-samoa.ogg";
const EN_4_2S: &str = "benchmark-en/01-check-email.ogg";

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures")
}

struct Loop {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
}

impl Loop {
    fn spawn() -> Self {
        Self::spawn_with(&[])
    }

    fn spawn_with(env: &[(&str, &str)]) -> Self {
        let mut child = Command::new(common::engine_bin())
            .args(["transcribe", "--stdin-loop"])
            .envs(env.iter().copied())
            .current_dir(fixtures())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn kesha-engine transcribe --stdin-loop");
        let stdin = child.stdin.take().unwrap();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        Loop {
            child,
            stdin,
            stdout,
            next_id: 1,
        }
    }

    fn send_line(&mut self, line: &str) -> serde_json::Value {
        self.send_bytes(line.as_bytes())
    }

    fn send_bytes(&mut self, line: &[u8]) -> serde_json::Value {
        self.stdin.write_all(line).unwrap();
        self.stdin.write_all(b"\n").unwrap();
        self.stdin.flush().unwrap();
        let mut answer = String::new();
        self.stdout.read_line(&mut answer).unwrap();
        serde_json::from_str(&answer).unwrap_or_else(|e| panic!("{e}: {answer:?}"))
    }

    fn ask(&mut self, args: &[&str]) -> serde_json::Value {
        let id = self.next_id;
        self.next_id += 1;
        let answer = self.send_line(&serde_json::json!({ "id": id, "args": args }).to_string());
        assert_eq!(answer["id"], id, "{answer}");
        answer
    }

    /// Closes stdin and returns the stderr events the loop wrote.
    fn close(self) -> Vec<serde_json::Value> {
        drop(self.stdin);
        let out = self.child.wait_with_output().unwrap();
        assert_eq!(out.status.code(), Some(0));
        String::from_utf8(out.stderr)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }
}

fn cold(args: &[&str]) -> String {
    let out = Command::new(common::engine_bin())
        .arg("transcribe")
        .args(args)
        .current_dir(fixtures())
        .output()
        .expect("spawn kesha-engine transcribe");
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap().trim().to_owned()
}

/// Russian fixtures 01–09 back to back, 62 s at 16 kHz, so GigaAM takes its long-audio stages.
fn long_russian(dir: &Path) -> String {
    let mut samples = Vec::new();
    for n in 1..=9 {
        let file = std::fs::read_dir(fixtures().join("benchmark"))
            .unwrap()
            .map(|e| e.unwrap().path())
            .find(|p| {
                p.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with(&format!("{n:02}-"))
            })
            .unwrap();
        samples.extend(kesha_engine::audio::load_audio(&file).unwrap());
    }
    write_wav(&dir.join("russian-62s.wav"), &samples)
}

fn write_wav(path: &Path, samples: &[f32]) -> String {
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: 16_000,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut wav = hound::WavWriter::create(path, spec).unwrap();
    for s in samples {
        wav.write_sample((s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16)
            .unwrap();
    }
    wav.finalize().unwrap();
    path.to_string_lossy().into_owned()
}

/// GigaAM, VAD, Parakeet and lang-id: every model `--asr auto --lang-id` opens.
fn gigaam_or_skip() -> bool {
    if !lang_id_or_skip() {
        return false;
    }
    if kesha_engine::models::gigaam_installed() && common::asr_model_or_skip("the loop oracle") {
        return true;
    }
    assert!(
        std::env::var_os("KESHA_REQUIRE_GIGAAM_TESTS").is_none(),
        "GigaAM or the VAD model is not staged while KESHA_REQUIRE_GIGAAM_TESTS is set"
    );
    eprintln!("GigaAM is not installed — skipping the loop oracle");
    false
}

fn lang_id_or_skip() -> bool {
    if kesha_engine::models::is_cached(kesha_engine::models::ModelKind::LangId) {
        return true;
    }
    assert!(
        std::env::var_os("KESHA_REQUIRE_GIGAAM_TESTS").is_none(),
        "the lang-id model is not staged while KESHA_REQUIRE_GIGAAM_TESTS is set"
    );
    eprintln!("the lang-id model is not installed — skipping the loop's lang-id requests");
    false
}

#[test]
fn each_loop_text_equals_a_cold_run_of_the_same_file_and_flags() {
    if !gigaam_or_skip() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let long = long_russian(dir.path());
    let auto = ["--asr", "auto", "--lang-id"];
    let mut requests: Vec<Vec<&str>> = [RU_7_5S, EN_4_2S, long.as_str(), RU_6S, EN_4_2S]
        .iter()
        .map(|file| [&auto[..], &[*file]].concat())
        .collect();
    requests.push(vec!["--asr", "auto", "--lang", "be", RU_LANGUAGE_PROBE]);
    requests.push(vec!["--asr", "auto", "--lang", "ru", RU_LANGUAGE_PROBE]);
    if kesha_engine::models::cohere_state() == kesha_engine::models::CohereState::Installed {
        requests.push(vec!["--asr", "cohere", "--lang", "en", RU_LANGUAGE_PROBE]);
        requests.push(vec!["--asr", "cohere", "--lang", "de", RU_LANGUAGE_PROBE]);
    } else {
        eprintln!("Cohere is not installed — the loop oracle runs without its two rows");
    }

    let mut resident = Loop::spawn();
    let warm: Vec<String> = requests
        .iter()
        .map(|args| {
            let answer = resident.ask(args);
            assert_eq!(answer["ok"], true, "{args:?}: {answer}");
            if args[1] == "cohere" {
                let all = serde_json::json!(["parakeet", "gigaam", "cohere", "lang-id"]);
                assert_eq!(answer["loaded"], all, "{answer}");
            }
            answer["text"].as_str().unwrap().to_owned()
        })
        .collect();
    resident.close();
    for (args, text) in requests.iter().zip(&warm) {
        assert_eq!(text, &cold(args), "{args:?}");
    }
}

#[test]
fn models_stay_loaded_and_a_failed_request_ends_nothing() {
    if !common::asr_model_or_skip("models_stay_loaded_and_a_failed_request_ends_nothing") {
        return;
    }
    let mut resident = Loop::spawn();
    let notes = fixtures().join("benchmark/README.md");
    let failed = resident.ask(&["--asr", "parakeet", notes.to_str().unwrap()]);
    assert_eq!(failed["ok"], false, "{failed}");
    assert_eq!(failed["error"]["code"], "E_BAD_AUDIO", "{failed}");
    for _ in 0..2 {
        let answer = resident.ask(&["--asr", "parakeet", EN_4_2S]);
        assert_eq!(answer["ok"], true, "{answer}");
    }
    let loads = resident
        .close()
        .iter()
        .filter(|e| e["kind"] == "progress" && e["message"] == "loading the speech model")
        .count();
    assert_eq!(loads, 1);
}

const AUTO: [&str; 3] = ["--asr", "auto", "--lang-id"];

#[test]
fn an_unsure_file_leaves_the_parakeet_that_read_its_opening_loaded() {
    if !gigaam_or_skip() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let sure = fixtures().join(RU_7_5S);
    let sure = sure.to_str().unwrap();
    let opening = kesha_engine::audio::load_audio_truncated(sure, 1.2).unwrap();
    let unsure = write_wav(&dir.path().join("unsure.wav"), &opening);

    let mut resident = Loop::spawn();
    let refused = resident.send_line("not json");
    assert_eq!(refused["loaded"], serde_json::json!([]), "{refused}");
    let heard = resident.ask(&[&AUTO[..], &[sure]].concat());
    assert_eq!(
        heard["loaded"],
        serde_json::json!(["gigaam", "lang-id"]),
        "{heard}"
    );
    let probed = resident.ask(&[&AUTO[..], &[&unsure]].concat());
    assert_eq!(probed["ok"], true, "{probed}");
    assert_eq!(probed["asr"]["model"], "gigaam", "{probed}");
    assert_eq!(probed["asr"]["reason"], "text", "{probed}");
    assert_eq!(
        probed["loaded"],
        serde_json::json!(["parakeet", "gigaam", "lang-id"]),
        "{probed}"
    );
    resident.close();
}

#[test]
fn a_failed_request_and_a_failed_detection_name_the_loaded_models() {
    if !common::asr_model_or_skip("a_failed_request_and_a_failed_detection_name_the_loaded_models")
        || !lang_id_or_skip()
    {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let ten_ms = write_wav(&dir.path().join("ten-ms.wav"), &[0.0; 160]);

    let mut resident = Loop::spawn();
    let english = resident.ask(&["--asr", "parakeet", EN_4_2S]);
    assert_eq!(
        english["loaded"],
        serde_json::json!(["parakeet"]),
        "{english}"
    );
    let failed = resident.ask(&["--asr", "parakeet", "benchmark/README.md"]);
    assert_eq!(failed["error"]["code"], "E_BAD_AUDIO", "{failed}");
    assert_eq!(
        failed["loaded"],
        serde_json::json!(["parakeet"]),
        "{failed}"
    );
    let undetected = resident.ask(&[&AUTO[..], &[&ten_ms]].concat());
    assert_eq!(undetected["ok"], true, "{undetected}");
    assert_eq!(undetected["asr"]["model"], "parakeet", "{undetected}");
    assert!(undetected["asr"].get("language").is_none(), "{undetected}");
    let both = serde_json::json!(["parakeet", "lang-id"]);
    assert_eq!(undetected["loaded"], both, "{undetected}");
    let refused = resident.send_line("not json");
    assert_eq!(refused["loaded"], both, "{refused}");
    resident.close();
}

#[test]
fn a_failed_detection_of_the_routing_is_a_warning_in_the_answer() {
    if !gigaam_or_skip() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let ten_ms = write_wav(&dir.path().join("ten-ms.wav"), &[0.0; 160]);

    let mut resident = Loop::spawn();
    let answer = resident.ask(&["--asr", "auto", &ten_ms]);
    assert_eq!(answer["asr"]["model"], "parakeet", "{answer}");
    let warnings = answer["warnings"].as_array().unwrap();
    assert_eq!(warnings.len(), 1, "{answer}");
    let message = warnings[0]["message"].as_str().unwrap();
    assert!(
        message.starts_with("Audio language detection failed:")
            && message.contains("kesha install"),
        "{answer}"
    );
    resident.close();
}

#[test]
fn a_malformed_line_gets_id_zero_and_the_loop_reads_on() {
    let mut resident = Loop::spawn();
    let answer = resident.send_line("not json");
    assert_eq!(answer["id"], 0, "{answer}");
    assert_eq!(answer["ok"], false, "{answer}");
    assert_eq!(answer["error"]["code"], "E_INVALID_ARG", "{answer}");
    let unknown = resident.ask(&["--json", "--no-such-flag", EN_4_2S]);
    assert_eq!(unknown["error"]["code"], "E_INVALID_ARG", "{unknown}");
    let long = resident.send_line(&"x".repeat(64 * 1024 + 1));
    assert_eq!(
        long["error"]["message"], "the request line is over 64 KB",
        "{long}"
    );
    let blank = resident.send_line("");
    assert_eq!(blank["error"]["code"], "E_INVALID_ARG", "{blank}");
    let bytes = resident.send_bytes(&[0xff]);
    assert_eq!(
        bytes["error"]["message"], "the request is not UTF-8",
        "{bytes}"
    );
    for refused in [answer, unknown, long, blank, bytes] {
        assert_eq!(refused["loaded"], serde_json::json!([]), "{refused}");
    }
    resident.close();
}

#[test]
fn a_traced_loop_times_each_request() {
    let mut resident = Loop::spawn_with(&[("KESHA_DEBUG", "1")]);
    resident.send_line("not json");
    resident.send_line("");
    let requests = resident
        .close()
        .iter()
        .filter_map(|event| event["message"].as_str())
        .filter(|message| message.starts_with("stage::request dt=") && message.ends_with("ms"))
        .count();
    assert_eq!(requests, 2);
}
