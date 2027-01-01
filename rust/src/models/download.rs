use anyhow::{Context, Result};
use std::ffi::OsString;
use std::fs;
use std::io::{self, Seek};
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::manifest::*;
use super::paths::*;
use super::progress::{reader_wanted, whole_file_total, InFlight, ProgressReader};
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
use super::staging::{stage_ane_kokoro_voices, stage_fluidaudio_kokoro_assets};
use crate::errors::{code_of, CodedError, ErrorCode, HintedError, FILE_A_BUG_HINT};
use crate::protocol::events;

/// Optional HuggingFace mirror base URL. Respects `KESHA_MODEL_MIRROR` (#121).
///
/// Empty string and unset both fall through to the default upstream. Trailing
/// slashes are stripped so callers can safely concat with URL paths.
pub fn model_mirror() -> Option<String> {
    match std::env::var("KESHA_MODEL_MIRROR") {
        Ok(s) => {
            let trimmed = s.trim().trim_end_matches('/');
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Err(_) => None,
    }
}

/// Rewrite a `huggingface.co` URL onto `KESHA_MODEL_MIRROR` if set. The HF
/// path hierarchy (`/<owner>/<repo>/resolve/<ref>/<file>`) is preserved
/// verbatim after the mirror base so operators can clone with `wget --mirror`
/// or plain `rsync`. URLs on other hosts (e.g. github.com release assets)
/// pass through unchanged — this env var only redirects model fetches.
pub fn apply_mirror(url: &str) -> String {
    if let Some(base) = model_mirror() {
        if let Some(path) = url.strip_prefix("https://huggingface.co") {
            return format!("{base}{path}");
        }
    }
    url.to_string()
}

/// Emit the "Model mirror active: <url>" banner so any user staring at a
/// fresh `kesha install` notices that downloads are flowing through
/// `KESHA_MODEL_MIRROR`. **Side effect**: writes a single line to stderr
/// on the first call per process, no-op thereafter. Idempotent via
/// `OnceLock` — repeated calls (test reruns inside one process) are safe.
///
/// Call this once at the start of the install handler in `main.rs` rather
/// than from each `download_*` function. Concentrating the side effect at
/// one boundary keeps `download_tts` and `download_vad`
/// behaviourally pure-from-the-caller — they return `Result<()>` and don't
/// hide a surprise stderr write behind it.
pub fn init_mirror_logging() {
    use std::sync::OnceLock;
    static LOGGED: OnceLock<()> = OnceLock::new();
    LOGGED.get_or_init(|| {
        if let Some(banner) = mirror_banner() {
            events::progress(None, banner);
        }
    });
}

fn mirror_banner() -> Option<String> {
    model_mirror().map(|base| format!("Model mirror active: {}", without_credentials(&base)))
}

/// An unescaped `/`, `?` or `#` in a password ends the host early, and only an `@` past the host tells.
/// The parser takes `user:password` of a URL without its host for a host and a port.
/// Such a URL is not shown: any guess at where the password ends prints a part of some password.
fn without_credentials(url: &str) -> String {
    let shown = || {
        let uri: ureq::http::Uri = url.parse().ok()?;
        let authority = uri.authority()?.as_str();
        let (_, past_host) = url.split_once(authority)?;
        if past_host.contains('@') {
            return None;
        }
        let address = authority.rsplit('@').next()?;
        if !is_host_and_port(address) {
            return None;
        }
        let path = uri.path().trim_end_matches('/');
        Some(format!("{}://{address}{path}", uri.scheme_str()?))
    };
    shown().unwrap_or_else(|| "<unclear URL, not shown>".to_string())
}

fn is_host_and_port(address: &str) -> bool {
    let (host, port) = match address.rsplit_once(':') {
        Some((host, port)) if !port.ends_with(']') => (host, Some(port)),
        _ => (address, None),
    };
    let ipv6 = host.strip_prefix('[').and_then(|h| h.strip_suffix(']'));
    let host_is_read = match ipv6 {
        Some(ip) => ip.parse::<std::net::Ipv6Addr>().is_ok(),
        None => {
            !host.is_empty()
                && host
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        }
    };
    let port_is_read =
        port.is_none_or(|p| p.bytes().all(|b| b.is_ascii_digit()) && p.parse::<u16>().is_ok());
    host_is_read && port_is_read
}

/// Static singleton avoids repeated `pthread_create`/teardown per install call.
fn download_pool() -> &'static rayon::ThreadPool {
    use std::sync::OnceLock;
    static POOL: OnceLock<rayon::ThreadPool> = OnceLock::new();
    POOL.get_or_init(|| {
        rayon::ThreadPoolBuilder::new()
            .num_threads(4)
            .thread_name(|i| format!("kesha-dl-{i}"))
            .build()
            .expect("download thread pool build failed")
    })
}

/// 4 concurrent downloads. Each file runs its own retry budget to completion, so
/// one file's transient 429 no longer cancels the three siblings mid-flight
/// (#724); the install then fails naming every file that exhausted its retries.
fn secondary_failure(path: &str, err: &anyhow::Error) -> events::Event<'static> {
    events::Event::warn(events::W_DOWNLOAD, format!("FAIL {path}: {err:#}"))
}

pub(super) fn parallel_download(
    cache: &Path,
    manifest: &[&ModelFile],
    no_cache: bool,
) -> Result<()> {
    in_parallel(manifest, |f| download_verified(cache, f, no_cache))
}

/// Brings the files already under `root` to this Engine's pins and fetches no others:
/// a release can pin new bytes at an old path, and the existence checks cannot tell.
/// A stale file stays until its replacement lands, or the next install would not retry it.
pub(super) fn refresh_present(root: &Path, files: &[ModelFile], no_cache: bool) -> Result<()> {
    in_parallel(&files.iter().collect::<Vec<_>>(), |f| {
        let target = join_rel(root, f.rel_path);
        if !target.exists() || verify_sha256(&target, f.sha256)? {
            return Ok(());
        }
        download_with_retries(&apply_mirror(f.url), f, &target, no_cache)?;
        events::progress(None, format!("OK  {}", f.rel_path));
        Ok(())
    })
}

fn in_parallel(
    manifest: &[&ModelFile],
    fetch: impl Fn(&ModelFile) -> Result<()> + Sync,
) -> Result<()> {
    use rayon::prelude::*;
    let mut failures: Vec<(&'static str, anyhow::Error)> = download_pool().install(|| {
        manifest
            .par_iter()
            .filter_map(|f| fetch(f).err().map(|e| (f.rel_path, e)))
            .collect()
    });
    if failures.is_empty() {
        return Ok(());
    }
    if failures.len() == 1 {
        return Err(failures.remove(0).1);
    }
    let summary = format!(
        "{} of {} model downloads failed: {}",
        failures.len(),
        manifest.len(),
        failures
            .iter()
            .map(|(path, _)| *path)
            .collect::<Vec<_>>()
            .join(", ")
    );
    // The returned chain can only carry one root cause, so the others are
    // reported here rather than dropped.
    for (path, err) in failures.iter().skip(1) {
        secondary_failure(path, err).emit();
    }
    Err(failures.remove(0).1.context(summary))
}

/// Download Cohere Transcribe 2.0 Nano (`kesha install --cohere`); only the `coreml` build runs it.
#[cfg(feature = "coreml")]
pub fn download_cohere(no_cache: bool) -> Result<()> {
    download_manifest(COHERE_FILES, no_cache)
}

/// Download GigaAM Multilingual v2 and the VAD model it needs above 30 s (`kesha install --gigaam`).
#[cfg(any(portable, darwin_native))]
pub fn download_gigaam(no_cache: bool) -> Result<()> {
    download_manifest(&[VAD_FILES, GIGAAM_FILES].concat(), no_cache)
}

/// Hash-verified parallel download of a static manifest into the cache dir.
fn download_manifest(files: &[ModelFile], no_cache: bool) -> Result<()> {
    let cache = cache_dir()?;
    let refs: Vec<&ModelFile> = files.iter().collect();
    parallel_download(&cache, &refs, no_cache)
}

/// Removes the 2.4 GB of fp32 encoder weights only engines before v2.11 load; best-effort.
#[cfg(not(feature = "coreml"))]
pub(super) fn remove_fp32_weights(cache: &Path) {
    let weights = join_rel(cache, "models/parakeet-tdt-v3/encoder-model.onnx.data");
    match fs::remove_file(&weights) {
        Ok(()) => events::progress(None, "Removed the unused fp32 ASR weights.".to_string()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => events::warn(
            events::W_GENERIC,
            format!("could not remove the unused {}: {e}", weights.display()),
        ),
    }
}

/// Download the Silero VAD ONNX. Opt-in via `kesha install --vad` (#128).
pub fn download_vad(no_cache: bool) -> Result<()> {
    download_manifest(VAD_FILES, no_cache)
}

/// Deletes the Russian model of engines before v2.11; a failure is a warning, never the end of the install.
#[cfg(feature = "tts")]
fn remove_vosk_model(cache: &Path) -> Option<events::Event<'static>> {
    remove_unused(&join_rel(cache, "models/vosk-ru"), "old Russian voice")
}

/// The speaker-label model of engines before v2.13, and what FluidAudio compiled from it.
const SPEAKER_MODEL_DIRS: [&str; 2] = [
    "models/diarize",
    "fluidaudio/fluidaudio-rs/SortformerCompiled",
];

pub(super) fn remove_speaker_model(cache: &Path) -> Vec<events::Event<'static>> {
    SPEAKER_MODEL_DIRS
        .iter()
        .filter_map(|dir| remove_unused(&join_rel(cache, dir), "unused speaker-label model"))
        .collect()
}

fn remove_unused(dir: &Path, what: &str) -> Option<events::Event<'static>> {
    match remove_dir(dir) {
        Ok(megabytes) => Some(events::Event::progress(
            None,
            format!("Removed the {what}, freed {:.1} MB.", megabytes?),
        )),
        Err(e) => Some(events::Event::warn(
            events::W_INSTALL,
            format!("could not remove the unused {}: {e}", dir.display()),
        )),
    }
}

/// The megabytes freed; `None` when there was no such directory.
fn remove_dir(dir: &Path) -> io::Result<Option<f64>> {
    let megabytes = dir_bytes(dir) as f64 / 1e6;
    match fs::remove_dir_all(dir) {
        Ok(()) => Ok(Some(megabytes)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn dir_bytes(dir: &Path) -> u64 {
    let entries = fs::read_dir(dir).into_iter().flatten().flatten();
    entries
        .filter_map(|entry| Some((entry.metadata().ok()?, entry.path())))
        .map(|(meta, path)| {
            if meta.is_dir() {
                dir_bytes(&path)
            } else {
                meta.len()
            }
        })
        .sum()
}

/// Download the TTS model files needed for `langs` only. Each file is streamed
/// to disk, then SHA256-verified, 4 concurrent (#178). An English-only install
/// skips the CharsiuG2P pack; a Russian-only install skips Kokoro entirely.
/// Empty `langs` is a no-op so the install handler can short-circuit a bare run.
#[cfg(feature = "tts")]
pub fn download_tts(langs: &[&str], no_cache: bool) -> Result<()> {
    if langs.is_empty() {
        return Ok(());
    }

    if langs.contains(&"ru") {
        if let Some(event) = remove_vosk_model(&cache_dir()?) {
            event.emit();
        }
    }

    #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
    {
        let cache = cache_dir()?;
        let mut manifest = kokoro_manifest_for(langs);
        if langs.contains(&"ru") {
            manifest.extend_from_slice(GIGAEDGE_RU_FILES);
        }
        let refs: Vec<&ModelFile> = manifest.iter().collect();
        parallel_download(&cache, &refs, no_cache)?;
    }

    // On the FluidAudio ANE Kokoro path everything lands in FluidAudio's own
    // caches: the model chain and its G2P assets so nothing downloads at first
    // synth (#823), plus the requested en/es/it/… voice catalog — including the
    // male `am_michael` default — so those resolve local-first instead of
    // 404ing against the ANE bundle (#475). Russian still lands under
    // KESHA_CACHE_DIR.
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    {
        if langs.contains(&"ru") {
            download_manifest(GIGAEDGE_RU_FILES, no_cache)?;
        }
        stage_fluidaudio_kokoro_assets(langs, no_cache)?;
        stage_ane_kokoro_voices(langs, no_cache)?;
    }

    Ok(())
}

/// Hash-verify on every path — cached hits short-circuit network; mismatch bails before
/// the bad file can reach inference (#174).
fn download_verified(cache: &Path, f: &ModelFile, no_cache: bool) -> Result<()> {
    let target = join_rel(cache, f.rel_path);
    if target.exists() {
        if verify_sha256(&target, f.sha256)? {
            if !no_cache {
                events::progress(None, format!("OK  {} (cached)", f.rel_path));
                return Ok(());
            }
            // no_cache over a valid file: keep it in place until a verified
            // replacement lands, so a failed refresh can't lose a working
            // install (Greptile P1 on #619).
        } else {
            // Corrupt/stale bytes: clear now so the existence-only cache
            // probes can't resurrect them even if this download fails (#174).
            let _ = fs::remove_file(&target);
        }
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| {
            cache_write_error(
                e,
                format!("create {}", parent.display()),
                parent,
                ErrorCode::Internal,
            )
        })?;
    }
    download_with_retries(&apply_mirror(f.url), f, &target, no_cache)?;
    events::progress(None, format!("OK  {}", f.rel_path));
    Ok(())
}

/// Re-issues the request while the failure looks like it might clear, backing
/// off between attempts. The verified write inside each attempt is unchanged:
/// retry covers the request, never the hash check (#174).
///
/// The budget counts attempts in a row that together staged less than `MIN_PROGRESS`
/// new bytes, so a link that keeps dropping but keeps delivering gets to the end.
fn download_with_retries(url: &str, f: &ModelFile, target: &Path, no_cache: bool) -> Result<()> {
    let mut staging = Staging::resumable(target, f.sha256);
    if let (true, Some(staging)) = (no_cache, &mut staging) {
        staging.discard();
    }
    let mut attempt: u32 = 1;
    loop {
        let outcome = download_attempt(url, f, target, &mut staging);
        let progressed = staging.as_mut().is_some_and(Staging::progressed);
        if progressed {
            attempt = 1;
        }
        match outcome {
            Ok(()) => return Ok(()),
            Err(fail) if attempt < fail.max_attempts => {
                let delay = backoff_delay(attempt, fail.retry_after, jitter_fraction());
                if !progressed {
                    attempt += 1;
                }
                events::progress(
                    None,
                    format!(
                        "retrying {} in {:.1}s (attempt {}/{}, {})",
                        f.rel_path,
                        delay.as_secs_f64(),
                        attempt,
                        fail.max_attempts,
                        fail.reason
                    ),
                );
                std::thread::sleep(delay);
            }
            Err(fail) => {
                if let Some(staging) = &staging {
                    staging.remove_unless_resumable();
                }
                return Err(fail
                    .err
                    .context(format!("{} failed after {attempt} attempt(s)", f.rel_path)));
            }
        }
    }
}

/// Attempts per file before the install gives up. Five spend roughly 15 s of
/// backoff on the default schedule — enough to ride out HuggingFace's anonymous
/// per-IP 429 window without leaving a dead download hanging for minutes (#724).
const MAX_DOWNLOAD_ATTEMPTS: u32 = 5;
const DNS_MAX_ATTEMPTS: u32 = 3;
/// New bytes that buy a fresh set of attempts. A link that delivers less in
/// `MAX_DOWNLOAD_ATTEMPTS` of them ends the download.
const MIN_PROGRESS: u64 = 1024 * 1024;
const RETRY_BASE_DELAY: Duration = Duration::from_secs(1);
const RETRY_MAX_DELAY: Duration = Duration::from_secs(30);
/// A server asking for more than this is asking for longer than a user will
/// wait at an install prompt; clamp rather than honour it literally.
const RETRY_AFTER_MAX: Duration = Duration::from_secs(60);

/// One request+stream attempt that failed. `max_attempts` is the total the
/// retry loop may spend on this kind of failure; 1 means fatal, which is what a
/// sha256 mismatch always is (#174).
struct AttemptFailure {
    err: anyhow::Error,
    reason: String,
    retry_after: Option<Duration>,
    max_attempts: u32,
}

fn model_download_error(message: String) -> anyhow::Error {
    anyhow::Error::new(CodedError {
        code: ErrorCode::ModelDownload,
        message,
    })
}

const HEADER_BUDGET: Duration = Duration::from_secs(10);
const BODY_STALL_BUDGET: Duration = Duration::from_secs(30);

/// The request policy every download attempt runs under. ureq ships no timeouts
/// at all, so without these a host that accepts the connection and then goes
/// quiet hangs the install forever.
///
/// `header_budget` is what bounds the wait for response headers, and it rides on
/// `timeout_send_request`: `RecvResponse` inherits `SendRequest`'s absolute
/// deadline and nothing else bounds it, so deleting that line would silently
/// unbound the header wait (#893).
///
/// `stall_budget` is a *rolling* window: `RecvBody` inherits only
/// `RecvResponse`, so leaving the latter unset re-arms the deadline on every
/// read and the body aborts on silence rather than on elapsed time. Setting
/// `timeout_recv_response` again would cap the whole body instead — ureq takes
/// the minimum — which is what put a 654MB artifact out of reach on a slow link
/// (#776, #893).
///
/// Status is inspected by the caller rather than raised by ureq so a 429's
/// `Retry-After` header survives into the backoff decision (#724). `identity`
/// because a `Range` addresses the encoded representation: mixing a decompressed
/// prefix with an encoded remainder would corrupt the assembly, and ureq strips
/// `content-encoding` after decoding so the response cannot be inspected for it
/// afterwards.
///
/// Both budgets are parameters so tests can drive the real policy at a scaled
/// deadline instead of waiting out the production one.
fn download_request(
    url: &str,
    header_budget: Duration,
    stall_budget: Duration,
) -> ureq::RequestBuilder<ureq::typestate::WithoutBody> {
    ureq::get(url)
        .config()
        .http_status_as_error(false)
        .accept_encoding("identity")
        .timeout_resolve(Some(header_budget))
        .timeout_connect(Some(header_budget))
        .timeout_send_request(Some(header_budget))
        .timeout_recv_body(Some(stall_budget))
        .build()
}

/// One GET plus its verified stream to disk. Every failure path reports whether
/// it is worth retrying; the caller owns the backoff.
///
/// The resolved URL rides in the error message (#275 D11): under
/// `KESHA_MODEL_MIRROR` the user otherwise cannot tell which host was contacted.
fn download_attempt(
    url: &str,
    f: &ModelFile,
    target: &Path,
    staging: &mut Option<Staging>,
) -> std::result::Result<(), AttemptFailure> {
    // Claim in-flight before announcing: the request below blocks on headers, and a
    // sibling must not report progress over this one (Greptile P1 on #681).
    let _in_flight = InFlight::new();
    events::progress(None, format!("GET {}", f.rel_path));

    // Whatever an earlier attempt or install managed to stage is the prefix this
    // one resumes from (#889).
    let staged = staging.as_ref().map_or(0, Staging::len);

    let shown = without_credentials(url);
    let mut request = download_request(url, HEADER_BUDGET, BODY_STALL_BUDGET);
    if staged > 0 {
        request = request.header("range", format!("bytes={staged}-"));
    }
    let response = match request.call() {
        Ok(response) => response,
        Err(e) => {
            let cause = match &e {
                // Its text repeats the URL, credentials included.
                ureq::Error::BadUri(_) => "bad uri".to_string(),
                e => e.to_string(),
            };
            return Err(AttemptFailure {
                err: model_download_error(format!("GET {shown} ({}): {cause}", f.rel_path)),
                reason: cause,
                retry_after: None,
                max_attempts: ureq_error_attempts(&e),
            });
        }
    };

    let status = response.status().as_u16();
    // The whole artifact is staged: a download that finished but never got renamed, or
    // bytes of something else.
    if let (416, 1.., Some(staging)) = (status, staged, staging.as_mut()) {
        let nothing = &mut io::empty();
        match write_verified(nothing, staging, target, f.rel_path, f.sha256, staged) {
            Ok(()) => return Ok(()),
            Err(err) if code_of(&err) != ErrorCode::CacheCorrupt => {
                return Err(stream_failure(err, false));
            }
            Err(_) => staging.discard(),
        }
        return Err(AttemptFailure {
            err: model_download_error(format!("GET {shown} ({}): HTTP {status}", f.rel_path)),
            reason: "stale partial discarded".to_string(),
            retry_after: None,
            max_attempts: MAX_DOWNLOAD_ATTEMPTS,
        });
    }
    if !response.status().is_success() {
        let retry_after = response
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .and_then(parse_retry_after);
        return Err(AttemptFailure {
            err: model_download_error(format!("GET {shown} ({}): HTTP {status}", f.rel_path)),
            reason: format!("HTTP {status}"),
            retry_after,
            max_attempts: if status_is_transient(status) {
                MAX_DOWNLOAD_ATTEMPTS
            } else {
                1
            },
        });
    }

    // A server is free to ignore `Range` and answer 200 with the whole body;
    // appending that onto a partial would corrupt the assembly.
    let resume = if status == 206 { staged } else { 0 };
    let staging = match staging {
        Some(staging) => staging,
        None => staging.insert(Staging::private(target).map_err(|err| stream_failure(err, false))?),
    };
    if resume == 0 {
        staging.discard();
    }

    // Not the raw header — that one reports the compressed size when decompression is active.
    let total = whole_file_total(resume, response.body().content_length());
    let mut reader = TrackedStream {
        inner: response.into_body().into_reader(),
        read_failed: false,
    };
    let streamed = if reader_wanted(total) {
        let mut reader = ProgressReader::new(&mut reader, resume..total, f.rel_path);
        write_verified(&mut reader, staging, target, f.rel_path, f.sha256, resume)
    } else {
        write_verified(&mut reader, staging, target, f.rel_path, f.sha256, resume)
    };
    streamed.map_err(|err| {
        // Only a stalled body leaves a prefix the next attempt can resume from;
        // a hash mismatch above all must not survive to be appended to (#174).
        if !reader.read_failed {
            staging.discard();
        }
        stream_failure(err, reader.read_failed)
    })
}

/// Classifies a failed `write_verified`. A truncated stream deserves another go;
/// a sha mismatch means the host is not serving the pinned bytes and no amount
/// of retrying heals that (#174); a local write failure — full disk, read-only
/// cache — would only re-GET multiple GB to fail the same way (grok P2 on #761).
fn stream_failure(err: anyhow::Error, read_failed: bool) -> AttemptFailure {
    let (reason, max_attempts) = match code_of(&err) {
        ErrorCode::CacheCorrupt => ("hash mismatch", 1),
        _ if read_failed => ("download interrupted", MAX_DOWNLOAD_ATTEMPTS),
        _ => ("cache write failed", 1),
    };
    AttemptFailure {
        err,
        reason: reason.to_string(),
        retry_after: None,
        max_attempts,
    }
}

/// `io::copy` reports a stalled stream and a failing disk identically, so the
/// reader records whose error it was.
struct TrackedStream<R> {
    inner: R,
    read_failed: bool,
}

impl<R: io::Read> io::Read for TrackedStream<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let read = self.inner.read(buf);
        self.read_failed |= read.is_err();
        read
    }
}

/// Statuses that a later attempt can plausibly resolve. Everything else — 403
/// from a private repo, 404 from a moved artifact — is fatal on the first try.
fn status_is_transient(status: u16) -> bool {
    status == 408 || status == 429 || (500..600).contains(&status)
}

/// A resolver blip should not kill an install, but a genuinely wrong host would
/// burn the whole schedule proving it, so DNS gets a shorter budget.
fn ureq_error_attempts(err: &ureq::Error) -> u32 {
    match err {
        ureq::Error::Timeout(_) | ureq::Error::Io(_) | ureq::Error::ConnectionFailed => {
            MAX_DOWNLOAD_ATTEMPTS
        }
        ureq::Error::HostNotFound => DNS_MAX_ATTEMPTS,
        _ => 1,
    }
}

/// `Retry-After` per RFC 9110, delay-seconds only. HuggingFace's 429s send that
/// form; an HTTP-date falls through to the backoff schedule rather than pull a
/// calendar into the download path.
fn parse_retry_after(raw: &str) -> Option<Duration> {
    raw.trim().parse::<u64>().ok().map(Duration::from_secs)
}

/// Exponential backoff with ±25% jitter, or the server's own `Retry-After`
/// where it gave one. Four rayon workers hit the same host together, so `jitter`
/// must be drawn independently per call — anything they can all read at the same
/// instant, a clock included, retries them in lockstep and re-triggers the rate
/// limit that caused the backoff (#724).
fn backoff_delay(attempt: u32, retry_after: Option<Duration>, jitter: f64) -> Duration {
    if let Some(after) = retry_after {
        return after.clamp(RETRY_BASE_DELAY, RETRY_AFTER_MAX);
    }
    let exponential = RETRY_BASE_DELAY.saturating_mul(1u32 << attempt.saturating_sub(1).min(10));
    exponential
        .min(RETRY_MAX_DELAY)
        .mul_f64(0.75 + 0.5 * jitter.clamp(0.0, 1.0))
}

/// A fresh fraction in `[0, 1)` per call, independent across calls and threads.
/// `RandomState` re-keys on every construction, so workers that back off within
/// the same microsecond still spread; a clock read cannot promise that (#724).
fn jitter_fraction() -> f64 {
    use std::hash::{BuildHasher, Hasher};
    let bits = std::collections::hash_map::RandomState::new()
        .build_hasher()
        .finish();
    (bits >> 11) as f64 / (1u64 << 53) as f64
}

/// Stream `reader` into `target` atomically: bytes land in `staging`, the hash is
/// checked over that whole assembled file, and only a verified file is renamed into
/// place. An interrupted or corrupt download therefore never leaves bytes at `target`
/// for the existence-only cache probes to resurrect later (#174), and a failure never
/// disturbs an existing `target` (a concurrent installer's verified rename, or the
/// pre-refresh copy under `--no-cache`). Whichever verified rename lands last wins.
///
/// The stream goes after the first `resume` staged bytes; whatever landed before a
/// failure stays staged, and the caller decides what becomes of it (#889).
pub(super) fn write_verified<R: io::Read>(
    reader: &mut R,
    staging: &Staging,
    target: &Path,
    rel_path: &str,
    expected_sha: &str,
    resume: u64,
) -> Result<()> {
    let dir = target.parent().unwrap_or(target);
    let mut file = &staging.file;
    file.set_len(resume)
        .and_then(|()| file.seek(io::SeekFrom::Start(resume)))
        .map_err(|e| {
            cache_write_error(
                e,
                format!("resume {}", staging.path.display()),
                dir,
                ErrorCode::Internal,
            )
        })?;
    io::copy(reader, &mut file).map_err(|e| {
        cache_write_error(
            e,
            format!("download {rel_path}"),
            dir,
            ErrorCode::ModelDownload,
        )
    })?;
    file.rewind()?;
    let actual = sha256_of(file)?;
    if !actual.eq_ignore_ascii_case(expected_sha) {
        return Err(anyhow::Error::new(HintedError {
            code: ErrorCode::CacheCorrupt,
            message: format!(
                "sha256 mismatch for {}: expected {} got {}",
                rel_path,
                expected_sha.get(..12).unwrap_or(expected_sha),
                actual.get(..12).unwrap_or(&actual)
            ),
            hint: format!(
                "re-run `kesha install --no-cache`; if KESHA_MODEL_MIRROR is set, check that \
                 the mirror serves the pinned file; if it persists, {FILE_A_BUG_HINT}"
            ),
        }));
    }
    #[cfg(any(darwin_native, all(test, unix)))]
    if let Some(event) = remove_compiled_copies(target) {
        event.emit();
    }
    // `fs::rename` replaces an existing destination on every supported
    // platform (POSIX rename; MoveFileExW + MOVEFILE_REPLACE_EXISTING on
    // Windows), so the pre-refresh copy survives until this single call.
    fs::rename(&staging.path, target).map_err(|e| {
        cache_write_error(
            e,
            format!("rename {}", target.display()),
            dir,
            ErrorCode::Internal,
        )
    })
}

/// Core ML never drops a compiled copy, and runs it in place of new weights beside an unchanged
/// `model.mil`. Runs before the file goes in, so an install that dies in between leaves none (#2002).
#[cfg(any(darwin_native, all(test, unix)))]
fn remove_compiled_copies(installed: &Path) -> Option<events::Event<'static>> {
    static WARNED: std::sync::Mutex<bool> = std::sync::Mutex::new(false);
    let mut parts = installed.ancestors();
    if !parts.any(|dir| dir.extension().is_some_and(|x| x == "mlmodelc")) {
        return None;
    }
    // macOS names the directory after the executable.
    let exe = std::env::current_exe().ok()?;
    let dir = dirs::cache_dir()?
        .join(exe.file_name()?)
        .join("com.apple.e5rt.e5bundlecache");
    // Held over the removal: files install in parallel, and each would report the same cache.
    let mut warned = WARNED.lock().unwrap_or_else(|e| e.into_inner());
    match remove_dir(&dir) {
        Ok(megabytes) => Some(events::Event::progress(
            None,
            format!("Removed the copies macOS made of the speech models, freed {:.1} MB; it makes new ones on first use.", megabytes?),
        )),
        Err(_) if *warned => None,
        Err(e) => {
            *warned = true;
            Some(events::Event::warn(
                events::W_INSTALL,
                format!("could not remove {}: {e}; a replaced model may go on running in its old version until you delete that folder", dir.display()),
            ))
        }
    }
}

/// The file a download fills before it is verified. Only the process that has it
/// open may write, rename or remove it.
pub(super) struct Staging {
    path: PathBuf,
    file: fs::File,
    /// Stays when a server that ignores `Range` starts the file over, or such an install never ends.
    best: u64,
    /// `best` without what an earlier install left: a partial that install spoiled may be fetched anew once.
    fetched: u64,
    resumable: bool,
}

impl Staging {
    /// The partial every install of these pinned bytes shares, with whatever an
    /// earlier one left in it. `None` while another process holds it, or where the
    /// file system cannot say.
    fn resumable(target: &Path, sha256: &str) -> Option<Self> {
        let path = resumable_path(target, sha256);
        let file = claim(&path)?;
        Some(Self {
            best: file.metadata().ok()?.len(),
            fetched: 0,
            file,
            path,
            resumable: true,
        })
    }

    /// An empty partial under this process's own name, which no other install looks for.
    pub(super) fn private(target: &Path) -> Result<Self> {
        let path = staging_path(target);
        let file = fs::File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(true)
            .open(&path)
            .map_err(|e| {
                cache_write_error(
                    e,
                    format!("create {}", path.display()),
                    target.parent().unwrap_or(target),
                    ErrorCode::Internal,
                )
            })?;
        // Advisory on Unix only: a lock on Windows would keep others from reading the installed file.
        #[cfg(unix)]
        let _ = file.try_lock();
        Ok(Self {
            path,
            file,
            best: 0,
            fetched: 0,
            resumable: false,
        })
    }

    fn len(&self) -> u64 {
        self.file.metadata().map_or(0, |m| m.len())
    }

    fn discard(&mut self) {
        let _ = self.file.set_len(0);
        self.best = self.fetched;
    }

    /// Whether the file grew by `MIN_PROGRESS` since this last said so.
    fn progressed(&mut self) -> bool {
        let len = self.len();
        let progressed = len >= self.best + MIN_PROGRESS;
        if progressed {
            self.fetched += len - self.best;
            self.best = len;
        }
        progressed
    }

    fn remove_unless_resumable(&self) {
        if !self.resumable || self.len() == 0 {
            let _ = fs::remove_file(&self.path);
        }
    }
}

/// Opens `path` for this process alone; the system lets go of it when the process
/// dies, however it dies.
#[cfg(unix)]
fn claim(path: &Path) -> Option<fs::File> {
    let file = fs::File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .ok()?;
    hold(file, path)
}

/// Between the open and the lock the last holder may have renamed the file into place, so
/// the lock counts only while `path` still names what was locked.
#[cfg(unix)]
fn hold(file: fs::File, path: &Path) -> Option<fs::File> {
    use std::os::unix::fs::MetadataExt;
    file.try_lock().ok()?;
    let (held, named) = (file.metadata().ok()?, fs::metadata(path).ok()?);
    ((held.dev(), held.ino()) == (named.dev(), named.ino())).then_some(file)
}

/// Not `File::try_lock`: std cannot tell on Windows whether `path` still names the
/// locked file, and an exclusive open leaves no gap in which it could change.
#[cfg(windows)]
fn claim(path: &Path) -> Option<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    // The holder's own rename opens the file for DELETE, and once it is in place another install reads it.
    const FILE_SHARE_READ_DELETE: u32 = 1 | 4;
    fs::File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(FILE_SHARE_READ_DELETE)
        .open(path)
        .ok()
}

/// A disk that refuses a model file is the user's to fix, not a download to retry: a full disk is
/// `E_INTERNAL` and an unwritable directory `E_INVALID_ARG`, as the CLI codes the engine binary.
fn cache_write_error(
    err: io::Error,
    action: String,
    dir: &Path,
    otherwise: ErrorCode,
) -> anyhow::Error {
    let (code, fix) = match err.kind() {
        io::ErrorKind::StorageFull => (
            ErrorCode::Internal,
            format!(
                "free space on the disk that holds {}, then re-run `kesha install`",
                dir.display()
            ),
        ),
        io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem => (
            ErrorCode::InvalidArg,
            // FluidAudio's own caches ignore KESHA_CACHE_DIR, so only offer it where it moves the write (#953).
            if cache_dir().is_ok_and(|cache| dir.starts_with(cache)) {
                format!(
                    "make {} writable or set KESHA_CACHE_DIR to a writable directory, then re-run `kesha install`",
                    dir.display()
                )
            } else {
                format!(
                    "make {} writable, then re-run `kesha install`",
                    dir.display()
                )
            },
        ),
        _ => {
            return anyhow::Error::new(CodedError {
                code: otherwise,
                message: format!("{action}: {err}"),
            })
        }
    };
    anyhow::Error::new(HintedError {
        code,
        message: format!("{action}: {err}"),
        hint: fix,
    })
}

pub(super) fn staging_path(target: &Path) -> PathBuf {
    part_path(target, &std::process::id().to_string())
}

/// Named after the pinned hash, so a partial of other bytes is never resumed.
fn resumable_path(target: &Path, sha256: &str) -> PathBuf {
    part_path(target, sha256.get(..16).unwrap_or(sha256))
}

fn part_path(target: &Path, suffix: &str) -> PathBuf {
    let mut name = target.file_name().map(OsString::from).unwrap_or_default();
    name.push(format!(".part.{suffix}"));
    target.with_file_name(name)
}

pub(super) fn verify_sha256(path: &Path, expected: &str) -> Result<bool> {
    Ok(compute_sha256(path)?.eq_ignore_ascii_case(expected))
}

fn compute_sha256(path: &Path) -> Result<String> {
    sha256_of(&fs::File::open(path).with_context(|| format!("open {}", path.display()))?)
}

/// SHA-256 of what `file` holds from its cursor on, lowercase hex (#275 D5).
/// 64 KiB BufReader avoids syscall-bound hashing on large model files.
fn sha256_of(file: &fs::File) -> Result<String> {
    use sha2::{Digest, Sha256};
    let mut reader = std::io::BufReader::with_capacity(65_536, file);
    // sha2 0.11 dropped its io::Write impl.
    struct HashWriter(Sha256);
    impl io::Write for HashWriter {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.update(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let mut hasher = HashWriter(Sha256::new());
    io::copy(&mut reader, &mut hasher)?;
    Ok(lower_hex(&hasher.0.finalize()))
}

fn lower_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Age threshold for orphaned download staging. A SIGKILLed download leaves
/// its `<name>.part.*` behind (#619); a live concurrent installer's staging
/// keeps a fresh mtime while `io::copy` streams into it, and a claimed one is
/// skipped at any age: an install that resumes an old partial has yet to touch it.
/// The 24 h threshold makes a stalled-but-alive download (no bytes for a full
/// day, process still up) practically impossible to misclassify while still
/// clearing true orphans on the next install. Unix-only: Windows
/// keeps last-write time stale while a handle is open and permits unlinking
/// open files, so an in-flight multi-hour download could be swept there.
#[cfg(unix)]
const STALE_STAGING_SECS: u64 = 24 * 60 * 60;

#[cfg(unix)]
pub(super) fn cleanup_orphan_staging(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            cleanup_orphan_staging(&path);
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.contains(".part.") {
            continue;
        }
        // Held until the removal below. The age is read after it, so a file that took
        // this name in between is seen as the fresh one it is.
        let file = fs::File::open(&path);
        let unclaimed = file
            .as_ref()
            .is_ok_and(|f| !matches!(f.try_lock(), Err(fs::TryLockError::WouldBlock)));
        let stale = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age.as_secs() > STALE_STAGING_SECS);
        if stale && unclaimed {
            events::progress(
                None,
                format!("Cleaning up orphaned download staging: {name}"),
            );
            let _ = fs::remove_file(&path);
        }
    }
}

#[cfg(test)]
mod speaker_model_tests {
    use super::*;

    fn removal_events(cache: &Path) -> Vec<serde_json::Value> {
        remove_speaker_model(cache)
            .iter()
            .map(|event| serde_json::from_str(&event.render()).unwrap())
            .collect()
    }

    #[test]
    fn the_removal_reports_the_freed_size_of_each_directory_once() {
        let tmp = tempfile::tempdir().unwrap();
        let package = tmp.path().join("models/diarize/nested");
        let compiled = tmp
            .path()
            .join("fluidaudio/fluidaudio-rs/SortformerCompiled");
        fs::create_dir_all(&package).unwrap();
        fs::create_dir_all(&compiled).unwrap();
        fs::write(package.join("weights.bin"), vec![0; 1_500_000]).unwrap();
        fs::write(compiled.join("model.bin"), vec![0; 300_000]).unwrap();

        let events = removal_events(tmp.path());

        assert_eq!(
            events,
            [
                serde_json::json!({
                    "kind": "progress",
                    "message": "Removed the unused speaker-label model, freed 1.5 MB."
                }),
                serde_json::json!({
                    "kind": "progress",
                    "message": "Removed the unused speaker-label model, freed 0.3 MB."
                }),
            ]
        );
        assert_eq!(removal_events(tmp.path()), Vec::<serde_json::Value>::new());
    }
}

#[cfg(test)]
mod mirror_tests {
    use super::*;
    use crate::util::test_env::EnvGuard;

    #[test]
    fn unset_env_falls_through_to_upstream() {
        let _lock = crate::util::test_env::lock();

        {
            let _g = EnvGuard::unset(&_lock, "KESHA_MODEL_MIRROR");
            assert_eq!(model_mirror(), None);
            assert_eq!(
                apply_mirror("https://huggingface.co/foo/bar/resolve/main/file.onnx"),
                "https://huggingface.co/foo/bar/resolve/main/file.onnx"
            );
        }
        {
            let _g = EnvGuard::set(&_lock, "KESHA_MODEL_MIRROR", "");
            assert_eq!(model_mirror(), None);
            assert_eq!(
                apply_mirror("https://huggingface.co/foo/bar/resolve/main/file.onnx"),
                "https://huggingface.co/foo/bar/resolve/main/file.onnx"
            );
        }
        {
            let _g = EnvGuard::set(&_lock, "KESHA_MODEL_MIRROR", "   ");
            assert_eq!(model_mirror(), None);
        }
    }

    #[test]
    fn rewrites_hf_url_onto_mirror_base_preserving_path() {
        let _lock = crate::util::test_env::lock();
        let _g = EnvGuard::set(
            &_lock,
            "KESHA_MODEL_MIRROR",
            "https://mirror.example.com/kesha",
        );
        assert_eq!(
            apply_mirror("https://huggingface.co/foo/bar/resolve/main/file.onnx"),
            "https://mirror.example.com/kesha/foo/bar/resolve/main/file.onnx"
        );
    }

    #[test]
    fn strips_trailing_slash_from_mirror_base() {
        let _lock = crate::util::test_env::lock();
        let _g = EnvGuard::set(
            &_lock,
            "KESHA_MODEL_MIRROR",
            "https://mirror.example.com/kesha/",
        );
        assert_eq!(
            apply_mirror("https://huggingface.co/x/y/resolve/main/z.bin"),
            "https://mirror.example.com/kesha/x/y/resolve/main/z.bin"
        );
    }

    #[test]
    fn non_hf_urls_pass_through_unchanged() {
        // github.com release assets (engine binary + text-lang sidecar) must
        // NOT be redirected — KESHA_MODEL_MIRROR only covers model files.
        let _lock = crate::util::test_env::lock();
        let _g = EnvGuard::set(&_lock, "KESHA_MODEL_MIRROR", "https://mirror.example.com");
        let url = "https://github.com/drakulavich/kesha-voice-kit/releases/download/v1.3.0/kesha-engine-darwin-arm64";
        assert_eq!(apply_mirror(url), url);
    }

    #[test]
    fn the_banner_names_the_mirror_without_its_credentials() {
        let _lock = crate::util::test_env::lock();
        for (mirror, shown) in [
            (
                "https://mirror.example.com/models",
                "https://mirror.example.com/models",
            ),
            (
                "https://user:pass@mirror.example.com:8443/models",
                "https://mirror.example.com:8443/models",
            ),
            (
                "https://token@mirror.example.com",
                "https://mirror.example.com",
            ),
            (
                "https://mirror.example.com/models?sig=abc",
                "https://mirror.example.com/models",
            ),
            (
                "https://mirror.example.com/models?sig=a@bc",
                "<unclear URL, not shown>",
            ),
            (
                "https://to/ken@mirror.example.com/models",
                "<unclear URL, not shown>",
            ),
            (
                "https://to?ken/@mirror.example.com/models",
                "<unclear URL, not shown>",
            ),
            (
                "https://mirror.example.com/npm/@kesha/models",
                "<unclear URL, not shown>",
            ),
            (
                "https://user:p@ss@mirror.example.com:8443/models",
                "https://mirror.example.com:8443/models",
            ),
            (
                "https://mirror.example.com/models#secret",
                "https://mirror.example.com/models",
            ),
            (
                "https://user:pass@[::1]:8443/models",
                "https://[::1]:8443/models",
            ),
            (
                "https://user:p/a?s#s@mirror.example.com/models",
                "<unclear URL, not shown>",
            ),
            (
                "user:pass@mirror.example.com/models?next=https://example.com",
                "<unclear URL, not shown>",
            ),
            ("https://user:s3cret", "<unclear URL, not shown>"),
            ("https://user:123456", "<unclear URL, not shown>"),
            ("https://user:[s3cret]", "<unclear URL, not shown>"),
            ("https://user:+8080", "<unclear URL, not shown>"),
            ("https://:8080/models", "<unclear URL, not shown>"),
            ("https://[::1]/models", "https://[::1]/models"),
        ] {
            let _g = EnvGuard::set(&_lock, "KESHA_MODEL_MIRROR", mirror);
            assert_eq!(
                mirror_banner(),
                Some(format!("Model mirror active: {shown}")),
                "{mirror}"
            );
        }
    }
}

#[cfg(all(test, feature = "tts"))]
mod tts_tests {
    use super::*;
    use crate::util::test_env::{self, EnvGuard};
    use std::io::{BufRead, BufReader, Write};
    use std::sync::mpsc;

    fn stage_vosk(cache: &Path) -> PathBuf {
        let dir = cache.join("models").join("vosk-ru");
        fs::create_dir_all(dir.join("bert")).unwrap();
        fs::write(dir.join("model.onnx"), vec![0; 1_200_000]).unwrap();
        fs::write(dir.join("bert").join("model.onnx"), vec![0; 300_000]).unwrap();
        dir
    }

    /// A mirror that answers 404 and reports for each request whether `watched` was there.
    fn empty_mirror(watched: PathBuf) -> (String, mpsc::Receiver<bool>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (seen, requests) = mpsc::channel();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let head = BufReader::new(&stream).lines();
                head.map_while(std::result::Result::ok)
                    .take_while(|line| !line.is_empty())
                    .for_each(drop);
                let _ = seen.send(watched.exists());
                let _ = stream.write_all(
                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                );
            }
        });
        (base, requests)
    }

    /// Runs `download_tts` against the empty mirror and returns what each request saw.
    fn download_from_empty_mirror(cache: &Path, lang: &str, watched: PathBuf) -> Vec<bool> {
        let lock = test_env::lock();
        let (base, requests) = empty_mirror(watched);
        let _mirror = EnvGuard::set(&lock, "KESHA_MODEL_MIRROR", &base);
        let _cache = EnvGuard::set(&lock, "KESHA_CACHE_DIR", cache.to_str().unwrap());
        assert!(download_tts(&[lang], false).is_err());
        requests.try_iter().collect()
    }

    #[test]
    fn the_vosk_model_is_gone_before_the_russian_voice_is_requested() {
        let tmp = tempfile::tempdir().unwrap();
        let vosk = stage_vosk(tmp.path());
        let other = tmp.path().join("models").join("silero-vad");
        fs::create_dir_all(&other).unwrap();

        let vosk_seen = download_from_empty_mirror(tmp.path(), "ru", vosk.clone());

        assert_eq!(vosk_seen.first(), Some(&false));
        assert!(!vosk_seen.contains(&true));
        assert!(!vosk.exists());
        assert!(other.exists());
    }

    #[test]
    fn a_request_without_russian_keeps_the_vosk_model() {
        let tmp = tempfile::tempdir().unwrap();
        let vosk = stage_vosk(tmp.path());

        let vosk_seen = download_from_empty_mirror(tmp.path(), "en", vosk.clone());

        assert_eq!(vosk_seen.first(), Some(&true));
        assert!(vosk.join("bert").join("model.onnx").exists());
    }

    #[test]
    fn the_removal_reports_the_freed_size_once() {
        let tmp = tempfile::tempdir().unwrap();
        stage_vosk(tmp.path());

        let event = remove_vosk_model(tmp.path()).unwrap().render();
        let event: serde_json::Value = serde_json::from_str(&event).unwrap();

        assert_eq!(event["kind"], "progress");
        assert_eq!(
            event["message"],
            "Removed the old Russian voice, freed 1.5 MB."
        );
        assert!(remove_vosk_model(tmp.path()).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn a_vosk_model_that_cannot_be_deleted_is_a_warning_and_the_download_goes_on() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let bert = stage_vosk(tmp.path()).join("bert");
        fs::set_permissions(&bert, fs::Permissions::from_mode(0o555)).unwrap();

        let event = remove_vosk_model(tmp.path()).unwrap().render();
        let requests = download_from_empty_mirror(tmp.path(), "ru", bert.clone());
        fs::set_permissions(&bert, fs::Permissions::from_mode(0o755)).unwrap();

        let event: serde_json::Value = serde_json::from_str(&event).unwrap();
        assert_eq!(event["kind"], "warn");
        assert_eq!(event["code"], "W_INSTALL");
        assert!(
            event["message"].as_str().unwrap().contains("vosk-ru"),
            "{event}"
        );
        assert_eq!(requests.first(), Some(&true));
    }

    #[test]
    fn download_tts_empty_langs_is_noop() {
        assert!(download_tts(&[], false).is_ok());
    }
}

#[cfg(all(test, any(portable, darwin_native)))]
mod gigaam_tests {
    use super::*;
    use crate::util::test_env::{self, EnvGuard};
    use std::io::{BufRead, BufReader, Write};

    /// A mirror that answers 404 and reports every path asked for.
    fn broken_mirror() -> (String, std::sync::mpsc::Receiver<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (seen, requests) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let head: Vec<String> = BufReader::new(&stream)
                    .lines()
                    .map_while(std::result::Result::ok)
                    .take_while(|line| !line.is_empty())
                    .collect();
                let _ = seen.send(head[0].split(' ').nth(1).unwrap().to_owned());
                let _ = stream.write_all(
                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                );
            }
        });
        (base, requests)
    }

    #[cfg(portable)]
    const ASKED: &[&str] = &[
        "gigaam_v4.onnx",
        "multilingual_v2_rnnt_e2e_decoder.int8.onnx",
        "multilingual_v2_rnnt_e2e_joint.int8.onnx",
        "multilingual_v2_rnnt_e2e_vocab.txt",
        "multilingual_v2_rnnt_encoder.int8.onnx",
        "silero_vad.onnx",
    ];

    #[cfg(darwin_native)]
    const ASKED: &[&str] = &[
        "gigaam_v4.onnx",
        "languages.f32",
        "multilingual_v2_rnnt_e2e_decoder.int8.onnx",
        "multilingual_v2_rnnt_e2e_joint.int8.onnx",
        "multilingual_v2_rnnt_e2e_vocab.txt",
        "silero_vad.onnx",
        "stage-00.mlmodelc/analytics/coremldata.bin",
        "stage-00.mlmodelc/coremldata.bin",
        "stage-00.mlmodelc/model.mil",
        "stage-00.mlmodelc/weights/weight.bin",
        "stage-01.mlmodelc/analytics/coremldata.bin",
        "stage-01.mlmodelc/coremldata.bin",
        "stage-01.mlmodelc/model.mil",
        "stage-01.mlmodelc/weights/weight.bin",
        "stage-02.mlmodelc/analytics/coremldata.bin",
        "stage-02.mlmodelc/coremldata.bin",
        "stage-02.mlmodelc/model.mil",
        "stage-02.mlmodelc/weights/weight.bin",
        "stage-03.mlmodelc/analytics/coremldata.bin",
        "stage-03.mlmodelc/coremldata.bin",
        "stage-03.mlmodelc/model.mil",
        "stage-03.mlmodelc/weights/weight.bin",
        "stage-04.mlmodelc/analytics/coremldata.bin",
        "stage-04.mlmodelc/coremldata.bin",
        "stage-04.mlmodelc/model.mil",
        "stage-04.mlmodelc/weights/weight.bin",
    ];

    #[test]
    fn install_gigaam_asks_for_its_files_and_the_vad_model_and_a_failure_leaves_it_missing() {
        let cache = tempfile::tempdir().unwrap();
        let lock = test_env::lock();
        let (base, requests) = broken_mirror();
        let _mirror = EnvGuard::set(&lock, "KESHA_MODEL_MIRROR", &base);
        let _cache = EnvGuard::set(&lock, "KESHA_CACHE_DIR", cache.path().to_str().unwrap());

        let failed = download_gigaam(false).is_err();

        let mut asked: Vec<String> = requests
            .try_iter()
            .map(|path| {
                let (_, rev_and_file) = path.split_once("/resolve/").unwrap();
                rev_and_file.split_once('/').unwrap().1.to_owned()
            })
            .collect();
        asked.sort();
        assert_eq!(asked, ASKED);
        assert!(failed);
        assert!(!gigaam_installed());
    }
}

#[cfg(test)]
mod characterization_tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    #[cfg(unix)]
    #[test]
    fn orphan_staging_sweep_removes_only_what_passed_the_24h_threshold() -> Result<()> {
        let dir = std::env::temp_dir().join(format!(
            "kesha-part-gc-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
        ));
        fs::create_dir_all(dir.join("models"))?;
        let stale = dir.join("models/encoder.onnx.part.12345");
        let at_threshold = dir.join("models/joint.onnx.part.4242");
        let fresh = dir.join("models/decoder.onnx.part.999");
        let finished = dir.join("models/encoder.onnx");
        let resumable = dir.join("models/encoder.onnx.part.0123456789abcdef");
        let resumed = dir.join("models/joint.onnx.part.fedcba9876543210");
        let private = Staging::private(&dir.join("models/vocab.txt"))?;
        for p in [
            &stale,
            &at_threshold,
            &fresh,
            &finished,
            &resumable,
            &resumed,
        ] {
            fs::write(p, b"bytes")?;
        }
        let _in_use = claim(&resumed).expect("nobody else holds it");
        let now = std::time::SystemTime::now();
        for (path, age) in [
            (&stale, STALE_STAGING_SECS + 60),
            (&resumable, STALE_STAGING_SECS + 60),
            (&resumed, STALE_STAGING_SECS + 60),
            (&private.path, STALE_STAGING_SECS + 60),
            (&at_threshold, STALE_STAGING_SECS),
        ] {
            fs::File::options().write(true).open(path)?.set_times(
                fs::FileTimes::new().set_modified(now - std::time::Duration::from_secs(age)),
            )?;
        }

        cleanup_orphan_staging(&dir);

        assert!(!stale.exists(), "stale staging must be swept");
        assert!(!resumable.exists(), "a partial nobody resumed is swept too");
        assert!(resumed.exists(), "an install has just picked this one up");
        assert!(private.path.exists(), "an install still holds this one");
        private.remove_unless_resumable();
        assert!(
            !private.path.exists(),
            "a private partial goes with its install"
        );
        assert!(
            at_threshold.exists(),
            "24h is the boundary a download must pass, not reach"
        );
        assert!(fresh.exists(), "a live installer's fresh staging survives");
        assert!(finished.exists(), "real model files are never touched");
        let _ = fs::remove_dir_all(&dir);
        Ok(())
    }

    #[test]
    fn is_cached_resolves_against_the_active_cache_root() {
        let _lock = crate::util::test_env::lock();
        let tmp = tempfile::tempdir().unwrap();
        let _guard = crate::util::test_env::EnvGuard::set(
            &_lock,
            "KESHA_CACHE_DIR",
            tmp.path().to_str().expect("utf-8 temp path"),
        );

        assert!(!is_cached(ModelKind::LangId), "empty cache is not cached");

        let dir = tmp.path().join(ModelKind::LangId.subdir());
        fs::create_dir_all(&dir).unwrap();
        for f in LANG_ID_FILES {
            let name = std::path::Path::new(f.rel_path).file_name().unwrap();
            fs::write(dir.join(name), b"dummy").unwrap();
        }
        assert!(is_cached(ModelKind::LangId), "staged cache is cached");
    }

    /// `Repo.folderName` strips the `-coreml` suffix, and a `…-v3-coreml` sibling
    /// exists on disk. Keying on it would report a healthy install as missing ASR.
    #[test]
    #[cfg(feature = "coreml")]
    fn fluidaudio_asr_dir_is_the_directory_fluidaudio_loads_from() {
        let dir = legacy_fluidaudio_asr_dir().unwrap();
        assert!(dir.ends_with("parakeet-tdt-0.6b-v3"), "{dir:?}");
        assert!(
            dir.to_string_lossy()
                .contains("Library/Application Support/FluidAudio/Models"),
            "{dir:?} is not FluidAudio's ASR root"
        );
    }

    /// A machine with nothing staged yet gets one tree: the injected root and the directory
    /// we report must be the same decision, or `kesha install` stages voice packs into a
    /// directory FluidAudio never reads and re-fetches the bundle anyway (#688).
    #[test]
    fn a_missing_bundle_lands_under_the_kesha_cache() {
        let _lock = crate::util::test_env::lock();
        let tmp = tempfile::tempdir().unwrap();
        let _guard = crate::util::test_env::EnvGuard::set(
            &_lock,
            "KESHA_CACHE_DIR",
            tmp.path().to_str().expect("utf-8 temp path"),
        );

        let legacy = PathBuf::from("/nonexistent/FluidAudio/Models/parakeet-tdt-0.6b-v3");
        let at = fluidaudio_location(&legacy, false, "parakeet-tdt-0.6b-v3").unwrap();

        let root = at
            .root
            .as_ref()
            .expect("a missing bundle must inject a root");
        assert_eq!(root, &tmp.path().join("fluidaudio"));
        assert_eq!(
            at.dir,
            root.join("parakeet-tdt-0.6b-v3"),
            "the reported directory must be where the injected root puts it"
        );
    }

    /// The whole point of the read-fallback: an existing install holds ~2 GB under
    /// FluidAudio's own defaults, and injecting a root would re-download all of it (#688).
    #[test]
    fn an_existing_bundle_stays_put_and_injects_no_root() {
        let _lock = crate::util::test_env::lock();
        let tmp = tempfile::tempdir().unwrap();
        let _guard = crate::util::test_env::EnvGuard::set(
            &_lock,
            "KESHA_CACHE_DIR",
            tmp.path().to_str().expect("utf-8 temp path"),
        );

        let legacy = PathBuf::from("/somewhere/FluidAudio/Models/parakeet-tdt-0.6b-v3");
        let at = fluidaudio_location(&legacy, true, "parakeet-tdt-0.6b-v3").unwrap();

        assert_eq!(at.dir, legacy);
        assert!(
            at.root.is_none(),
            "a usable legacy bundle must keep FluidAudio's defaults rather than relocate"
        );
    }

    /// Every subsystem appends its own repo folder to the same base, so they end up as
    /// siblings under one root rather than three home-directory trees.
    #[test]
    fn subsystems_share_one_root_as_siblings() {
        let _lock = crate::util::test_env::lock();
        let tmp = tempfile::tempdir().unwrap();
        let _guard = crate::util::test_env::EnvGuard::set(
            &_lock,
            "KESHA_CACHE_DIR",
            tmp.path().to_str().expect("utf-8 temp path"),
        );

        let missing = PathBuf::from("/nonexistent");
        let asr = fluidaudio_location(&missing, false, "parakeet-tdt-0.6b-v3").unwrap();
        let kokoro = fluidaudio_location(&missing, false, "kokoro-82m-coreml").unwrap();

        assert_eq!(asr.root, kokoro.root);
        assert_eq!(asr.dir.parent(), kokoro.dir.parent());
    }

    /// The transition the notice exists for: a pin bump changes the required model set, the
    /// probe rejects a bundle that still holds ~461 MB, and nothing ever reads it again. It
    /// was silent before #688, so the bytes stranded with nothing pointing at them.
    #[test]
    fn a_rejected_legacy_bundle_that_still_holds_files_names_itself() {
        let tmp = tempfile::tempdir().unwrap();
        let legacy = tmp.path().join("parakeet-tdt-0.6b-v3");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("Encoder.mlmodelc"), b"x").unwrap();

        let notice = stale_legacy_notice(&legacy, false, &AtomicBool::new(false))
            .expect("a bundle the probe rejected but that still holds files must be announced");

        assert!(
            notice.contains(&legacy.display().to_string()),
            "the notice must name the directory to delete: {notice}"
        );
        assert_eq!(
            notice.lines().count(),
            1,
            "one line, not a paragraph: {notice}"
        );
    }

    /// The common case is a machine that never had a legacy bundle, and a warning there would
    /// greet every first-run user with a path they have never seen.
    #[test]
    fn a_missing_legacy_directory_is_silent() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(
            stale_legacy_notice(&tmp.path().join("absent"), false, &AtomicBool::new(false))
                .is_none()
        );
    }

    /// An empty directory strands no bytes, so there is nothing to tell anyone to delete.
    #[test]
    fn an_empty_legacy_directory_is_silent() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(stale_legacy_notice(tmp.path(), false, &AtomicBool::new(false)).is_none());
    }

    /// A bundle that still passes its probe is the one being read — announcing it as
    /// abandoned would invite a healthy install to delete the models it is using.
    #[test]
    fn a_legacy_bundle_still_in_use_is_silent() {
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("Encoder.mlmodelc"), b"x").unwrap();
        assert!(stale_legacy_notice(tmp.path(), true, &AtomicBool::new(false)).is_none());
    }

    /// The location is resolved per bridge construction, not once — five sites do it, and a
    /// single `kesha transcribe` reaches more than one.
    #[test]
    fn the_notice_is_emitted_once_per_process() {
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("Encoder.mlmodelc"), b"x").unwrap();
        let latched = AtomicBool::new(false);

        assert!(stale_legacy_notice(tmp.path(), false, &latched).is_some());
        assert!(
            stale_legacy_notice(tmp.path(), false, &latched).is_none(),
            "a second resolution must stay quiet"
        );
    }

    /// An interrupted FluidAudio fetch leaves the directory present but partial.
    /// Treating that as cached lets preflight pass and the backend finish the
    /// download mid-transcribe, violating the no-auto-download rule (#684).
    #[test]
    #[cfg(feature = "coreml")]
    fn fluidaudio_asr_readiness_requires_the_whole_bundle() {
        let dir = std::env::temp_dir().join(format!("kesha-fluid-asr-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        assert!(
            !fluidaudio_asr_ready_in(&dir),
            "empty dir must not be ready"
        );

        fs::write(dir.join("Encoder_v2.mlmodelc"), b"x").unwrap();
        assert!(
            !fluidaudio_asr_ready_in(&dir),
            "encoder alone must not be ready"
        );

        for f in FLUID_ASR_REQUIRED {
            fs::write(dir.join(f), b"x").unwrap();
        }
        assert!(
            fluidaudio_asr_ready_in(&dir),
            "complete bundle must be ready"
        );

        // The bridge loads int8-v2 (#1705), so a bundle with only another encoder build is
        // unusable: calling it ready would let FluidAudio fetch Encoder_v2 mid-transcribe.
        fs::remove_file(dir.join("Encoder_v2.mlmodelc")).unwrap();
        fs::write(dir.join("Encoder.mlmodelc"), b"x").unwrap();
        fs::write(dir.join("EncoderInt4.mlmodelc"), b"x").unwrap();
        assert!(
            !fluidaudio_asr_ready_in(&dir),
            "a bundle without Encoder_v2 must not satisfy the int8-v2 loader"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn model_kind_subdir_table() {
        assert_eq!(ModelKind::Asr.subdir(), "models/parakeet-tdt-v3");
        assert_eq!(ModelKind::LangId.subdir(), "models/lang-id-ecapa");
        assert_eq!(ModelKind::Vad.subdir(), "models/silero-vad");
    }

    #[test]
    fn is_cached_in_lang_id_and_vad_arms_check_their_own_files() {
        // The match arms wire each kind to its own file list independently of
        // the Asr arm — pin present→true / empty→false per arm.
        for (kind, files) in [
            (ModelKind::LangId, LANG_ID_FILES),
            (ModelKind::Vad, VAD_FILES),
        ] {
            let tmp = tempfile::tempdir().unwrap();
            let dir = tmp.path().join(kind.subdir());
            fs::create_dir_all(&dir).unwrap();
            assert!(!is_cached_in(kind, &dir), "{kind:?} empty dir");
            for f in files {
                let name = std::path::Path::new(f.rel_path).file_name().unwrap();
                fs::write(dir.join(name), b"dummy").unwrap();
            }
            assert!(is_cached_in(kind, &dir), "{kind:?} all files present");
        }
    }

    #[test]
    #[cfg(not(feature = "coreml"))]
    fn is_cached_in_asr_true_when_all_files_present() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("models/parakeet-tdt-v3");
        fs::create_dir_all(&dir).unwrap();
        for f in ASR_FILES {
            let name = std::path::Path::new(f.rel_path).file_name().unwrap();
            fs::write(dir.join(name), b"dummy").unwrap();
        }
        assert!(is_cached_in(ModelKind::Asr, &dir));
    }

    #[test]
    #[cfg(not(feature = "coreml"))]
    fn is_cached_in_asr_false_when_one_file_missing() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("models/parakeet-tdt-v3");
        fs::create_dir_all(&dir).unwrap();
        for f in &ASR_FILES[..ASR_FILES.len() - 1] {
            let name = std::path::Path::new(f.rel_path).file_name().unwrap();
            fs::write(dir.join(name), b"dummy").unwrap();
        }
        assert!(!is_cached_in(ModelKind::Asr, &dir));
    }

    #[test]
    #[cfg(not(feature = "coreml"))]
    fn removing_the_fp32_weights_keeps_every_file_the_engine_loads() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("models/parakeet-tdt-v3");
        fs::create_dir_all(&dir).unwrap();
        for f in ASR_FILES {
            fs::write(join_rel(tmp.path(), f.rel_path), b"dummy").unwrap();
        }
        fs::write(dir.join("encoder-model.onnx.data"), b"fp32").unwrap();

        remove_fp32_weights(tmp.path());

        assert!(!dir.join("encoder-model.onnx.data").exists());
        assert!(is_cached_in(ModelKind::Asr, &dir));
    }

    #[cfg(all(feature = "tts", not(all(system_kokoro, target_arch = "aarch64"))))]
    #[test]
    fn multilang_voice_returns_expected_packs() {
        // es → em_alex.bin (male ✓)
        let es = multilang_voice("es").unwrap();
        assert!(es.rel_path.ends_with("em_alex.bin"), "{}", es.rel_path);
        // fr → ff_siwis.bin (female, brand-rule exception)
        let fr = multilang_voice("fr").unwrap();
        assert!(fr.rel_path.ends_with("ff_siwis.bin"), "{}", fr.rel_path);
        // it → im_nicola.bin (male ✓)
        let it = multilang_voice("it").unwrap();
        assert!(it.rel_path.ends_with("im_nicola.bin"), "{}", it.rel_path);
        // pt → pm_alex.bin (male ✓)
        let pt = multilang_voice("pt").unwrap();
        assert!(pt.rel_path.ends_with("pm_alex.bin"), "{}", pt.rel_path);
        // ru and de → None (not in multilang Kokoro)
        assert!(multilang_voice("ru").is_none());
        assert!(multilang_voice("de").is_none());
    }

    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    #[test]
    fn ane_voice_lang_maps_prefixes_correctly() {
        assert_eq!(ane_voice_lang("am_michael.bin"), Some("en"));
        assert_eq!(ane_voice_lang("bm_george.bin"), Some("en"));
        assert_eq!(ane_voice_lang("em_alex.bin"), Some("es"));
        assert_eq!(ane_voice_lang("ff_siwis.bin"), Some("fr"));
        assert_eq!(ane_voice_lang("hm_test.bin"), Some("hi"));
        assert_eq!(ane_voice_lang("im_nicola.bin"), Some("it"));
        assert_eq!(ane_voice_lang("jm_test.bin"), Some("ja"));
        assert_eq!(ane_voice_lang("pm_alex.bin"), Some("pt"));
        assert_eq!(ane_voice_lang("zm_050.bin"), Some("zh"));
        assert_eq!(ane_voice_lang("xm_unknown.bin"), None);
        assert_eq!(ane_voice_lang(""), None);
    }
}

#[cfg(test)]
mod retry_tests {
    use super::*;
    #[cfg(unix)]
    use crate::util::test_env::{self, EnvGuard};
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn only_rate_limit_timeout_and_server_errors_are_retried() {
        for status in [408, 429, 500, 502, 503, 504] {
            assert!(status_is_transient(status), "{status} must be retried");
        }
        for status in [400, 401, 403, 404, 410, 451, 200, 301] {
            assert!(!status_is_transient(status), "{status} must be fatal");
        }
    }

    #[test]
    fn retry_after_reads_delay_seconds() {
        assert_eq!(parse_retry_after("120"), Some(Duration::from_secs(120)));
        assert_eq!(parse_retry_after("  7 "), Some(Duration::from_secs(7)));
        assert_eq!(parse_retry_after("0"), Some(Duration::ZERO));
    }

    #[test]
    fn retry_after_rejects_what_it_cannot_parse() {
        for raw in ["soon", "", "-5", "Sun, 06 Nov 1994 08:49:37 GMT"] {
            assert_eq!(parse_retry_after(raw), None, "{raw:?} must not parse");
        }
    }

    #[test]
    fn dns_failures_retry_less_than_the_other_network_ones() {
        for err in [
            ureq::Error::ConnectionFailed,
            ureq::Error::Timeout(ureq::Timeout::Connect),
            ureq::Error::Io(io::Error::from(io::ErrorKind::UnexpectedEof)),
        ] {
            assert_eq!(ureq_error_attempts(&err), MAX_DOWNLOAD_ATTEMPTS, "{err}");
        }
        assert_eq!(
            ureq_error_attempts(&ureq::Error::HostNotFound),
            DNS_MAX_ATTEMPTS
        );
        for err in [
            ureq::Error::TooManyRedirects,
            ureq::Error::RedirectFailed,
            ureq::Error::BadUri("nonsense".to_string()),
        ] {
            assert_eq!(ureq_error_attempts(&err), 1, "{err} must be fatal");
        }
    }

    /// `io::copy` cannot tell a stalled socket from a failing disk on its own,
    /// and only the first is worth re-GETting gigabytes for (grok P2 on #761).
    #[test]
    fn a_local_write_failure_is_never_retried() {
        let interrupted = stream_failure(model_download_error("download x".to_string()), true);
        assert_eq!(interrupted.max_attempts, MAX_DOWNLOAD_ATTEMPTS);
        assert_eq!(interrupted.reason, "download interrupted");

        let disk = stream_failure(model_download_error("download x".to_string()), false);
        assert_eq!(disk.max_attempts, 1);
        assert_eq!(disk.reason, "cache write failed");

        let mismatch = stream_failure(
            anyhow::Error::new(CodedError {
                code: ErrorCode::CacheCorrupt,
                message: "sha256 mismatch".to_string(),
            }),
            false,
        );
        assert_eq!(mismatch.max_attempts, 1);
        assert_eq!(mismatch.reason, "hash mismatch");
    }

    #[test]
    fn backoff_grows_exponentially_and_stays_capped() {
        let plain = |attempt| backoff_delay(attempt, None, 0.5).as_secs_f64();
        assert!((plain(1) - 1.0).abs() < 1e-9);
        assert!((plain(2) - 2.0).abs() < 1e-9);
        assert!((plain(3) - 4.0).abs() < 1e-9);
        assert!((plain(4) - 8.0).abs() < 1e-9);
        assert!(
            plain(20) <= RETRY_MAX_DELAY.as_secs_f64(),
            "a long schedule must not run away"
        );
    }

    #[test]
    fn backoff_jitter_stays_within_a_quarter_of_the_schedule() {
        for jitter in [0.0, 0.25, 0.5, 0.75, 1.0] {
            let delay = backoff_delay(3, None, jitter).as_secs_f64();
            assert!((3.0..=5.0).contains(&delay), "{jitter} produced {delay}s");
        }
    }

    /// The workers that matter draw at the same instant, so sequential variance is
    /// not the contract — independence across threads is (#724).
    #[test]
    fn jitter_fraction_is_independent_across_simultaneous_workers() {
        const THREADS: usize = 4;
        const DRAWS: usize = 8;

        let barrier = std::sync::Arc::new(std::sync::Barrier::new(THREADS));
        let workers: Vec<_> = (0..THREADS)
            .map(|_| {
                let barrier = std::sync::Arc::clone(&barrier);
                std::thread::spawn(move || {
                    barrier.wait();
                    (0..DRAWS).map(|_| jitter_fraction()).collect::<Vec<f64>>()
                })
            })
            .collect();
        let samples: Vec<f64> = workers
            .into_iter()
            .flat_map(|w| w.join().expect("jitter worker panicked"))
            .collect();

        for j in &samples {
            assert!((0.0..1.0).contains(j), "jitter {j} escaped [0, 1)");
        }
        let distinct: std::collections::HashSet<u64> =
            samples.iter().map(|j| j.to_bits()).collect();
        assert_eq!(
            distinct.len(),
            THREADS * DRAWS,
            "64-bit draws must not repeat; a shared clock is what makes them collide"
        );
        let spread = samples.iter().cloned().fold(f64::MIN, f64::max)
            - samples.iter().cloned().fold(f64::MAX, f64::min);
        assert!(spread > 0.001, "jitter spread {spread} is not usable");
    }

    #[test]
    fn retry_after_overrides_the_schedule_but_is_clamped() {
        assert_eq!(
            backoff_delay(1, Some(Duration::from_secs(12)), 0.5),
            Duration::from_secs(12)
        );
        assert_eq!(
            backoff_delay(1, Some(Duration::from_secs(3_600)), 0.5),
            RETRY_AFTER_MAX,
            "an hour-long Retry-After is clamped, not honoured"
        );
        assert_eq!(
            backoff_delay(4, Some(Duration::ZERO), 0.5),
            RETRY_BASE_DELAY,
            "Retry-After: 0 must not become a hot loop"
        );
    }

    /// Serves `responses` in order, one per connection, and reports the request
    /// head it answered each one with. Each response must close the connection.
    fn stub_server(responses: Vec<Vec<u8>>) -> (String, std::thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind stub server");
        let base = format!("http://{}", listener.local_addr().expect("stub addr"));
        let handle = std::thread::spawn(move || {
            let mut served = Vec::new();
            for response in responses {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let mut request = Vec::new();
                let mut buf = [0u8; 512];
                while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                    match stream.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => request.extend_from_slice(&buf[..n]),
                    }
                }
                if stream.write_all(&response).is_err() {
                    break;
                }
                let _ = stream.flush();
                served.push(String::from_utf8_lossy(&request).to_lowercase());
            }
            served
        });
        (base, handle)
    }

    fn ok_response(body: &[u8]) -> Vec<u8> {
        let mut out = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        )
        .into_bytes();
        out.extend_from_slice(body);
        out
    }

    fn header_only_response(head: &str) -> Vec<u8> {
        format!("{head}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").into_bytes()
    }

    struct TempCache(PathBuf);

    impl TempCache {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "kesha-retry-{name}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_nanos())
                    .unwrap_or(0)
            ));
            fs::create_dir_all(&dir).expect("create temp cache");
            Self(dir)
        }
    }

    impl Drop for TempCache {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn model_file(rel_path: &'static str, url: String, body: &[u8]) -> ModelFile {
        use sha2::{Digest, Sha256};
        let sha = lower_hex(&Sha256::digest(body));
        ModelFile {
            rel_path,
            url: Box::leak(url.into_boxed_str()),
            sha256: Box::leak(sha.into_boxed_str()),
        }
    }

    #[test]
    fn a_rate_limited_download_retries_and_then_verifies() {
        let body = b"kesha model bytes".to_vec();
        let (base, server) = stub_server(vec![
            header_only_response("HTTP/1.1 429 Too Many Requests\r\nRetry-After: 0"),
            header_only_response("HTTP/1.1 302 Found\r\nLocation: /payload.bin"),
            ok_response(&body),
        ]);
        let cache = TempCache::new("429");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            &body,
        );

        download_verified(&cache.0, &file, false).expect("429 then success must install");

        assert_eq!(
            fs::read(cache.0.join(file.rel_path)).expect("payload written"),
            body
        );
        assert_eq!(
            server.join().expect("stub server").len(),
            3,
            "one 429, one redirect hop, one delivery"
        );
    }

    #[test]
    fn a_missing_artifact_fails_on_the_first_attempt() {
        let (base, server) = stub_server(vec![header_only_response("HTTP/1.1 404 Not Found")]);
        let cache = TempCache::new("404");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            b"unused",
        );

        let err = download_verified(&cache.0, &file, false).expect_err("404 must fail");

        assert_eq!(code_of(&err), ErrorCode::ModelDownload);
        let rendered = format!("{err:#}");
        assert!(rendered.contains("HTTP 404"), "{rendered}");
        assert!(rendered.contains("after 1 attempt"), "{rendered}");
        assert_eq!(
            server.join().expect("stub server").len(),
            1,
            "404 never retries"
        );
    }

    #[test]
    fn a_failed_download_names_the_mirror_without_its_credentials() {
        let (base, server) = stub_server(vec![header_only_response("HTTP/1.1 404 Not Found")]);
        let host = base.strip_prefix("http://").expect("http stub");
        let cache = TempCache::new("credentials");
        let url = format!("http://user:pass@{host}/payload.bin");
        let file = model_file("models/retry/payload.bin", url, b"unused");

        let err = download_verified(&cache.0, &file, false).expect_err("404 must fail");

        let rendered = format!("{err:#}");
        assert!(
            rendered.contains(&format!("GET http://{host}/payload.bin (")),
            "{rendered}"
        );
        let served = server.join().expect("stub server");
        assert!(
            served[0].contains("authorization: basic dxnlcjpwyxnz"),
            "{served:?}"
        );
    }

    #[test]
    fn a_mirror_url_the_client_refuses_is_not_repeated_without_its_credentials() {
        let cache = TempCache::new("bad-uri");
        let url = "//user:pass@mirror.example.com/models?sig=secret".to_string();
        let file = model_file("models/retry/payload.bin", url, b"unused");

        let err = download_verified(&cache.0, &file, false).expect_err("no scheme must fail");

        assert_eq!(
            format!("{err:#}"),
            "models/retry/payload.bin failed after 1 attempt(s): \
             GET <unclear URL, not shown> (models/retry/payload.bin): bad uri"
        );
    }

    /// One file's fatal failure used to short-circuit rayon and could cancel a
    /// sibling before it ever ran. Every file now gets its own attempt (#724).
    #[test]
    fn a_failing_file_does_not_cancel_its_siblings() {
        let body = b"sibling bytes".to_vec();
        let (good_base, good) = stub_server(vec![ok_response(&body)]);
        let (bad_base, bad) = stub_server(vec![header_only_response("HTTP/1.1 404 Not Found")]);
        let cache = TempCache::new("sibling");
        let ok_file = model_file(
            "models/retry/good.bin",
            format!("{good_base}/good.bin"),
            &body,
        );
        let bad_file = model_file("models/retry/bad.bin", format!("{bad_base}/bad.bin"), b"x");

        let err = parallel_download(&cache.0, &[&bad_file, &ok_file], false)
            .expect_err("the 404 still fails the install");

        assert_eq!(code_of(&err), ErrorCode::ModelDownload);
        assert_eq!(
            fs::read(cache.0.join(ok_file.rel_path)).expect("sibling installed"),
            body
        );
        assert_eq!(good.join().expect("good server").len(), 1);
        assert_eq!(bad.join().expect("bad server").len(), 1);
    }

    #[test]
    fn a_reported_sibling_failure_is_a_download_warning() {
        let err = anyhow::anyhow!("connection reset");
        let e = secondary_failure("models/retry/b.bin", &err);
        let v: serde_json::Value = serde_json::from_str(&e.render()).unwrap();
        assert_eq!(v["kind"], "warn");
        assert_eq!(v["code"], "W_DOWNLOAD");
        assert_eq!(v["message"], "FAIL models/retry/b.bin: connection reset");
    }

    #[test]
    fn every_exhausted_file_is_named_in_the_install_failure() {
        let (first_base, first) = stub_server(vec![header_only_response("HTTP/1.1 404 Not Found")]);
        let (second_base, second) =
            stub_server(vec![header_only_response("HTTP/1.1 403 Forbidden")]);
        let cache = TempCache::new("aggregate");
        let a = model_file("models/retry/a.bin", format!("{first_base}/a.bin"), b"a");
        let b = model_file("models/retry/b.bin", format!("{second_base}/b.bin"), b"b");

        let err = parallel_download(&cache.0, &[&a, &b], false).expect_err("both files fail");

        let rendered = format!("{err:#}");
        assert!(
            rendered.contains("2 of 2 model downloads failed"),
            "{rendered}"
        );
        assert!(rendered.contains(a.rel_path), "{rendered}");
        assert!(rendered.contains(b.rel_path), "{rendered}");
        assert_eq!(first.join().expect("first server").len(), 1);
        assert_eq!(second.join().expect("second server").len(), 1);
    }

    /// Retry wraps the request only. Bytes that do not match the pinned hash are
    /// rejected on the first attempt — retrying them would be a way around
    /// verification (#174).
    #[test]
    fn a_hash_mismatch_is_never_retried() {
        let (base, server) = stub_server(vec![ok_response(b"wrong bytes")]);
        let cache = TempCache::new("hash");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            b"expected bytes",
        );

        let err = download_verified(&cache.0, &file, false).expect_err("bad hash must fail");

        assert_eq!(code_of(&err), ErrorCode::CacheCorrupt);
        let hint = own_hint(&err);
        assert!(
            hint.contains("kesha install --no-cache")
                && hint.contains("KESHA_MODEL_MIRROR")
                && hint.ends_with(FILE_A_BUG_HINT),
            "{hint}"
        );
        assert_eq!(server.join().expect("stub server").len(), 1);
        assert!(
            !cache.0.join(file.rel_path).exists(),
            "unverified bytes never land at the target"
        );
    }

    /// The hint the error event carries in place of the default one.
    fn own_hint(err: &anyhow::Error) -> &str {
        &err.chain()
            .find_map(|e| e.downcast_ref::<HintedError>())
            .expect("carries its own hint")
            .hint
    }

    #[test]
    fn a_full_disk_is_internal_and_names_the_directory_to_free() {
        let dir = Path::new("/models/full");
        let err = cache_write_error(
            io::Error::from(io::ErrorKind::StorageFull),
            "download a.bin".into(),
            dir,
            ErrorCode::ModelDownload,
        );
        assert_eq!(code_of(&err), ErrorCode::Internal);
        assert!(!code_of(&err).retryable());
        assert!(
            own_hint(&err).contains("free space on the disk that holds /models/full"),
            "{err:#}"
        );
    }

    #[test]
    fn an_unwritable_directory_is_an_invalid_argument_naming_it() {
        for kind in [
            io::ErrorKind::PermissionDenied,
            io::ErrorKind::ReadOnlyFilesystem,
        ] {
            let err = cache_write_error(
                io::Error::from(kind),
                "create a.bin.part".into(),
                Path::new("/models/locked"),
                ErrorCode::Internal,
            );
            assert_eq!(code_of(&err), ErrorCode::InvalidArg, "{kind:?}");
            assert!(
                own_hint(&err).contains("make /models/locked writable"),
                "{err:#}"
            );
        }
    }

    #[test]
    fn kesha_cache_dir_is_offered_only_where_it_moves_the_write() {
        let denied = |dir: &Path| {
            own_hint(&cache_write_error(
                io::Error::from(io::ErrorKind::PermissionDenied),
                "create a.bin.part".into(),
                dir,
                ErrorCode::Internal,
            ))
            .to_string()
        };
        let inside = cache_dir().expect("cache dir").join("models");
        assert!(denied(&inside).contains("KESHA_CACHE_DIR"));
        assert!(!denied(Path::new("/nonexistent/FluidAudio/Models")).contains("KESHA_CACHE_DIR"));
    }

    #[test]
    fn another_stream_error_keeps_the_code_it_had() {
        let err = cache_write_error(
            io::Error::from(io::ErrorKind::ConnectionReset),
            "download a.bin".into(),
            Path::new("/models"),
            ErrorCode::ModelDownload,
        );
        assert_eq!(code_of(&err), ErrorCode::ModelDownload);
        assert!(err.downcast_ref::<HintedError>().is_none(), "{err:#}");
    }

    #[cfg(unix)]
    #[test]
    fn a_read_only_model_directory_fails_once_as_an_invalid_argument() {
        use std::os::unix::fs::PermissionsExt;
        let body = b"kesha model bytes".to_vec();
        let (base, server) = stub_server(vec![ok_response(&body)]);
        let cache = TempCache::new("readonly");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            &body,
        );
        let dir = cache.0.join("models/retry");
        fs::create_dir_all(&dir).expect("create model dir");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o555)).expect("lock model dir");

        let err =
            download_verified(&cache.0, &file, false).expect_err("the cache refuses the file");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).expect("unlock model dir");

        assert_eq!(code_of(&err), ErrorCode::InvalidArg);
        assert!(
            own_hint(&err).contains(&format!("make {} writable", dir.display())),
            "{err:#}"
        );
        assert_eq!(server.join().expect("stub server").len(), 1);
    }

    #[test]
    fn a_truncated_stream_is_re_requested_and_then_verifies() {
        let body = b"kesha model bytes".to_vec();
        let mut truncated =
            b"HTTP/1.1 200 OK\r\nContent-Length: 64\r\nConnection: close\r\n\r\n".to_vec();
        truncated.extend_from_slice(&body[..4]);
        let (base, server) = stub_server(vec![truncated, ok_response(&body)]);
        let cache = TempCache::new("truncated");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            &body,
        );

        download_verified(&cache.0, &file, false).expect("a short read must be retried");

        assert_eq!(
            fs::read(cache.0.join(file.rel_path)).expect("payload written"),
            body
        );
        assert_eq!(server.join().expect("stub server").len(), 2);
    }

    /// A staging path that cannot be opened stands in for any permanent local
    /// I/O failure: one GET, never five (grok P2 on #761).
    #[test]
    fn a_blocked_cache_write_gives_up_after_one_request() {
        let body = b"kesha model bytes".to_vec();
        let (base, server) = stub_server(vec![ok_response(&body)]);
        let cache = TempCache::new("blocked");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            &body,
        );
        let target = cache.0.join(file.rel_path);
        fs::create_dir_all(target.parent().expect("target parent")).expect("create model dir");
        for path in [resumable_path(&target, file.sha256), staging_path(&target)] {
            fs::create_dir(path).expect("occupy the staging path");
        }

        let err = download_verified(&cache.0, &file, false).expect_err("staging is blocked");

        let rendered = format!("{err:#}");
        assert!(rendered.contains("after 1 attempt"), "{rendered}");
        assert_eq!(server.join().expect("stub server").len(), 1);
    }

    #[test]
    fn an_exhausted_budget_names_every_attempt_it_spent() {
        let rate_limited =
            || header_only_response("HTTP/1.1 429 Too Many Requests\r\nRetry-After: 0");
        let (base, server) = stub_server(
            (0..MAX_DOWNLOAD_ATTEMPTS)
                .map(|_| rate_limited())
                .collect::<Vec<_>>(),
        );
        let cache = TempCache::new("exhausted");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            b"never served",
        );

        let err = download_verified(&cache.0, &file, false).expect_err("every attempt 429s");

        let rendered = format!("{err:#}");
        assert!(
            rendered.contains(&format!("after {MAX_DOWNLOAD_ATTEMPTS} attempt")),
            "{rendered}"
        );
        assert_eq!(
            server.join().expect("stub server").len(),
            MAX_DOWNLOAD_ATTEMPTS as usize
        );
    }

    /// Reads the request line and headers off `stream`, returning false if the
    /// peer hung up first.
    fn read_request(stream: &mut std::net::TcpStream) -> bool {
        let mut request = Vec::new();
        let mut buf = [0u8; 512];
        while !request.windows(4).any(|w| w == b"\r\n\r\n") {
            match stream.read(&mut buf) {
                Ok(0) | Err(_) => return false,
                Ok(n) => request.extend_from_slice(&buf[..n]),
            }
        }
        true
    }

    /// Streams a complete `chunk * chunks` body, `gap_ms` apart, then closes.
    /// The socket never goes quiet before the last byte.
    fn streaming_server(chunk: usize, chunks: usize, gap_ms: u64) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind streaming server");
        let base = format!("http://{}", listener.local_addr().expect("stub addr"));
        std::thread::spawn(move || {
            let Ok((mut stream, _)) = listener.accept() else {
                return;
            };
            if !read_request(&mut stream) {
                return;
            }
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                chunk * chunks
            );
            if stream.write_all(head.as_bytes()).is_err() {
                return;
            }
            for _ in 0..chunks {
                if stream.write_all(&vec![b'k'; chunk]).is_err() {
                    return;
                }
                let _ = stream.flush();
                std::thread::sleep(Duration::from_millis(gap_ms));
            }
        });
        base
    }

    /// Drips `chunk * chunks` bytes `gap_ms` apart while promising twice that
    /// many, then holds the socket open and quiet for `hold_ms` before hanging
    /// up. The body is still arriving when a deadline shorter than the drip
    /// fires, and no scheduling delay can hand the client the promised length —
    /// those bytes are never sent, so the read cannot come back `Ok` (#1013).
    #[cfg(unix)]
    fn never_completing_server(chunk: usize, chunks: usize, gap_ms: u64, hold_ms: u64) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind never-completing server");
        let base = format!("http://{}", listener.local_addr().expect("stub addr"));
        std::thread::spawn(move || {
            let Ok((mut stream, _)) = listener.accept() else {
                return;
            };
            if !read_request(&mut stream) {
                return;
            }
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                chunk * chunks * 2
            );
            if stream.write_all(head.as_bytes()).is_err() {
                return;
            }
            for _ in 0..chunks {
                if stream.write_all(&vec![b'k'; chunk]).is_err() {
                    return;
                }
                let _ = stream.flush();
                std::thread::sleep(Duration::from_millis(gap_ms));
            }
            std::thread::sleep(Duration::from_millis(hold_ms));
        });
        base
    }

    /// The `Timeout` ureq blames for a cut body read, `None` if the reader
    /// failed for any other reason. `io::copy` hands back the wrapped
    /// `ureq::Error`, and the variant is what tells a rolling stall budget from
    /// the whole-body deadline — a wall-clock band cannot, and goes flaky under
    /// suite load besides (#1013).
    fn timeout_reason(err: &io::Error) -> Option<ureq::Timeout> {
        match err.get_ref()?.downcast_ref::<ureq::Error>()? {
            ureq::Error::Timeout(reason) => Some(*reason),
            _ => None,
        }
    }

    /// Promises `promised` bytes, sends `sent` of them, then holds the socket
    /// open and quiet for `silence_ms` without ever closing it.
    fn stalling_server(sent: usize, promised: usize, silence_ms: u64) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind stalling server");
        let base = format!("http://{}", listener.local_addr().expect("stub addr"));
        std::thread::spawn(move || {
            let Ok((mut stream, _)) = listener.accept() else {
                return;
            };
            if !read_request(&mut stream) {
                return;
            }
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {promised}\r\nConnection: close\r\n\r\n"
            );
            if stream.write_all(head.as_bytes()).is_err() {
                return;
            }
            if stream.write_all(&vec![b'k'; sent]).is_err() {
                return;
            }
            let _ = stream.flush();
            std::thread::sleep(Duration::from_millis(silence_ms));
        });
        base
    }

    /// Accepts the connection, reads the request, and never answers it.
    fn silent_server(silence_ms: u64) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind silent server");
        let base = format!("http://{}", listener.local_addr().expect("stub addr"));
        std::thread::spawn(move || {
            let Ok((mut stream, _)) = listener.accept() else {
                return;
            };
            let _ = read_request(&mut stream);
            std::thread::sleep(Duration::from_millis(silence_ms));
        });
        base
    }

    /// The regression #893 exists for: a link slower than the receive window was
    /// cut mid-stream no matter how many times it retried, which is what put a
    /// 654MB artifact out of reach on ubuntu and macOS (#776). The stall budget
    /// is rolling, so a body that keeps arriving keeps its window alive.
    #[test]
    fn a_steady_body_outlasting_the_stall_budget_completes() {
        const BUDGET: Duration = Duration::from_millis(500);
        const CHUNK: usize = 64;
        const CHUNKS: usize = 60;

        let base = streaming_server(CHUNK, CHUNKS, 20);
        let started = std::time::Instant::now();
        let response = download_request(&format!("{base}/payload.bin"), BUDGET, BUDGET)
            .call()
            .expect("headers arrive promptly");

        let mut sink = Vec::new();
        io::copy(&mut response.into_body().into_reader(), &mut sink)
            .expect("a body that never goes silent must not be cut");

        assert_eq!(sink.len(), CHUNK * CHUNKS);
        assert!(
            started.elapsed() > BUDGET,
            "the body finished inside the budget, so nothing was proven"
        );
    }

    /// The other half of the swap: the budget must still fire on a body that
    /// really has stopped, and leave the prefix behind for #889's resume.
    #[test]
    fn a_body_that_goes_silent_is_cut_at_the_stall_budget() {
        const BUDGET: Duration = Duration::from_millis(500);
        const SENT: usize = 64;

        let base = stalling_server(SENT, SENT * 4, 5_000);
        let started = std::time::Instant::now();
        let response = download_request(&format!("{base}/payload.bin"), BUDGET, BUDGET)
            .call()
            .expect("headers arrive promptly");

        let mut sink = Vec::new();
        let err = io::copy(&mut response.into_body().into_reader(), &mut sink)
            .expect_err("a body that stopped arriving must be cut");
        let elapsed = started.elapsed();

        assert_eq!(sink.len(), SENT, "the prefix must survive for resume");
        assert!(
            elapsed >= BUDGET,
            "cut after {elapsed:?}, budget {BUDGET:?}"
        );
        assert_eq!(
            timeout_reason(&err),
            Some(ureq::Timeout::RecvBody),
            "the stall budget must be what cut it: {err:?}"
        );
    }

    /// The coupling the swap rests on. With the body budget generous, the only
    /// thing that can still cut a host which accepts and never answers is
    /// `timeout_send_request`; without this test, dropping that line would
    /// reintroduce an unbounded hang with nothing going red (#893).
    #[test]
    fn a_host_that_never_answers_is_cut_by_the_header_budget() {
        const BUDGET: Duration = Duration::from_millis(500);

        let base = silent_server(5_000);
        let started = std::time::Instant::now();
        let err = download_request(
            &format!("{base}/payload.bin"),
            BUDGET,
            Duration::from_secs(30),
        )
        .call()
        .expect_err("a host that never answers must be cut");
        let elapsed = started.elapsed();

        assert!(
            elapsed >= BUDGET,
            "cut after {elapsed:?}, budget {BUDGET:?}"
        );
        assert!(
            matches!(err, ureq::Error::Timeout(ureq::Timeout::SendRequest)),
            "{err}"
        );
    }

    /// #780 inferred that the receive deadline detects a stall; #889 asked for
    /// that measured, and it is the opposite. ureq stamps `RecvResponse` at
    /// headers-received and `RecvBody` inherits that deadline, so a body still
    /// arriving steadily is cut off the moment the clock runs out — an absolute
    /// per-attempt cap, which is why five retries from byte 0 could never
    /// finish a 654MB file (#776). The second arm pins the other half: ureq
    /// takes the *minimum* of the two deadlines, so a generous
    /// `timeout_recv_body` cannot loosen the cap.
    ///
    /// `download_request` dropped `timeout_recv_response` for exactly this
    /// reason (#893), so this now characterizes a config we no longer ship —
    /// which is the point. It is what goes red if anyone puts that knob back.
    ///
    /// Unix only, and that is itself the finding: this same probe on
    /// windows-latest received the whole body well past the deadline, which is
    /// why #776 reproduced on ubuntu while windows fetched the same file in
    /// 86s. Asserting the windows behaviour would pin a platform bug, so this
    /// pins the semantics the cap actually has where it is enforced (#893).
    ///
    /// The server promises more than it will ever send because ureq enforces
    /// the deadline through the socket read timeout: a client descheduled long
    /// enough for the whole body to land in the kernel buffer drains it without
    /// a single blocking read and never sees the cut. Against a body that
    /// cannot complete that race has no winning side (#1013).
    #[cfg(unix)]
    #[test]
    fn the_receive_deadline_caps_the_whole_body_not_just_a_stall() {
        const DEADLINE: Duration = Duration::from_millis(500);
        const CHUNK: usize = 64;
        const CHUNKS: usize = 100;

        for recv_body in [None, Some(Duration::from_secs(30))] {
            let base = never_completing_server(CHUNK, CHUNKS, 20, 10_000);
            let started = std::time::Instant::now();
            let response = ureq::get(format!("{base}/payload.bin"))
                .config()
                .http_status_as_error(false)
                .timeout_recv_response(Some(DEADLINE))
                .timeout_recv_body(recv_body)
                .build()
                .call()
                .expect("headers arrive promptly");

            let mut sink = Vec::new();
            let err = io::copy(&mut response.into_body().into_reader(), &mut sink)
                .expect_err("the deadline must cut a body that is still flowing");
            let elapsed = started.elapsed();

            assert!(
                elapsed >= DEADLINE,
                "{recv_body:?}: cut after {elapsed:?}, deadline {DEADLINE:?}"
            );
            assert_eq!(
                timeout_reason(&err),
                Some(ureq::Timeout::RecvResponse),
                "{recv_body:?}: the whole-body deadline must be what cut it: {err:?}"
            );
        }
    }

    fn partial_response(body: &[u8], from: usize) -> Vec<u8> {
        let mut out = format!(
            "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nConnection: close\r\n\r\n",
            body.len() - from,
            from,
            body.len() - 1,
            body.len()
        )
        .into_bytes();
        out.extend_from_slice(&body[from..]);
        out
    }

    fn truncated_response(body: &[u8], cut: usize) -> Vec<u8> {
        let mut out = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        )
        .into_bytes();
        out.extend_from_slice(&body[..cut]);
        out
    }

    /// Plants the staging file a previous attempt would have left behind.
    fn stage_partial(cache: &Path, file: &ModelFile, bytes: &[u8]) -> PathBuf {
        let target = cache.join(file.rel_path);
        fs::create_dir_all(target.parent().expect("target parent")).expect("create model dir");
        fs::write(resumable_path(&target, file.sha256), bytes).expect("plant partial");
        target
    }

    /// The whole point of #889: a link that drops once per few hundred MB used
    /// to make a 654MB file unreachable, because every retry restarted at zero.
    #[test]
    fn an_interrupted_download_resumes_from_the_bytes_already_staged() {
        let body = b"kesha model bytes that outlive one attempt".to_vec();
        let cut = 12;
        let (base, server) = stub_server(vec![
            truncated_response(&body, cut),
            partial_response(&body, cut),
        ]);
        let cache = TempCache::new("resume");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            &body,
        );

        download_verified(&cache.0, &file, false).expect("the remainder must complete the file");

        assert_eq!(
            fs::read(cache.0.join(file.rel_path)).expect("payload written"),
            body
        );
        let requests = server.join().expect("stub server");
        assert_eq!(requests.len(), 2);
        assert!(
            !requests[0].contains("range:"),
            "the first attempt asks for the whole file: {}",
            requests[0]
        );
        assert!(
            requests[1].contains(&format!("range: bytes={cut}-")),
            "the retry must ask only for the remainder: {}",
            requests[1]
        );
    }

    /// HuggingFace answers `resolve/` with a 302 onto its CDN, so a `Range` that
    /// does not survive the hop would resume nothing in production.
    #[test]
    fn a_resumed_range_survives_a_redirect() {
        let body = b"kesha model bytes behind a redirect".to_vec();
        let cut = 9;
        let (base, server) = stub_server(vec![
            header_only_response("HTTP/1.1 302 Found\r\nLocation: /payload.bin"),
            partial_response(&body, cut),
        ]);
        let cache = TempCache::new("redirect-resume");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/resolve/payload.bin"),
            &body,
        );
        stage_partial(&cache.0, &file, &body[..cut]);

        download_verified(&cache.0, &file, false).expect("resume must survive the redirect");

        assert_eq!(
            fs::read(cache.0.join(file.rel_path)).expect("payload written"),
            body
        );
        let requests = server.join().expect("stub server");
        assert_eq!(requests.len(), 2);
        assert!(
            requests[1].contains(&format!("range: bytes={cut}-")),
            "the redirected hop dropped the range: {}",
            requests[1]
        );
    }

    /// A mirror is just another host, and the pinned hash is what keeps it safe
    /// either way (#121) — resume must not be HuggingFace-shaped.
    #[test]
    fn a_mirrored_download_resumes_the_same_way() {
        let body = b"kesha model bytes from a mirror".to_vec();
        let cut = 7;
        let (base, server) = stub_server(vec![
            truncated_response(&body, cut),
            partial_response(&body, cut),
        ]);
        let _lock = crate::util::test_env::lock();
        let _guard = crate::util::test_env::EnvGuard::set(&_lock, "KESHA_MODEL_MIRROR", &base);
        let cache = TempCache::new("mirror-resume");
        let file = model_file(
            "models/retry/payload.bin",
            "https://huggingface.co/payload.bin".to_string(),
            &body,
        );

        download_verified(&cache.0, &file, false).expect("the mirror must resume too");

        assert_eq!(
            fs::read(cache.0.join(file.rel_path)).expect("payload written"),
            body
        );
        let requests = server.join().expect("stub server");
        assert!(
            requests[1].contains(&format!("range: bytes={cut}-")),
            "{}",
            requests[1]
        );
    }

    /// A server free to ignore `Range` answers 200 with the whole body. Appending
    /// that onto a partial would corrupt the file, so the staging file restarts.
    #[test]
    fn a_server_that_ignores_the_range_restarts_instead_of_appending() {
        let body = b"kesha model bytes".to_vec();
        let (base, server) = stub_server(vec![ok_response(&body)]);
        let cache = TempCache::new("ignored-range");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            &body,
        );
        let target = stage_partial(&cache.0, &file, b"stale prefix");

        download_verified(&cache.0, &file, false).expect("a 200 must restart cleanly");

        assert_eq!(
            fs::read(&target).expect("payload written"),
            body,
            "an ignored range must not be appended onto"
        );
        let requests = server.join().expect("stub server");
        assert_eq!(requests.len(), 1);
        assert!(requests[0].contains("range: bytes=12-"), "{}", requests[0]);
    }

    /// A partial longer than the artifact — an upstream rehost, or a file the
    /// last run finished but never renamed — is unusable, not fatal.
    #[test]
    fn a_range_past_the_end_discards_the_partial_and_starts_over() {
        let body = b"kesha model bytes".to_vec();
        let (base, server) = stub_server(vec![
            header_only_response("HTTP/1.1 416 Range Not Satisfiable"),
            ok_response(&body),
        ]);
        let cache = TempCache::new("range-past-end");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            &body,
        );
        let target = stage_partial(&cache.0, &file, &vec![b'x'; 999]);

        download_verified(&cache.0, &file, false).expect("a stale partial must not strand a file");

        assert_eq!(fs::read(&target).expect("payload written"), body);
        let requests = server.join().expect("stub server");
        assert_eq!(requests.len(), 2);
        assert!(
            !requests[1].contains("range:"),
            "the discarded partial must be re-fetched whole: {}",
            requests[1]
        );
    }

    /// Resume changes where the bytes come from, never what proves them: the
    /// hash is taken over the assembled file, so a bad prefix is still rejected
    /// on the first attempt (#174).
    #[test]
    fn a_resume_onto_corrupt_bytes_still_fails_the_pinned_hash() {
        let body = b"kesha model bytes".to_vec();
        let cut = 6;
        let (base, server) = stub_server(vec![partial_response(&body, cut), ok_response(&body)]);
        let cache = TempCache::new("bad-resume");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            &body,
        );
        let target = stage_partial(&cache.0, &file, b"XXXXXX");

        let err =
            download_verified(&cache.0, &file, false).expect_err("a bad prefix must not install");

        assert_eq!(code_of(&err), ErrorCode::CacheCorrupt);
        assert!(!target.exists(), "unverified bytes never reach the target");
        assert_eq!(
            files_in(&target),
            Vec::<String>::new(),
            "a mismatched assembly is not a resume point"
        );

        download_verified(&cache.0, &file, false).expect("the next install starts clean");

        assert_eq!(fs::read(&target).expect("payload written"), body);
        let requests = server.join().expect("stub server");
        assert_eq!(requests.len(), 2, "a hash mismatch is never retried");
        assert!(!requests[1].contains("range:"), "{}", requests[1]);
    }

    fn files_in(target: &Path) -> Vec<String> {
        let dir = fs::read_dir(target.parent().expect("target parent")).expect("model dir");
        dir.map(|e| e.expect("entry").file_name().into_string().expect("utf-8"))
            .collect()
    }

    #[test]
    fn a_link_that_trickles_ends_the_install_and_the_next_one_goes_on() {
        const MIB: usize = 1024 * 1024;
        let body = vec![b'k'; MIB + 47];
        let cut_at = |from: usize| {
            let mut out = partial_response(&body, from);
            out.truncate(out.len() - (body.len() - from) + 3);
            out
        };
        let (base, server) = stub_server(vec![
            truncated_response(&body, MIB),
            cut_at(MIB),
            cut_at(MIB + 3),
            cut_at(MIB + 6),
            cut_at(MIB + 9),
            cut_at(MIB + 12),
            partial_response(&body, MIB + 15),
        ]);
        let cache = TempCache::new("trickle");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            &body,
        );

        let err = download_verified(&cache.0, &file, false).expect_err("3 bytes are no progress");
        assert!(format!("{err:#}").contains("after 5 attempt"), "{err:#}");
        let target = cache.0.join(file.rel_path);
        let partial = fs::metadata(resumable_path(&target, file.sha256)).expect("partial kept");
        assert_eq!(partial.len(), 1_048_591, "1 MiB, then five times 3 bytes");

        download_verified(&cache.0, &file, false).expect("the next install must go on");

        assert_eq!(fs::read(&target).expect("payload written"), body);
        assert_eq!(files_in(&target), ["payload.bin"]);
        let requests = server.join().expect("stub server");
        assert!(
            requests[6].contains("range: bytes=1048591-"),
            "{}",
            requests[6]
        );
    }

    #[test]
    fn a_partial_killed_before_its_rename_is_installed_without_another_download() {
        let body = b"kesha model bytes".to_vec();
        let (base, server) = stub_server(vec![header_only_response(
            "HTTP/1.1 416 Range Not Satisfiable",
        )]);
        let cache = TempCache::new("whole-partial");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            &body,
        );
        let target = stage_partial(&cache.0, &file, &body);

        download_verified(&cache.0, &file, false).expect("the partial is the whole file");

        assert_eq!(fs::read(&target).expect("payload written"), body);
        assert_eq!(files_in(&target), ["payload.bin"]);
        assert_eq!(server.join().expect("stub server").len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn a_whole_partial_the_disk_will_not_take_is_kept_and_the_disk_error_shown() {
        use std::os::unix::fs::PermissionsExt;
        let body = b"kesha model bytes".to_vec();
        let (base, server) = stub_server(vec![header_only_response(
            "HTTP/1.1 416 Range Not Satisfiable",
        )]);
        let cache = TempCache::new("whole-partial-read-only");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            &body,
        );
        let target = stage_partial(&cache.0, &file, &body);
        let dir = target.parent().expect("model dir");
        fs::set_permissions(dir, fs::Permissions::from_mode(0o555)).expect("lock model dir");

        let result = download_verified(&cache.0, &file, false);

        fs::set_permissions(dir, fs::Permissions::from_mode(0o755)).expect("unlock model dir");
        let err = result.expect_err("the rename must fail");
        assert_eq!(code_of(&err), ErrorCode::InvalidArg, "{err:#}");
        let partial = resumable_path(&target, file.sha256);
        assert_eq!(fs::read(partial).expect("partial kept"), body);
        assert_eq!(server.join().expect("stub server").len(), 1);
    }

    #[test]
    fn a_held_partial_can_be_read_but_not_claimed() {
        let cache = TempCache::new("held");
        let path = cache.0.join("a.part.1");
        fs::write(&path, b"verified").expect("partial");
        let _held = claim(&path).expect("nobody else holds it");

        assert!(claim(&path).is_none());
        assert_eq!(fs::read(&path).expect("readable"), b"verified");
    }

    #[test]
    fn a_server_that_takes_back_every_range_ends_the_install() {
        const MIB: usize = 1024 * 1024;
        let body = vec![b'k'; MIB + 47];
        let refused = || header_only_response("HTTP/1.1 416 Range Not Satisfiable");
        let (base, server) = stub_server(vec![
            truncated_response(&body, MIB),
            refused(),
            truncated_response(&body, MIB),
            refused(),
            truncated_response(&body, MIB),
            refused(),
        ]);
        let cache = TempCache::new("takes-back");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            &body,
        );

        let err = download_verified(&cache.0, &file, false).expect_err("no lasting progress");

        assert!(format!("{err:#}").contains("HTTP 416"), "{err:#}");
        assert_eq!(server.join().expect("stub server").len(), 6);
    }

    #[test]
    fn a_link_that_drops_after_every_mebibyte_still_finishes_even_past_a_stale_partial() {
        let refused = header_only_response("HTTP/1.1 416 Range Not Satisfiable");
        assert_eq!(requests_past_a_stale_partial(vec![refused]), 8);
    }

    #[test]
    fn a_link_that_drops_after_every_mebibyte_still_finishes_when_the_first_range_is_ignored() {
        assert_eq!(requests_past_a_stale_partial(vec![]), 7);
    }

    /// Installs 6 MiB, a mebibyte per connection, over a longer partial; `first` answers before the 200.
    fn requests_past_a_stale_partial(first: Vec<Vec<u8>>) -> usize {
        const MIB: usize = 1024 * 1024;
        let body: Vec<u8> = (0..6 * MIB + 5).map(|i| (i / 251) as u8).collect();
        let mut responses = first;
        responses.push(truncated_response(&body, MIB));
        for from in (MIB..6 * MIB).step_by(MIB) {
            let mut out = partial_response(&body, from);
            out.truncate(out.len() - (body.len() - from) + MIB);
            responses.push(out);
        }
        responses.push(partial_response(&body, 6 * MIB));
        let (base, server) = stub_server(responses);
        let cache = TempCache::new("drops");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            &body,
        );

        stage_partial(&cache.0, &file, &vec![b'x'; 7 * MIB]);

        download_verified(&cache.0, &file, false).expect("progress must renew the budget");

        assert!(fs::read(cache.0.join(file.rel_path)).expect("payload written") == body);
        server.join().expect("stub server").len()
    }

    #[test]
    fn two_installs_at_once_keep_off_each_others_partial() {
        let body = b"kesha model bytes two installs want".to_vec();
        let cut = 10;
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind stub server");
        let base = format!("http://{}", listener.local_addr().expect("stub addr"));
        let cache = TempCache::new("two-installs");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            &body,
        );
        let target = cache.0.join(file.rel_path);
        let partial = resumable_path(&target, file.sha256);
        let install = || download_verified(&cache.0, &file, false);

        std::thread::scope(|scope| {
            let first = scope.spawn(install);
            let (mut to_first, _) = listener.accept().expect("first install");
            assert!(read_request(&mut to_first));
            to_first
                .write_all(&truncated_response(&body, cut))
                .expect("first half");
            while fs::metadata(&partial).map_or(0, |m| m.len()) < cut as u64 {
                std::thread::sleep(Duration::from_millis(5));
            }

            let second = scope.spawn(install);
            let (mut to_second, _) = listener.accept().expect("second install");
            let mut request = [0u8; 1024];
            let n = to_second.read(&mut request).expect("second request");
            let request = String::from_utf8_lossy(&request[..n]).to_lowercase();
            to_second
                .write_all(&ok_response(&body))
                .expect("whole body");
            drop(to_second);
            second.join().expect("no panic").expect("second install");
            assert!(!request.contains("range:"), "{request}");
            assert_eq!(fs::read(&target).expect("second's file"), body);
            assert_eq!(
                fs::metadata(&partial).expect("the first's partial").len(),
                cut as u64
            );

            to_first.write_all(&body[cut..]).expect("second half");
            drop(to_first);
            first.join().expect("no panic").expect("first install");
        });

        assert_eq!(fs::read(&target).expect("payload written"), body);
        assert_eq!(files_in(&target), ["payload.bin"]);
    }

    #[test]
    fn a_partial_of_other_pinned_bytes_is_not_resumed() {
        let body = b"kesha model bytes, second edition".to_vec();
        let (base, server) = stub_server(vec![ok_response(&body)]);
        let cache = TempCache::new("changed-pin");
        let url = format!("{base}/payload.bin");
        let old = model_file("models/retry/payload.bin", url.clone(), b"first edition");
        let new = model_file("models/retry/payload.bin", url, &body);
        let target = stage_partial(&cache.0, &old, b"first");

        download_verified(&cache.0, &new, false).expect("the new pin installs");

        assert_eq!(fs::read(&target).expect("payload written"), body);
        let requests = server.join().expect("stub server");
        assert!(!requests[0].contains("range:"), "{}", requests[0]);
    }

    #[test]
    fn no_cache_does_not_resume_an_earlier_install() {
        let body = b"kesha model bytes".to_vec();
        let (base, server) = stub_server(vec![ok_response(&body)]);
        let cache = TempCache::new("no-cache");
        let file = model_file(
            "models/retry/payload.bin",
            format!("{base}/payload.bin"),
            &body,
        );
        stage_partial(&cache.0, &file, &body[..6]);

        download_verified(&cache.0, &file, true).expect("a refresh installs");

        let requests = server.join().expect("stub server");
        assert!(!requests[0].contains("range:"), "{}", requests[0]);
    }

    /// Where macOS keeps what Core ML compiled for this process, with one copy in it (#2002).
    #[cfg(unix)]
    fn stage_compiled_copy() -> PathBuf {
        let exe = std::env::current_exe().expect("test binary");
        let dir = dirs::cache_dir()
            .expect("cache dir")
            .join(exe.file_name().expect("test binary name"))
            .join("com.apple.e5rt.e5bundlecache");
        fs::create_dir_all(dir.join("26C62")).expect("compiled copy");
        dir
    }

    #[cfg(unix)]
    const CORE_ML_FILE: &str = "models/a/stage-00.mlmodelc/weights/weight.bin";

    /// Runs one install of `rel_path` over `old` and says whether the compiled copies outlived it.
    #[cfg(unix)]
    fn compiled_copies_after(
        rel_path: &'static str,
        old: Option<&[u8]>,
        responses: Vec<Vec<u8>>,
        install: impl Fn(&Path, &ModelFile) -> Result<()>,
    ) -> (bool, Result<()>, Vec<u8>) {
        let home = tempfile::tempdir().expect("home");
        let env = test_env::lock();
        let _home = EnvGuard::set(&env, "HOME", home.path().to_str().expect("utf-8"));
        let _xdg = EnvGuard::unset(&env, "XDG_CACHE_HOME");
        let compiled = stage_compiled_copy();
        let requests = responses.len();
        let (base, server) = stub_server(responses);
        let cache = TempCache::new("compiled");
        let file = model_file(rel_path, format!("{base}/weight.bin"), b"new weights");
        let target = cache.0.join(rel_path);
        fs::create_dir_all(target.parent().expect("parent")).expect("model dir");
        if let Some(old) = old {
            fs::write(&target, old).expect("installed file");
        }
        let result = install(&cache.0, &file);
        assert_eq!(server.join().expect("stub server").len(), requests);
        let bytes = fs::read(&target).expect("model file");
        (compiled.join("26C62").exists(), result, bytes)
    }

    #[cfg(unix)]
    #[test]
    fn a_core_ml_file_put_in_place_removes_the_compiled_copies() {
        let new = b"new weights";
        let model = "models/a/stage-00.mlmodelc/model.mil";
        let nested = "models/a/stage-00.mlmodelc/analytics/coremldata.bin";
        for (case, rel_path, old, no_cache) in [
            (
                "--no-cache over the same bytes",
                CORE_ML_FILE,
                Some(&new[..]),
                true,
            ),
            ("a deleted file", CORE_ML_FILE, None, false),
            ("a corrupt file", CORE_ML_FILE, Some(&b"corrupt"[..]), false),
            ("another model.mil", model, Some(&b"old"[..]), false),
            ("another analytics file", nested, Some(&b"old"[..]), false),
        ] {
            let (kept, result, bytes) =
                compiled_copies_after(rel_path, old, vec![ok_response(new)], |root, file| {
                    download_verified(root, file, no_cache)
                });
            result.expect(case);
            assert_eq!(bytes, new, "{case}");
            assert!(!kept, "{case}: the compiled copies stayed");
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_compiled_copies_stay_when_no_core_ml_file_is_put_in_place() {
        let new = b"new weights";
        let (kept, result, _) =
            compiled_copies_after(CORE_ML_FILE, Some(new), vec![], |root, file| {
                refresh_present(root, std::slice::from_ref(file), false)?;
                download_verified(root, file, false)
            });
        result.expect("an unchanged install");
        assert!(kept, "an unchanged install");

        let (kept, result, bytes) = compiled_copies_after(
            "models/a/joint.onnx",
            Some(b"old"),
            vec![ok_response(new)],
            |root, file| refresh_present(root, std::slice::from_ref(file), false),
        );
        result.expect("an ONNX file");
        assert_eq!(bytes, new);
        assert!(kept, "an ONNX file");

        for (case, response) in [
            (
                "a failed download",
                header_only_response("HTTP/1.1 404 Not Found"),
            ),
            ("wrong bytes", ok_response(b"wrong bytes")),
        ] {
            let (kept, result, bytes) =
                compiled_copies_after(CORE_ML_FILE, Some(b"old"), vec![response], |root, file| {
                    refresh_present(root, std::slice::from_ref(file), false)
                });
            result.expect_err(case);
            assert_eq!(bytes, b"old", "{case}");
            assert!(kept, "{case}: the compiled copies went");
        }
    }

    /// Another process can compile the files not replaced yet while they download.
    #[cfg(unix)]
    #[test]
    fn compiled_copies_that_appear_between_two_replacements_go_too() {
        let home = tempfile::tempdir().expect("home");
        let env = test_env::lock();
        let _home = EnvGuard::set(&env, "HOME", home.path().to_str().expect("utf-8"));
        let _xdg = EnvGuard::unset(&env, "XDG_CACHE_HOME");
        let new = b"new weights";
        let (base, server) = stub_server(vec![ok_response(new), ok_response(new)]);
        let cache = TempCache::new("compiled-removed");
        for rel_path in [
            "models/a/stage-00.mlmodelc/weights/weight.bin",
            "models/a/stage-01.mlmodelc/weights/weight.bin",
        ] {
            let compiled = stage_compiled_copy();
            let file = model_file(rel_path, format!("{base}/weight.bin"), new);
            let target = cache.0.join(rel_path);
            fs::create_dir_all(target.parent().expect("parent")).expect("model dir");
            fs::write(&target, b"old").expect("installed file");

            refresh_present(&cache.0, &[file], false).expect("the new pin installs");

            assert_eq!(fs::read(&target).expect("model file"), new);
            assert!(!compiled.exists(), "{rel_path}");
        }
        server.join().expect("stub server");
    }

    /// The other order would leave the old copies for good after a crash between the two.
    #[cfg(unix)]
    #[test]
    fn the_compiled_copies_go_before_the_old_file_does() {
        let home = tempfile::tempdir().expect("home");
        let env = test_env::lock();
        let _home = EnvGuard::set(&env, "HOME", home.path().to_str().expect("utf-8"));
        let _xdg = EnvGuard::unset(&env, "XDG_CACHE_HOME");
        let compiled = stage_compiled_copy();
        let cache = TempCache::new("compiled-order");
        // A directory in the file's place makes the rename fail.
        let target = cache.0.join("stage-00.mlmodelc/weight.bin");
        fs::create_dir_all(target.join("kept")).expect("directory");
        let body = b"new weights";
        let file = model_file("weight.bin", String::new(), body);
        let staging = Staging::private(&target).expect("staging");

        write_verified(
            &mut &body[..],
            &staging,
            &target,
            "weight.bin",
            file.sha256,
            0,
        )
        .expect_err("the rename must fail");

        assert!(!compiled.exists());
    }

    /// Files install four at a time; each removal would count and report the same cache.
    #[cfg(unix)]
    #[test]
    fn files_installed_at_once_report_one_removal_with_the_whole_size() {
        let home = tempfile::tempdir().expect("home");
        let env = test_env::lock();
        let _home = EnvGuard::set(&env, "HOME", home.path().to_str().expect("utf-8"));
        let _xdg = EnvGuard::unset(&env, "XDG_CACHE_HOME");
        let compiled = stage_compiled_copy();
        for i in 0..2000 {
            fs::write(compiled.join(format!("26C62/{i}")), [0; 1000]).expect("compiled file");
        }
        let start = std::sync::Barrier::new(4);
        let events: Vec<String> = std::thread::scope(|scope| {
            let removals: Vec<_> = (0..4)
                .map(|_| {
                    scope.spawn(|| {
                        start.wait();
                        remove_compiled_copies(Path::new(CORE_ML_FILE))
                    })
                })
                .collect();
            removals
                .into_iter()
                .filter_map(|removal| removal.join().expect("removal"))
                .map(|event| event.render())
                .collect()
        });
        assert_eq!(events.len(), 1, "{events:?}");
        assert!(events[0].contains("freed 2.0 MB"), "{events:?}");
    }

    #[cfg(unix)]
    #[test]
    fn compiled_copies_that_cannot_be_removed_are_one_warning() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().expect("home");
        let env = test_env::lock();
        let _home = EnvGuard::set(&env, "HOME", home.path().to_str().expect("utf-8"));
        let _xdg = EnvGuard::unset(&env, "XDG_CACHE_HOME");
        let compiled = stage_compiled_copy();
        fs::set_permissions(&compiled, fs::Permissions::from_mode(0o555)).expect("read-only");
        let new = b"new weights";
        let (base, server) = stub_server(vec![ok_response(new), ok_response(new)]);
        let cache = TempCache::new("compiled-stuck");
        let other = "models/a/stage-01.mlmodelc/weights/weight.bin";
        let files = [CORE_ML_FILE, other].map(|p| model_file(p, format!("{base}/w.bin"), new));

        events::capture_warnings();
        let result = parallel_download(&cache.0, &files.iter().collect::<Vec<_>>(), false);
        let warnings = events::take_warnings();
        fs::set_permissions(&compiled, fs::Permissions::from_mode(0o755)).expect("writable");

        result.expect("the install goes on");
        for path in [CORE_ML_FILE, other] {
            assert_eq!(fs::read(cache.0.join(path)).expect("model file"), new);
        }
        assert_eq!(warnings.len(), 1, "{warnings:?}");
        let (code, message) = &warnings[0];
        assert_eq!(code, "W_INSTALL");
        let expected = format!("could not remove {}: ", compiled.display());
        assert!(message.starts_with(&expected), "{message}");
        assert!(
            message.ends_with(
                "; a replaced model may go on running in its old version until you delete that folder"
            ),
            "{message}"
        );
        server.join().expect("stub server");
    }

    #[cfg(unix)]
    #[test]
    fn a_file_renamed_into_place_is_no_longer_the_partial() {
        let cache = TempCache::new("renamed");
        let (partial, target) = (cache.0.join("a.part.1"), cache.0.join("a"));
        fs::write(&partial, b"verified").expect("partial");
        let open = || fs::File::open(&target).expect("opened before the rename");
        assert!(hold(fs::File::open(&partial).expect("partial"), &partial).is_some());

        fs::rename(&partial, &target).expect("install");
        assert!(hold(open(), &partial).is_none());
        fs::write(&partial, b"another install's").expect("partial");
        assert!(hold(open(), &partial).is_none());
    }
}
