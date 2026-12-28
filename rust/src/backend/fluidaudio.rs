use std::path::Path;

use anyhow::{Context, Result};
use fluidaudio_rs::FluidAudio;

use crate::errors::{CodedContext, ErrorCode};
use crate::fluid_stdout::with_silenced_stdout;

use super::{SharedTranscribe, TranscribeBackend};

/// FluidAudio's CoreML ASR rejects clips shorter than ~0.25 s (returns
/// `invalidAudioData` and prints the error to stdout — #259, measured in #995).
/// VAD spans frequently produce sub-second segments at speech onsets /
/// offsets, so we pad them with trailing silence before handing to
/// `transcribe_file`. 1.5 s @ 16 kHz = 24 000 samples; well above the
/// observed failure threshold and small enough that the extra silence
/// doesn't cost meaningful ASR latency.
const MIN_SAMPLES: usize = 16_000 + 16_000 / 2; // 1.5 s @ 16 kHz

pub struct FluidAudioBackend {
    audio: FluidAudio,
    /// Pre-opened sink reused across `transcribe_samples` calls to skip the open
    /// syscall on the per-segment hot path (~10K saved on a 1 h meeting).
    sink: crate::fluid_stdout::Sink,
    /// Last, so it outlives the FluidAudio instance: a transcribe call can log to fd 2 too (#1316).
    _stderr: crate::fluid_stderr::StderrRelay,
}

impl FluidAudioBackend {
    pub fn new() -> Result<Self> {
        // init_asr downloads a missing bundle, and FluidAudio logs each retry to fd 2 (#1301).
        let audio = crate::fluid_stderr::with_relayed_stderr(|| {
            let audio =
                crate::models::fluidaudio_bridge(&crate::models::fluidaudio_asr_location()?)
                    .context("failed to initialize FluidAudio bridge")?;
            audio.init_asr().context(
                "failed to initialize FluidAudio ASR (first run compiles models for ANE)",
            )?;
            Ok(audio)
        })?;
        Ok(Self {
            audio,
            sink: crate::fluid_stdout::oneshot_sink(),
            _stderr: crate::fluid_stderr::StderrRelay::start(),
        })
    }
}

impl TranscribeBackend for FluidAudioBackend {
    /// stdout stays silenced: a file FluidAudio rejects prints there, and the fallback
    /// below can still return a transcript, which that chatter would corrupt.
    fn transcribe(&mut self, audio_path: &Path) -> Result<String> {
        let attempt =
            with_silenced_stdout(self.sink.fd(), || self.audio.transcribe_file(audio_path));
        self.sink.settle();
        match attempt {
            Ok(result) => Ok(result.text),
            // FluidAudio refuses a file below ~0.25 s; the padding path serves it, and load_audio names a real fault better (#995).
            Err(_) => {
                let samples = crate::audio::load_audio(audio_path)?;
                super::ensure_transcribable(&samples)?;
                self.transcribe_samples(&samples)
            }
        }
    }

    /// stdout is silenced for the call: even with padding, upstream prints
    /// would corrupt the transcript (#259).
    fn transcribe_samples(&mut self, samples: &[f32]) -> Result<String> {
        let result =
            with_silenced_stdout(self.sink.fd(), || transcribe_padded(&self.audio, samples));
        self.sink.settle();
        result
    }

    /// One guard around all the calls: a guard per call takes a process-wide lock, so no two would overlap.
    fn with_shared(&mut self, work: &mut dyn FnMut(&SharedTranscribe)) {
        let audio = &self.audio;
        with_silenced_stdout(self.sink.fd(), || {
            work(&|samples| transcribe_padded(audio, samples))
        });
        self.sink.settle();
    }
}

fn transcribe_padded(audio: &FluidAudio, samples: &[f32]) -> Result<String> {
    Ok(audio
        .transcribe_samples(&pad_to_min(samples, MIN_SAMPLES))
        .context("FluidAudio sample transcription failed")
        .coded(ErrorCode::TranscribeFailed)?
        .text)
}

/// Returns a borrowed `Cow` so already-long-enough inputs don't allocate.
fn pad_to_min(samples: &[f32], min_len: usize) -> std::borrow::Cow<'_, [f32]> {
    if samples.len() >= min_len {
        std::borrow::Cow::Borrowed(samples)
    } else {
        let mut padded = Vec::with_capacity(min_len);
        padded.extend_from_slice(samples);
        padded.resize(min_len, 0.0);
        std::borrow::Cow::Owned(padded)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fmt::Write as _;

    /// #841: the warm-cache flake fails ~20 s in with a bare "Transcription
    /// failed" on a cleanly restored bundle, and a same-SHA rerun goes green —
    /// so the failing run is the only place the evidence will ever exist.
    /// Renders on panic, silent on a passing run.
    struct FailureDump {
        first_call: Option<String>,
    }

    impl Drop for FailureDump {
        fn drop(&mut self) {
            if std::thread::panicking() {
                eprintln!("{}", render_diagnostics(self.first_call.as_deref()));
            }
        }
    }

    fn render_diagnostics(first_call: Option<&str>) -> String {
        let mut out = String::from("\n──── #841 coreml-regression diagnostics ────\n");
        let loc = match crate::models::fluidaudio_asr_location() {
            Ok(loc) => loc,
            Err(e) => {
                let _ = writeln!(out, "bundle dir : unavailable ({e:#})");
                return out;
            }
        };
        let _ = writeln!(out, "bundle dir : {}", loc.dir.display());
        let _ = writeln!(
            out,
            "bundle root: {}",
            loc.root.as_deref().map_or_else(
                || "<FluidAudio default>".into(),
                |r| r.display().to_string()
            )
        );
        let _ = writeln!(
            out,
            "first call : {}",
            match first_call {
                Some(text) => format!("ok, {} chars {text:?}", text.chars().count()),
                None => "never completed".into(),
            }
        );
        let _ = writeln!(out, "host       : {}", probe("sysctl", &["-n", "hw.model"]));
        let _ = writeln!(
            out,
            "virtualized: kern.hv_vmm_present={}",
            probe("sysctl", &["-n", "kern.hv_vmm_present"])
        );
        let _ = writeln!(out, "os         : {}", one_line(&probe("sw_vers", &[])));
        // Hosted macOS runners are `Apple M1 (Virtual)` VMs with no Neural
        // Engine, so this reads 0 there and CoreML falls back to BNNS on the
        // CPU (#742 measured it against 32 on a real M2).
        let _ = writeln!(
            out,
            "ane        : AppleARMIODevice /ane/i lines = {}",
            ane_lines()
        );
        let _ = writeln!(
            out,
            "thermal    : {}",
            one_line(&probe("pmset", &["-g", "therm"]))
        );
        let _ = writeln!(out, "memory     : {}", one_line(&probe("vm_stat", &[])));
        out.push_str(&fingerprint(&loc.dir));
        out.push_str("──── end #841 diagnostics ────");
        out
    }

    /// Hashing all 446 MB every run is too dear; the manifests, vocab and
    /// `coremldata.bin` blobs are where a poisoned restore would show, and for
    /// the weights the size alone separates a truncated restore from a whole one.
    const HASH_MAX_BYTES: u64 = 1 << 20;

    fn fingerprint(dir: &Path) -> String {
        let mut rels = Vec::new();
        collect_files(dir, dir, &mut rels);
        rels.sort();

        let mut out = format!("bundle contents ({} files):\n", rels.len());
        let mut total = 0_u64;
        for rel in &rels {
            let path = dir.join(rel);
            let Ok(meta) = std::fs::metadata(&path) else {
                let _ = writeln!(out, "  {rel}  <stat failed>");
                continue;
            };
            total += meta.len();
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_secs());
            let digest = if meta.len() <= HASH_MAX_BYTES {
                sha256_prefix(&path)
            } else {
                "-".into()
            };
            let _ = writeln!(out, "  {rel}  {}  mtime={mtime}  {digest}", meta.len());
        }
        let _ = writeln!(out, "  total: {total} bytes");
        out
    }

    fn collect_files(root: &Path, dir: &Path, out: &mut Vec<String>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                collect_files(root, &path, out);
            } else if let Ok(rel) = path.strip_prefix(root) {
                out.push(rel.display().to_string());
            }
        }
    }

    fn sha256_prefix(path: &Path) -> String {
        use sha2::{Digest, Sha256};
        match std::fs::read(path) {
            Ok(bytes) => {
                let mut hex: String = Sha256::digest(&bytes)
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect();
                hex.truncate(16);
                hex
            }
            Err(err) => format!("<read failed: {err}>"),
        }
    }

    fn probe(cmd: &str, args: &[&str]) -> String {
        match std::process::Command::new(cmd).args(args).output() {
            Ok(out) => {
                let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if stdout.is_empty() {
                    String::from_utf8_lossy(&out.stderr).trim().to_string()
                } else {
                    stdout
                }
            }
            Err(err) => format!("<{cmd} unavailable: {err}>"),
        }
    }

    #[derive(Debug, PartialEq, Eq)]
    enum AneGate {
        Run,
        Skip,
        Absent,
    }

    /// `KESHA_REQUIRE_ANE_TESTS` names what the lane promised, the way
    /// `KESHA_REQUIRE_MODEL_TESTS` does for weights: unset/empty/`0` lets an
    /// ANE-less host skip, anything else turns that absence into a failure.
    fn ane_gate(ane_lines: usize, required: Option<&str>) -> AneGate {
        match (ane_lines, required) {
            (0, None | Some("") | Some("0")) => AneGate::Skip,
            (0, Some(_)) => AneGate::Absent,
            _ => AneGate::Run,
        }
    }

    /// #841: CoreML falls back off the ANE on a virtualized runner and the encoder's first
    /// call times out at random, so this guard went red on PRs that could not have broken it.
    fn skip_without_ane(test: &str) -> bool {
        match ane_gate(
            ane_lines(),
            std::env::var("KESHA_REQUIRE_ANE_TESTS").ok().as_deref(),
        ) {
            AneGate::Run => false,
            AneGate::Skip => {
                eprintln!(
                    "SKIP {test}: no Apple Neural Engine on this host ({}), so this guard did \
                     not run — set KESHA_REQUIRE_ANE_TESTS=1 on a lane that promises one (#841)",
                    probe("sysctl", &["-n", "hw.model"]).trim()
                );
                true
            }
            AneGate::Absent => panic!(
                "KESHA_REQUIRE_ANE_TESTS is set but this host reports no Apple Neural Engine \
                 ({}) — the lane promised hardware it does not have (#841)",
                probe("sysctl", &["-n", "hw.model"]).trim()
            ),
        }
    }

    #[test]
    fn a_host_with_a_neural_engine_runs_whatever_the_lane_asked_for() {
        assert_eq!(ane_gate(32, None), AneGate::Run);
        assert_eq!(ane_gate(32, Some("1")), AneGate::Run);
    }

    #[test]
    fn a_host_without_one_skips_unless_the_lane_promised_it() {
        assert_eq!(ane_gate(0, None), AneGate::Skip);
        assert_eq!(ane_gate(0, Some("")), AneGate::Skip);
        assert_eq!(ane_gate(0, Some("0")), AneGate::Skip);
    }

    /// Skipping is right for a runner that never had one; it would be a lie for a lane that
    /// promised one, which is the only way this guard reports coverage it never had.
    #[test]
    fn a_lane_that_promised_one_fails_rather_than_passing_vacuously() {
        assert_eq!(ane_gate(0, Some("1")), AneGate::Absent);
    }

    /// Mirrors #742's `ioreg -c AppleARMIODevice | grep -ci ane` so the numbers
    /// in that thread and this dump are comparable.
    fn ane_lines() -> usize {
        probe("ioreg", &["-c", "AppleARMIODevice"])
            .lines()
            .filter(|line| line.to_ascii_lowercase().contains("ane"))
            .count()
    }

    fn one_line(text: &str) -> String {
        text.lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .collect::<Vec<_>>()
            .join(" | ")
    }

    #[test]
    fn pad_to_min_borrows_when_already_long_enough() {
        let s = vec![0.5_f32; MIN_SAMPLES];
        let out = pad_to_min(&s, MIN_SAMPLES);
        assert!(matches!(out, std::borrow::Cow::Borrowed(_)));
        assert_eq!(out.len(), MIN_SAMPLES);
    }

    #[test]
    fn pad_to_min_pads_short_clip_with_trailing_silence() {
        let original = vec![0.5_f32; 6_400]; // 0.4 s @ 16 kHz — the failing case from #259
        let out = pad_to_min(&original, MIN_SAMPLES);
        assert_eq!(out.len(), MIN_SAMPLES);
        assert_eq!(&out[..6_400], original.as_slice());
        assert!(out[6_400..].iter().all(|&v| v == 0.0));
    }

    #[test]
    fn pad_to_min_handles_empty_input() {
        let out = pad_to_min(&[], MIN_SAMPLES);
        assert_eq!(out.len(), MIN_SAMPLES);
        assert!(out.iter().all(|&v| v == 0.0));
    }

    // Regression: below FluidAudio's ~0.25 s floor this was E_INTERNAL; ONNX transcribes it (#995).
    /// #1301: FluidAudio logs a failed model fetch on raw fd 2, which the CLI rejects as off-protocol.
    /// An unreachable registry and an empty cache make init_asr try a fetch with no network.
    #[test]
    fn a_failed_model_fetch_during_asr_init_reaches_stderr_only_as_events() {
        use crate::util::test_env::EnvGuard;
        use std::io::{Read, Seek};
        use std::os::fd::AsRawFd;

        let home = tempfile::tempdir().expect("scratch home");
        let home_path = home.path().to_str().expect("utf-8 temp path");
        let cache = home.path().join("cache");
        let env_lock = crate::util::test_env::lock();
        let _home = EnvGuard::set(&env_lock, "HOME", home_path);
        let _cache = EnvGuard::set(
            &env_lock,
            "KESHA_CACHE_DIR",
            cache.to_str().expect("utf-8 temp path"),
        );
        let _registry = EnvGuard::set(&env_lock, "REGISTRY_URL", "http://127.0.0.1:9");

        let mut capture = tempfile::tempfile().expect("capture tempfile");
        // SAFETY: dup of fd 2, restored below before any assertion can panic.
        let saved = unsafe { libc::dup(libc::STDERR_FILENO) };
        assert!(saved >= 0);
        // SAFETY: points fd 2 at the capture file this test owns.
        assert!(unsafe { libc::dup2(capture.as_raw_fd(), libc::STDERR_FILENO) } >= 0);
        let result = FluidAudioBackend::new();
        // SAFETY: fflush(NULL) flushes every open C output stream and borrows nothing.
        unsafe { libc::fflush(std::ptr::null_mut()) };
        // SAFETY: saved is our dup of the original fd 2; dup2 keeps its own reference.
        unsafe { libc::dup2(saved, libc::STDERR_FILENO) };
        // SAFETY: closing saved drops only our copy.
        unsafe { libc::close(saved) };

        let mut stderr = String::new();
        capture.rewind().expect("rewind capture");
        capture.read_to_string(&mut stderr).expect("read capture");
        let err = result
            .err()
            .expect("no registry, so init_asr cannot succeed");
        for line in stderr.lines().filter(|l| !l.trim().is_empty()) {
            assert!(
                serde_json::from_str::<serde_json::Value>(line)
                    .is_ok_and(|v| v["kind"].is_string()),
                "a raw library line reached stderr: {line:?}"
            );
        }
        assert!(
            format!("{err:#}").contains("ASR init error: Error Domain=NSURLErrorDomain Code=-1004"),
            "the library's own reason rides in the error: {err:#}"
        );
    }

    #[test]
    #[ignore = "needs cached CoreML Parakeet models + an Apple Neural Engine, which no CI runner has; run with `just ane-tests`"]
    fn a_sub_second_file_transcribes_instead_of_erroring() {
        if skip_without_ane("a_sub_second_file_transcribes_instead_of_erroring") {
            return;
        }
        let short = Path::new(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/tone-150ms.wav"
        ));
        let mut be = FluidAudioBackend::new().expect("init FluidAudio CoreML backend");
        be.transcribe(short)
            .expect("a 0.15 s file must transcribe, not fail as invalid audio data");
    }

    // A file no backend can transcribe is the caller's, not an engine fault (#995).
    #[test]
    #[ignore = "needs cached CoreML Parakeet models; CI's coreml-regression runs it, locally `just ane-tests`"]
    fn an_undecodable_file_is_coded_bad_audio() {
        // 0.1 s is under FluidAudio's floor, so it is refused before inference and no ANE is needed.
        let alac = Path::new(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/alac.m4a"
        ));
        let mut be = FluidAudioBackend::new().expect("init FluidAudio CoreML backend");
        let err = be
            .transcribe(alac)
            .expect_err("ALAC has no symphonia decoder");
        assert_eq!(
            crate::errors::code_of(&err),
            crate::errors::ErrorCode::BadAudio,
            "{err:#}"
        );
    }

    // Regression: the VAD/chunked paths call `transcribe_samples` once per
    // segment on a single backend instance. Before fluidaudio-rs carried the
    // upstream TDT stateless-reset fix (FluidInference/fluidaudio-rs#15), the
    // shared TdtDecoderState leaked the previous utterance's terminal token, so
    // the 2nd+ one-shot call collapsed to a degenerate prefix (usually "."). A
    // one-shot call must be independent of prior calls.
    #[test]
    #[ignore = "needs cached CoreML Parakeet models + an Apple Neural Engine, which no CI runner has; run with `just ane-tests`"]
    fn transcribe_samples_is_stateless_across_calls() {
        if skip_without_ane("transcribe_samples_is_stateless_across_calls") {
            return;
        }
        let wav = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../tests/fixtures/benchmark-en/03-review-pull-request.ogg"
        );
        let samples = crate::audio::load_audio(Path::new(wav)).expect("decode sentence fixture");

        // Declared first so it drops last — after the backend's CoreML teardown.
        let mut dump = FailureDump { first_call: None };
        let mut be = FluidAudioBackend::new().expect("init FluidAudio CoreML backend");
        let first = be
            .transcribe_samples(&samples)
            .expect("first transcribe_samples");
        dump.first_call = Some(first.clone());
        let second = be
            .transcribe_samples(&samples)
            .expect("second transcribe_samples");

        assert!(
            !first.trim().is_empty(),
            "sanity: first call should transcribe speech, got {first:?}"
        );
        assert_eq!(
            first, second,
            "second one-shot call diverged — decoder state leaked across calls (got {second:?})"
        );
        assert!(
            !second.trim().trim_matches('.').trim().is_empty(),
            "second call collapsed to a degenerate prefix: {second:?}"
        );
    }

    #[test]
    #[ignore = "needs cached CoreML Parakeet models + an Apple Neural Engine, which no CI runner has; run with `just ane-tests`"]
    fn clips_two_at_once_read_the_same_as_one_at_a_time() {
        if skip_without_ane("clips_two_at_once_read_the_same_as_one_at_a_time") {
            return;
        }
        let clips = [
            "01-check-email",
            "05-database-migration",
            "10-load-balancer-config",
        ]
        .map(|name| {
            let dir = concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../tests/fixtures/benchmark-en"
            );
            crate::audio::load_audio(&Path::new(dir).join(name).with_extension("ogg"))
                .expect("decode a fixture")
        });
        let mut be = FluidAudioBackend::new().expect("init FluidAudio CoreML backend");
        let expected = clips
            .each_ref()
            .map(|clip| be.transcribe_samples(clip).expect("one at a time"));
        assert!(
            expected.iter().all(|text| text.contains(' ')),
            "{expected:?}"
        );
        be.with_shared(&mut |transcribe| {
            let all = || {
                for _ in 0..5 {
                    let heard = clips.each_ref().map(|clip| transcribe(clip).unwrap());
                    assert_eq!(heard, expected);
                }
            };
            std::thread::scope(|scope| {
                scope.spawn(all);
                all();
            });
        });
    }
}
