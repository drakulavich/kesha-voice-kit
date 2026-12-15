use std::path::Path;

use anyhow::{Context, Result};
use fluidaudio_rs::{AsrWordTiming, FluidAudio};

use crate::errors::{CodedContext, ErrorCode};
use crate::fluid_stdout::with_silenced_stdout;
use crate::transcribe::WordTiming;

use super::{TranscribeBackend, TranscriptionChunk};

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
    /// below can still return a transcript, whose `--json` that chatter would corrupt.
    fn transcribe(&mut self, audio_path: &Path) -> Result<TranscriptionChunk> {
        let attempt = with_silenced_stdout(self.sink.fd(), || {
            self.audio.transcribe_file_with_words(audio_path)
        });
        self.sink.settle();
        match attempt {
            Ok((result, words)) => Ok(chunk_from(result.text, words)),
            // FluidAudio refuses a file below ~0.25 s; the padding path serves it, and load_audio names a real fault better (#995).
            Err(_) => {
                let samples = crate::audio::load_audio(audio_path)?;
                super::ensure_transcribable(&samples)?;
                self.transcribe_samples(&samples)
            }
        }
    }

    /// stdout is silenced for the call: even with padding, upstream prints
    /// would corrupt `--json` output (#259).
    fn transcribe_samples(&mut self, samples: &[f32]) -> Result<TranscriptionChunk> {
        let padded = pad_to_min(samples, MIN_SAMPLES);
        let result = with_silenced_stdout(self.sink.fd(), || {
            self.audio.transcribe_samples_with_words(&padded)
        });
        self.sink.settle();
        let (result, words) = result
            .context("FluidAudio sample transcription failed")
            .coded(ErrorCode::TranscribeFailed)?;
        Ok(chunk_from(result.text, words))
    }
}

/// Pair a transcript with the timings FluidAudio grouped for it, keeping them
/// only when they *are* the transcript's words — one entry per whitespace-
/// separated word, same spelling, same order.
///
/// Both sides come from one decode, so they agree in practice; the check is here
/// because nothing downstream re-verifies it. The segmenting paths address words
/// positionally (the fixed-window seam drops them by count), so a grouping that
/// ever disagreed would silently name words the text does not have. Absent beats
/// misaligned — that is also why no timings at all reads as `None` rather than
/// an empty list, which is reserved for nothing (#720).
fn chunk_from(text: String, words: Vec<AsrWordTiming>) -> TranscriptionChunk {
    let aligned = !words.is_empty()
        && words
            .iter()
            .map(|w| w.word.as_str())
            .eq(text.split_whitespace());
    let words = aligned.then(|| {
        words
            .into_iter()
            .map(|w| WordTiming {
                word: w.word,
                start: w.start,
                end: w.end,
            })
            .collect()
    });
    TranscriptionChunk { text, words }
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

    fn timing(word: &str, start: f32, end: f32) -> AsrWordTiming {
        AsrWordTiming {
            word: word.to_string(),
            start,
            end,
        }
    }

    #[test]
    fn words_reach_the_chunk_on_the_slice_clock() {
        let chunk = chunk_from(
            "Hello world.".into(),
            vec![timing("Hello", 0.0, 0.4), timing("world.", 0.4, 0.88)],
        );
        assert_eq!(
            chunk.words.expect("words survive"),
            vec![
                WordTiming {
                    word: "Hello".into(),
                    start: 0.0,
                    end: 0.4
                },
                WordTiming {
                    word: "world.".into(),
                    start: 0.4,
                    end: 0.88
                },
            ]
        );
    }

    /// The segmenting paths trust word *n* to be text word *n* — the fixed-window
    /// seam drops timings by count, and nothing downstream re-checks. So a
    /// grouping that disagrees with the transcript has to lose its words here
    /// rather than ship spans naming words the text doesn't have (#720).
    #[test]
    fn words_that_disagree_with_the_transcript_are_dropped() {
        let chunk = chunk_from(
            "Hello there world.".into(),
            vec![timing("Hello", 0.0, 0.4), timing("world.", 0.4, 0.88)],
        );
        assert!(chunk.words.is_none(), "{chunk:?}");
    }

    /// A model that returned no timings at all must read as "none", not as an
    /// empty list — the `transcribe.words` capability is what says whether the
    /// build can produce them, and `Some(vec![])` would muddy that.
    #[test]
    fn no_timings_at_all_is_absent_rather_than_empty() {
        let chunk = chunk_from("Hello world.".into(), vec![]);
        assert!(chunk.words.is_none(), "{chunk:?}");
    }

    /// Silence transcribes to an empty string with no timings; that pairing is
    /// consistent, but there is no segment to hang words on either way.
    #[test]
    fn empty_transcript_carries_no_words() {
        let chunk = chunk_from(String::new(), vec![]);
        assert!(chunk.words.is_none(), "{chunk:?}");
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
            .expect("first transcribe_samples")
            .text;
        dump.first_call = Some(first.clone());
        let second = be
            .transcribe_samples(&samples)
            .expect("second transcribe_samples")
            .text;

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

    /// `chunk_from`'s alignment gate is exercised above against hand-built
    /// timings; this is the half no unit test can reach — that FluidAudio's own
    /// grouping actually satisfies it on real speech, so the gate passes words
    /// through rather than silently dropping every one of them (#720).
    ///
    /// Deliberately outside `coreml-regression`'s filter in
    /// `ci.yml`'s Rust lanes: that job runs on a virtualized runner with no Neural
    /// Engine, and this needs a real one.
    #[test]
    #[ignore = "needs cached CoreML Parakeet models + an Apple Neural Engine, which no CI runner has; run with `just ane-tests`"]
    fn real_speech_yields_words_the_segmenting_paths_will_accept() {
        if skip_without_ane("real_speech_yields_words_the_segmenting_paths_will_accept") {
            return;
        }
        let wav = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../tests/fixtures/benchmark-en/01-check-email.ogg"
        );
        let samples = crate::audio::load_audio(Path::new(wav)).expect("decode sentence fixture");

        let mut be = FluidAudioBackend::new().expect("init FluidAudio CoreML backend");
        let chunk = be
            .transcribe_samples(&samples)
            .expect("transcribe_samples with words");
        let words = chunk
            .words
            .as_ref()
            .unwrap_or_else(|| panic!("words dropped for real speech: {chunk:?}"));

        assert_eq!(
            words.iter().map(|w| w.word.as_str()).collect::<Vec<_>>(),
            chunk.text.split_whitespace().collect::<Vec<_>>()
        );

        // Slice-local and in order: `words_onto_segment` owns the file offset, so
        // a backend that pre-offset them would break every segmenting path.
        let mut previous = f32::NEG_INFINITY;
        for w in words {
            assert!(w.start >= previous, "starts went backwards at {w:?}");
            assert!(w.end >= w.start, "{w:?} ends before it starts");
            previous = w.start;
        }
        assert!(
            words[0].start < 1.0,
            "first word starts at {:.2}s — times look file-relative, not slice-local",
            words[0].start
        );
    }
}
