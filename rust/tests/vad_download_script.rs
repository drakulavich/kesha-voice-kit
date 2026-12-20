//! Behavioral tests for `rust/ci/download-vad.sh` — the manifest pact in `src/models/manifest.rs` only checks the URL/hash literals, not that hashing or verification actually works (#990).

use std::fs;
use std::path::Path;
use std::process::Command;

fn script_path() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("ci/download-vad.sh")
}

/// Plain `Command::new("bash")` resolves to `C:\Windows\System32\bash.exe` on
/// Windows CI runners before it ever reaches Git for Windows' real bash — that
/// path is the WSL launcher stub, which (with no distro installed) exits
/// non-zero and writes its error straight to the console rather than the
/// piped stderr `Command::output` captures, so the failure looked like a
/// silent crash. `BASH` overrides for a caller that knows better; otherwise
/// prefer Git for Windows' known install locations, then fall back to a PATH
/// scan that skips anything under `system32`.
fn resolve_bash() -> Option<std::path::PathBuf> {
    if let Some(path) = std::env::var_os("BASH") {
        let p = std::path::PathBuf::from(path);
        if p.is_file() {
            return Some(p);
        }
    }

    if cfg!(windows) {
        for candidate in [
            r"C:\Program Files\Git\bin\bash.exe",
            r"C:\Program Files\Git\usr\bin\bash.exe",
            r"C:\Program Files (x86)\Git\bin\bash.exe",
        ] {
            let p = std::path::PathBuf::from(candidate);
            if p.is_file() {
                return Some(p);
            }
        }
    }

    let path_var = std::env::var_os("PATH")?;
    let bash_name = if cfg!(windows) { "bash.exe" } else { "bash" };
    std::env::split_paths(&path_var).find_map(|dir| {
        if cfg!(windows) && dir.to_string_lossy().to_lowercase().contains("system32") {
            return None;
        }
        let candidate = dir.join(bash_name);
        candidate.is_file().then_some(candidate)
    })
}

/// Cross-platform (unlike the curl-stub test below): sources the script and calls `sha_of`
/// directly on a path containing a literal backslash, reproducing the byte shape of Git-Bash's
/// mixed-separator Windows paths (`D:\a\...\.vad-cache`) that broke Windows CI before #990's fix
/// — the class of regression round-2 review found this file's `#[cfg(unix)]` test couldn't cover.
#[test]
fn sha_of_hashes_a_backslash_bearing_path_to_a_bare_hex_digest() {
    let dir = std::env::temp_dir().join(format!("kesha-vad-shaof-{}", std::process::id()));
    fs::create_dir_all(&dir).expect("temp dir");
    let target = dir.join("a\\b.onnx");
    fs::create_dir_all(target.parent().expect("fixture parent")).expect("fixture parent dir");
    fs::write(&target, b"hello vad").expect("write fixture");

    let Some(bash) = resolve_bash() else {
        eprintln!(
            "no usable bash found (Windows' System32\\bash.exe WSL stub is deliberately skipped) — \
             skipping sha_of_hashes_a_backslash_bearing_path_to_a_bare_hex_digest"
        );
        fs::remove_dir_all(&dir).ok();
        return;
    };

    let inner = format!(
        "source '{}'; sha_of '{}'",
        script_path().display(),
        target.to_string_lossy().replace('\'', "'\\''")
    );
    let output = Command::new(&bash)
        .arg("-c")
        .arg(&inner)
        .output()
        .unwrap_or_else(|e| panic!("failed to spawn {}: {e}", bash.display()));

    fs::remove_dir_all(&dir).ok();

    assert!(
        output.status.success(),
        "sourcing download-vad.sh and calling sha_of via {} failed: status={:?} stdout={:?} stderr={:?}",
        bash.display(),
        output.status,
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let hash = String::from_utf8_lossy(&output.stdout).trim().to_string();
    assert_eq!(
        hash.len(),
        64,
        "sha_of must print a bare 64-hex-char hash, got {hash:?} — a leading backslash means the Windows escaping bug is back"
    );
    assert!(
        hash.chars().all(|c| c.is_ascii_hexdigit()),
        "sha_of output {hash:?} contains non-hex characters"
    );
}

#[cfg(unix)]
#[test]
fn download_vad_rejects_a_corrupted_download_and_never_stages_it() {
    let tmp = std::env::temp_dir().join(format!("kesha-vad-dl-test-{}", std::process::id()));
    let bin_dir = tmp.join("bin");
    let cache_dir = tmp.join("cache");
    fs::create_dir_all(&bin_dir).expect("temp bin dir");
    fs::create_dir_all(&cache_dir).expect("temp cache dir");

    // A fake `curl` ahead of the real one on PATH: whatever URL is requested, it writes garbage
    // to the `-o` target instead of the real model, simulating a corrupted/tampered download.
    let fake_curl = bin_dir.join("curl");
    fs::write(
        &fake_curl,
        "#!/usr/bin/env bash\nfor ((i=1;i<=$#;i++)); do [[ \"${!i}\" == \"-o\" ]] && { j=$((i+1)); printf 'not the real model' > \"${!j}\"; exit 0; }; done\nexit 1\n",
    )
    .expect("write fake curl");
    let mut perms = fs::metadata(&fake_curl)
        .expect("fake curl metadata")
        .permissions();
    std::os::unix::fs::PermissionsExt::set_mode(&mut perms, 0o755);
    fs::set_permissions(&fake_curl, perms).expect("chmod fake curl");

    let path_var = format!(
        "{}:{}",
        bin_dir.display(),
        std::env::var("PATH").unwrap_or_default()
    );

    let output = Command::new("bash")
        .arg(script_path())
        .arg(&cache_dir)
        .env("PATH", path_var)
        .env("DOWNLOAD_VAD_ATTEMPTS", "1")
        .env("DOWNLOAD_VAD_RETRY_SECONDS", "0")
        .output()
        .expect("run download-vad.sh");

    let staged = cache_dir.join("models/silero-vad/silero_vad.onnx");
    let staged_exists = staged.exists();
    fs::remove_dir_all(&tmp).ok();

    assert!(
        !output.status.success(),
        "download-vad.sh must fail on a hash mismatch, not exit 0 — stdout={} stderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        !staged_exists,
        "a corrupted download must never be staged at {}",
        staged.display()
    );
}

/// What a run of download-vad.sh against `run_against_a_failing_hub`'s fakes left behind.
#[cfg(unix)]
struct FakeHubRun {
    /// curl's stdin, from its last call.
    curl_stdin: String,
    /// One line of arguments per curl call.
    curl_argv: String,
    /// One line per `sleep`, its argument.
    sleeps: String,
}

/// Runs download-vad.sh for `attempts` attempts against a fake `curl` that answers `reply` (its `-w` line)
/// and fails, and a fake `sleep` that records its argument instead of waiting.
#[cfg(unix)]
fn run_against_a_failing_hub(
    name: &str,
    reply: &str,
    token: Option<&str>,
    attempts: &str,
) -> FakeHubRun {
    let tmp = std::env::temp_dir().join(format!("kesha-vad-{name}-{}", std::process::id()));
    let bin_dir = tmp.join("bin");
    fs::create_dir_all(&bin_dir).expect("temp bin dir");
    let curl_stdin = tmp.join("curl-stdin");
    let curl_argv = tmp.join("curl-argv");
    let sleeps = tmp.join("sleeps");
    for (tool, body) in [
        (
            "curl",
            format!(
                "#!/usr/bin/env bash\necho \"$*\" >> '{}'\ncat > '{}'\nprintf '%s' '{reply}'\nexit 22\n",
                curl_argv.display(),
                curl_stdin.display()
            ),
        ),
        (
            "sleep",
            format!(
                "#!/usr/bin/env bash\necho \"$1\" >> '{}'\n",
                sleeps.display()
            ),
        ),
    ] {
        let path = bin_dir.join(tool);
        fs::write(&path, body).expect("write fake tool");
        let mut perms = fs::metadata(&path)
            .expect("fake tool metadata")
            .permissions();
        std::os::unix::fs::PermissionsExt::set_mode(&mut perms, 0o755);
        fs::set_permissions(&path, perms).expect("chmod fake tool");
    }

    let mut cmd = Command::new("bash");
    cmd.arg(script_path())
        .arg(tmp.join("cache"))
        .env(
            "PATH",
            format!(
                "{}:{}",
                bin_dir.display(),
                std::env::var("PATH").unwrap_or_default()
            ),
        )
        .env("DOWNLOAD_VAD_ATTEMPTS", attempts)
        .env("DOWNLOAD_VAD_RETRY_SECONDS", "4")
        .env_remove("HF_TOKEN");
    if let Some(token) = token {
        cmd.env("HF_TOKEN", token);
    }
    let output = cmd.output().expect("run download-vad.sh");
    let curl_ran = curl_stdin.exists();
    let read = |p: &Path| fs::read_to_string(p).unwrap_or_default();
    let run = FakeHubRun {
        curl_stdin: read(&curl_stdin),
        curl_argv: read(&curl_argv),
        sleeps: read(&sleeps),
    };
    fs::remove_dir_all(&tmp).ok();
    assert!(
        curl_ran,
        "download-vad.sh stopped before it reached curl — stdout={} stderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        !output.status.success(),
        "a hub that always fails must fail the script — stdout={} stderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    if let Some(token) = token.filter(|t| !t.is_empty()) {
        assert!(
            !String::from_utf8_lossy(&output.stdout).contains(token)
                && !String::from_utf8_lossy(&output.stderr).contains(token),
            "HF_TOKEN leaked into the script's output"
        );
    }
    run
}

#[cfg(unix)]
#[test]
fn download_vad_sends_hf_token_as_a_bearer_header() {
    let run = run_against_a_failing_hub("token", "500 ", Some("zq7"), "1");
    assert_eq!(run.curl_stdin, "header = \"Authorization: Bearer zq7\"\n");
}

#[cfg(unix)]
#[test]
fn download_vad_passes_hf_token_on_stdin_and_never_in_curls_arguments() {
    let run = run_against_a_failing_hub("token-argv", "500 ", Some("zq7"), "1");
    assert!(
        run.curl_argv.contains("-K -") && !run.curl_argv.contains("zq7"),
        "curl's arguments must read the config from stdin and hold no token: {:?}",
        run.curl_argv
    );
}

#[cfg(unix)]
#[test]
fn download_vad_without_hf_token_sends_no_authorization_header() {
    let run = run_against_a_failing_hub("anon", "500 ", None, "1");
    assert_eq!(run.curl_stdin, "");
}

#[cfg(unix)]
#[test]
fn download_vad_with_an_empty_hf_token_sends_no_authorization_header() {
    let run = run_against_a_failing_hub("empty-token", "500 ", Some(""), "1");
    assert_eq!(run.curl_stdin, "");
}

#[cfg(unix)]
#[test]
fn download_vad_waits_the_seconds_a_429_ratelimit_header_names() {
    let run = run_against_a_failing_hub("429", "429 \"resolvers\";r=0;t=7", None, "2");
    assert_eq!(run.sleeps, "7\n");
}

#[cfg(unix)]
#[test]
fn download_vad_caps_a_ratelimit_wait_at_five_minutes() {
    let run = run_against_a_failing_hub("429-cap", "429 \"resolvers\";r=0;t=900", None, "2");
    assert_eq!(run.sleeps, "300\n");
}

#[cfg(unix)]
#[test]
fn download_vad_keeps_its_backoff_for_a_429_without_ratelimit() {
    let run = run_against_a_failing_hub("429-bare", "429 ", None, "2");
    assert_eq!(run.sleeps, "4\n");
}

#[cfg(unix)]
#[test]
fn download_vad_keeps_its_backoff_when_a_ratelimit_header_comes_with_another_error() {
    let run = run_against_a_failing_hub("500-ratelimit", "500 \"resolvers\";r=10;t=30", None, "2");
    assert_eq!(run.sleeps, "4\n");
}

#[cfg(unix)]
#[test]
fn download_vad_stops_after_its_attempts_on_a_hub_that_keeps_answering_429() {
    let run = run_against_a_failing_hub("429-forever", "429 \"resolvers\";r=0;t=7", None, "3");
    assert_eq!(
        (run.curl_argv.lines().count(), run.sleeps.as_str()),
        (3, "7\n7\n")
    );
}

#[cfg(unix)]
#[test]
fn download_vad_reads_a_ratelimit_reset_with_a_leading_zero_as_decimal() {
    let run = run_against_a_failing_hub("429-octal", "429 \"resolvers\";r=0;t=08", None, "2");
    assert_eq!(run.sleeps, "8\n");
}

#[cfg(unix)]
#[test]
fn download_vad_does_not_sleep_after_its_last_attempt() {
    let run = run_against_a_failing_hub("last-attempt", "429 \"resolvers\";r=0;t=7", None, "1");
    assert_eq!(run.sleeps, "");
}

#[cfg(unix)]
#[test]
fn download_vad_spends_one_300_second_ratelimit_budget_then_falls_back_to_its_backoff() {
    let run = run_against_a_failing_hub("budget-spent", "429 \"resolvers\";r=0;t=300", None, "3");
    assert_eq!(run.sleeps, "300\n8\n");
}

#[cfg(unix)]
#[test]
fn download_vad_cuts_a_ratelimit_wait_to_what_is_left_of_its_budget() {
    let run = run_against_a_failing_hub("budget-left", "429 \"resolvers\";r=0;t=200", None, "3");
    assert_eq!(run.sleeps, "200\n100\n");
}
