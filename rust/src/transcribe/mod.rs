mod itn;

use anyhow::{Context, Result};
use std::ops::Range;
use std::path::Path;
use std::sync::Mutex;
use std::time::Instant;

use crate::audio;
use crate::backend;
use crate::coded_bail;
use crate::errors::{CodedContext, ErrorCode};
use crate::models;
use crate::protocol::events;
use crate::recording::{Recording, Samples};
use crate::vad::{VadConfig, VadDetector, SAMPLE_RATE as VAD_SAMPLE_RATE};
use crate::{dtrace, dtrace_json};

// Capability-flag strings surfaced via `describe`: the single source of truth, so the engine,
// the TS CLI gate and the integration tests can't drift.

/// Capability flag for the opt-in written-form (ITN) pass on transcript text.
/// Not backend-gated — the pass
/// is pure Rust and behaves identically on CoreML and ONNX, so the flag exists
/// for engine-version skew only (#710).
pub const TRANSCRIBE_ITN_FEATURE: &str = "transcribe.itn";

/// Capability flag for `--asr cohere`: Cohere Transcribe 2.0 Nano runs through
/// FluidAudio, so only CoreML builds carry it.
pub const TRANSCRIBE_COHERE_FEATURE: &str = "transcribe.cohere";

/// Capability flag for GigaAM Multilingual v2, which `--asr auto` picks when it is installed.
pub const TRANSCRIBE_GIGAAM_FEATURE: &str = "transcribe.gigaam";

/// Capability flag for `transcribe --lang-id`: audio lang-id in the transcribing process, its result in the `asr` event.
pub const TRANSCRIBE_LANG_ID_FEATURE: &str = "transcribe.lang_id";
/// `transcribe --stdin-loop`: one Engine answers request after request with its models loaded.
pub const TRANSCRIBE_STDIN_LOOP_FEATURE: &str = "transcribe.stdin_loop";

/// Which speech model a Transcription runs on.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum AsrChoice {
    #[default]
    Parakeet,
    /// `language: None` lets the model detect it; the CLI checks the code before it gets here.
    Cohere { language: Option<String> },
    /// `hint` is a language code of the model, `auto`, or a mix such as `ru-en`.
    GigaAm { hint: String },
}

/// Duration at which the `Auto` VAD mode flips to VAD preprocessing.
/// Voice messages (<30 s) and short clips don't benefit; meetings and
/// lectures (>2 min) do.
const AUTO_VAD_MIN_SECONDS: f32 = 120.0;

/// File-size floor below which `Auto` mode skips the duration probe entirely.
/// Any audio <120 s at a plausible bitrate weighs well over this threshold;
/// the guard keeps the hot path cheap for voice messages and bounds MP3
/// worst-case probe cost (symphonia scans the file when a Xing header is
/// absent — can reach seconds on large CBR files).
const AUTO_VAD_MIN_FILE_SIZE: u64 = 200_000;

/// Conservative full-file ASR ceiling. NVIDIA's Parakeet model cards describe
/// full-attention single-pass inference as duration/memory-bound, with ~24
/// minutes as the upstream guidance before local attention or buffered
/// inference becomes the safe path. Kesha's local backends do not expose local
/// attention yet, so explicit `--no-vad` fails above this and Auto mode uses
/// fixed-window chunking when VAD is unavailable. The ONNX encoder fails above 400 s (#1773).
const FULL_FILE_SINGLE_PASS_MAX_SECONDS: f32 = if cfg!(portable) { 5.0 } else { 24.0 } * 60.0;

/// Fixed-window fallback used when long audio has no VAD-backed path. Keep
/// windows within the single-pass ceiling; overlap gives the model
/// a little boundary context, and the words both windows heard are printed once.
const FIXED_CHUNK_SECONDS: f32 = if cfg!(portable) { 5.0 } else { 10.0 } * 60.0;
const FIXED_CHUNK_OVERLAP_SECONDS: f32 = 5.0;

/// GigaAM drops words on longer passes; its own code refuses them too.
const GIGAAM_SINGLE_PASS_MAX_SECONDS: f32 = 30.0;

/// Shortest run of words allowed to anchor a seam splice. Below this a match
/// is as likely to be a coincidental phrase repeat as the re-transcribed
/// overlap, and splicing on it would drop real speech.
const SEAM_MIN_ANCHOR_WORDS: usize = 4;

/// Generous speaking rate used to size how many words on either side of a seam
/// may take part in a splice. Over-estimating only widens a bounded scan;
/// under-estimating would leave the overlap in the transcript twice.
const SEAM_WORDS_PER_SECOND: f32 = 3.0;

/// How many leading words of the new chunk an anchor may start past. A window
/// with no left context mangles its first token or two, but anything deeper is
/// a later phrase recurring — anchoring there deletes the real speech before it.
const SEAM_MAX_ANCHOR_SKIP_WORDS: usize = 3;

/// How many last words of the previous chunk may give way to the new chunk, which heard the same
/// audio with what follows it. More than that is a phrase that merely recurs.
const SEAM_MAX_REPLACED_WORDS: usize = 8;

const OPENING_MIN_SECONDS: f32 = 5.0;
const OPENING_MAX_SECONDS: f32 = 60.0;

const VAD_WINDOW_MAX_SECONDS: f32 = 10.0;
const GIGAAM_VAD_WINDOW_MAX_SECONDS: f32 = 20.0;
/// GigaAM drops whole phrases around a longer pause inside one pass (#2041).
const GIGAAM_MAX_PAUSE_SECONDS: f32 = 1.0;
const VAD_WINDOW_MIN_PAUSE_SECONDS: f32 = 0.3;
const VAD_WINDOW_EDGE_SILENCE_SECONDS: f32 = 0.5;

/// Caller-requested VAD behaviour.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VadMode {
    /// Use VAD when the audio looks long enough and the model is installed,
    /// otherwise skip it silently (with a one-time stderr hint if it would
    /// have helped but the model is missing).
    Auto,
    /// Force VAD on. Errors if the model isn't installed.
    On,
    /// Force VAD off regardless of duration or install state.
    Off,
}

impl VadMode {
    /// Derive the mode from the two mutually-exclusive CLI flags. `(true, true)`
    /// should be caught by clap's `conflicts_with` before we get here; we still
    /// resolve it deterministically (prefer `On`) rather than panicking.
    pub fn from_flags(vad: bool, no_vad: bool) -> Self {
        match (vad, no_vad) {
            (true, _) => Self::On,
            (_, true) => Self::Off,
            _ => Self::Auto,
        }
    }
}

/// `Default` lives with the type it's for. `TranscribeOptions::default()`
/// uses `Auto` so it matches the historical text-only `transcribe(_, Auto)`
/// behavior.
impl Default for VadMode {
    fn default() -> Self {
        Self::Auto
    }
}

/// Canonical input shape for [`transcribe_with_options`]. New flags should land here as fields, not as a new top-level wrapper.
#[derive(Debug, Clone, Default)]
pub struct TranscribeOptions {
    /// VAD preprocessing selector (Auto / On / Off).
    pub mode: VadMode,
    /// Rewrite spoken-form numbers, money, dates and times in the transcript
    /// to written form. Off by default (#710).
    pub itn: bool,
    /// The speech model; Parakeet unless the caller routed the audio elsewhere.
    pub asr: AsrChoice,
}

/// Pure decision function so the auto-trigger rules can be unit-tested
/// without ONNX, disk, or symphonia in the loop.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum VadDecision {
    Vad,
    Plain,
    PlainWithHint,
    ChunkedWithHint,
}

fn decide(mode: VadMode, duration_s: Option<f32>, vad_installed: bool) -> VadDecision {
    match mode {
        VadMode::On => VadDecision::Vad,
        VadMode::Off => VadDecision::Plain,
        VadMode::Auto => match duration_s {
            Some(d) if d >= AUTO_VAD_MIN_SECONDS && vad_installed => VadDecision::Vad,
            Some(d) if d >= FULL_FILE_SINGLE_PASS_MAX_SECONDS => VadDecision::ChunkedWithHint,
            Some(d) if d >= AUTO_VAD_MIN_SECONDS => VadDecision::PlainWithHint,
            // Unknown duration or short clip → plain, no hint.
            _ => VadDecision::Plain,
        },
    }
}

/// CoherePipeline.transcribeLong windows long audio itself; fixed windows would repeat words at
/// their seams, since the overlap trim needs whitespace-separated words that ja/zh lack.
fn for_asr(decision: VadDecision, asr: &AsrChoice) -> VadDecision {
    match (decision, asr) {
        (VadDecision::ChunkedWithHint, AsrChoice::Cohere { .. }) => VadDecision::PlainWithHint,
        (decision, _) => decision,
    }
}

fn decide_after_empty_plain(mode: VadMode, text: &str, vad_installed: bool) -> Option<VadDecision> {
    if mode != VadMode::Auto || !text.trim().is_empty() {
        return None;
    }
    Some(if vad_installed {
        VadDecision::Vad
    } else {
        VadDecision::PlainWithHint
    })
}

/// Opens the model of a choice.
pub type Load<'a> = dyn Fn(&AsrChoice) -> Result<Box<dyn backend::TranscribeBackend>> + 'a;

/// Canonical transcribe entry. New flags should land in [`TranscribeOptions`]
/// instead of growing a new top-level wrapper. `opened` is the backend of `opts.asr`, if the caller has it.
pub fn transcribe_with_options(
    audio_path: &str,
    opts: &TranscribeOptions,
    opened: Option<Box<dyn backend::TranscribeBackend>>,
    load: &Load,
) -> Result<String> {
    let TranscribeOptions { mode, itn, ref asr } = *opts;
    // Bail cleanly on unsupported containers / video-only files BEFORE
    // paying the 25 s+ ANE cold-load tax in `ensure_asr_installed` +
    // backend construction. Symphonia's error message names the
    // container and the failure mode; without this check the user sees
    // the FluidAudio wrapper's cryptic "Swift bridge error: Transcription
    // failed" ~25 s later (v1.16.0 validation against
    // `~/Downloads/assets_demo.webm` + three Zoom m4a samples). Cheap:
    // container-header read only, no frame scan.
    audio::ensure_audio_track(audio_path)?;

    let vad_dir = models::model_dir(models::ModelKind::Vad)?
        .to_string_lossy()
        .into_owned();
    let vad_installed = models::is_cached(models::ModelKind::Vad);

    if matches!(asr, AsrChoice::GigaAm { .. }) {
        let text = transcribe_gigaam(
            &Recording::load(Path::new(audio_path))?,
            mode,
            |samples| {
                ensure_vad_installed(Path::new(&vad_dir))?;
                detect_speech(samples, &vad_dir, VadConfig::default())
            },
            || load(asr),
        )?;
        return Ok(finalize_output(text, itn));
    }

    // `Auto` needs a duration probe for routing. `Off` probes too so explicit
    // full-file ASR is refused before any model is required, as a bad flag, for
    // media beyond the duration/memory-bound single-pass contract.
    let duration = match mode {
        VadMode::Auto | VadMode::Off => probe_duration_if_plausible(audio_path),
        _ => None,
    };
    validate_plain_transcribe_safety(mode, duration, vad_installed)?;

    if *asr == AsrChoice::Parakeet && opened.is_none() {
        ensure_asr_installed(models::cache_dir())?;
    }
    let decision = for_asr(decide(mode, duration, vad_installed), asr);
    // These decode the whole file before they need the model, so holding it would raise peak memory.
    let decodes_first = matches!(decision, VadDecision::Vad | VadDecision::ChunkedWithHint);
    let opened = opened.filter(|_| !decodes_first);
    let backend = || opened.map_or_else(|| load(asr), Ok);
    dtrace!(
        "asr::mode={mode:?} duration={:?} vad_installed={vad_installed} decision={decision:?}",
        duration
    );

    let text = match decision {
        VadDecision::Vad => {
            transcribe_via_vad(audio_path, backend, &vad_dir, VadConfig::default(), false)
        }
        VadDecision::Plain => {
            let mut be = backend()?;
            let plain = transcribe_plain(be.as_mut(), audio_path)?;
            match decide_after_empty_plain(mode, &plain, vad_installed) {
                Some(VadDecision::Vad) => {
                    dtrace!("asr::empty_plain_retry decision=Vad");
                    transcribe_via_vad(
                        audio_path,
                        move || Ok(be),
                        &vad_dir,
                        VadConfig::default(),
                        true,
                    )
                }
                Some(_) => {
                    events::warn(
                        events::W_VAD_NOT_INSTALLED,
                        "hint: the transcript is empty; if the audio has speech, `kesha install --vad` lets Kesha retry it in speech segments",
                    );
                    Ok(plain)
                }
                None => Ok(plain),
            }
        }
        VadDecision::PlainWithHint => {
            let secs = duration.unwrap_or(0.0);
            events::warn(
                events::W_VAD_NOT_INSTALLED,
                format!(
                    "hint: audio is {secs:.0}s; `kesha install --vad` would improve long-audio accuracy"
                ),
            );
            transcribe_plain(backend()?.as_mut(), audio_path)
        }
        VadDecision::ChunkedWithHint => {
            let secs = duration.unwrap_or(0.0);
            events::warn(
                events::W_VAD_NOT_INSTALLED,
                format!(
                    "hint: audio is {secs:.0}s; VAD is not installed, so Kesha is using fixed-window ASR chunks. \
                     Run `kesha install --vad` for better long-audio boundaries."
                ),
            );
            transcribe_chunked(audio_path, backend)
        }
    }?;

    Ok(finalize_output(text, itn))
}

/// ITN reads the whole transcript: piece by piece, a number cut between two windows stays in words (#710).
fn finalize_output(text: String, itn: bool) -> String {
    if itn {
        itn::normalize_text(&text)
    } else {
        text
    }
}

pub fn load_backend(asr: &AsrChoice) -> Result<Box<dyn backend::TranscribeBackend>> {
    let model_dir = match asr {
        AsrChoice::Parakeet => ensure_asr_installed(models::cache_dir())?,
        // They find their own models, so they must not need Parakeet installed.
        AsrChoice::Cohere { .. } | AsrChoice::GigaAm { .. } => std::path::PathBuf::new(),
    };
    create_timed_backend(&model_dir, asr)
}

fn create_timed_backend(
    model_dir: &Path,
    asr: &AsrChoice,
) -> Result<Box<dyn backend::TranscribeBackend>> {
    // A cold ASR load runs into tens of seconds; without a live event a wired-up spinner reads as a hang (Exploratory S8-8).
    if !backend::resident::holds(asr) {
        events::progress(Some("transcribe"), "loading the speech model");
    }
    let t0 = Instant::now();
    let be: Box<dyn backend::TranscribeBackend> = Box::new(backend::SilenceGuard(
        backend::resident::backend_for(model_dir, asr)?,
    ));
    let dt_ms = t0.elapsed().as_millis() as u64;
    dtrace!("asr::backend_loaded dt={dt_ms}ms");
    dtrace_json!("asr.backend_loaded", { "dt_ms": dt_ms });
    Ok(be)
}

/// Parakeet's transcript of the opening, read when detection is unsure, and Parakeet itself.
pub fn opening_text(
    audio_path: &str,
    load: &Load,
) -> Result<(String, Box<dyn backend::TranscribeBackend>)> {
    opening_text_on(
        audio_path,
        |samples| {
            let vad_dir = models::model_dir(models::ModelKind::Vad)?;
            detect_speech(samples, &vad_dir.to_string_lossy(), VadConfig::default())
        },
        || load(&AsrChoice::Parakeet),
    )
}

fn opening_text_on(
    audio_path: &str,
    detect: impl FnOnce(&[f32]) -> Result<Vec<(f32, f32)>>,
    load: impl FnOnce() -> Result<Box<dyn backend::TranscribeBackend>>,
) -> Result<(String, Box<dyn backend::TranscribeBackend>)> {
    let samples = audio::load_audio_truncated(
        audio_path,
        OPENING_MAX_SECONDS + crate::lang_id::MAX_SECONDS,
    )?;
    let mut be = load()?;
    let text = be.transcribe_samples(opening(&samples, detect))?;
    Ok((text, be))
}

/// Ten seconds from the first speech, or from the start when speech starts early or none is found.
fn opening(samples: &[f32], detect: impl FnOnce(&[f32]) -> Result<Vec<(f32, f32)>>) -> &[f32] {
    let at = |seconds: f32| ((seconds * VAD_SAMPLE_RATE as f32) as usize).min(samples.len());
    let spans = detect(&samples[..at(OPENING_MAX_SECONDS)]).unwrap_or_else(|err| {
        dtrace!("vad::first_speech failed: {err:#}");
        vec![]
    });
    let first = spans.first().map(|span| span.0);
    let start = first.filter(|s| *s >= OPENING_MIN_SECONDS).unwrap_or(0.0);
    &samples[at(start)..at(start + crate::lang_id::MAX_SECONDS)]
}

fn transcribe_plain(be: &mut dyn backend::TranscribeBackend, audio_path: &str) -> Result<String> {
    let t1 = Instant::now();
    let text = be.transcribe(Path::new(audio_path))?;
    dtrace!(
        "asr::transcribe.end dt={}ms chars={}",
        t1.elapsed().as_millis(),
        text.chars().count()
    );
    Ok(text)
}

/// One pass up to [`GIGAAM_SINGLE_PASS_MAX_SECONDS`] of decoded audio with no long pause, since a
/// header may give no length; other audio goes in the pieces of speech `detect` finds.
fn transcribe_gigaam<S: Samples + ?Sized>(
    samples: &S,
    mode: VadMode,
    detect: impl FnOnce(&S) -> Result<Vec<(f32, f32)>>,
    backend: impl FnOnce() -> Result<Box<dyn backend::TranscribeBackend>>,
) -> Result<String> {
    if samples.is_empty() {
        backend::ensure_transcribable(&[])?;
    }
    let seconds = samples.len() as f32 / VAD_SAMPLE_RATE as f32;
    let too_long = seconds > GIGAAM_SINGLE_PASS_MAX_SECONDS;
    if too_long && mode == VadMode::Off {
        return Err(anyhow::anyhow!(
            "refusing --no-vad: GigaAM takes at most {GIGAAM_SINGLE_PASS_MAX_SECONDS:.0} seconds \
             in a single pass and this audio is {seconds:.1}s"
        ))
        .coded_with_hint(
            ErrorCode::InvalidArg,
            "drop `--no-vad`, or pass `--asr parakeet` for a single pass",
        );
    }
    let spans = match mode {
        VadMode::Off => vec![],
        VadMode::Auto if !too_long => detect(samples).unwrap_or_else(|err| {
            dtrace!("vad::pauses failed: {err:#}");
            vec![]
        }),
        _ => detect(samples)?,
    };
    let has_long_pause = spans
        .windows(2)
        .any(|pair| pair[1].0 - pair[0].1 > GIGAAM_MAX_PAUSE_SECONDS);
    if !too_long && mode != VadMode::On && !has_long_pause {
        return backend()?.transcribe_samples(&samples.read(0..samples.len())?);
    }
    if spans.is_empty() {
        events::warn(
            events::W_VAD_NO_SPEECH,
            "warning: VAD found no speech, so the transcript is empty (the audio may be silent, or its speech quieter than the VAD threshold)",
        );
        return Ok(String::new());
    }
    let windows = pack_vad_windows(
        &spans,
        GIGAAM_VAD_WINDOW_MAX_SECONDS,
        VAD_WINDOW_MIN_PAUSE_SECONDS,
        GIGAAM_MAX_PAUSE_SECONDS,
    );
    let parts = split_into_equal_parts(&windows, GIGAAM_SINGLE_PASS_MAX_SECONDS, 0.0);
    let mut be = backend()?;
    if too_long {
        be.expect_long_audio();
    }
    transcribe_spans(&parts, samples, VAD_SAMPLE_RATE as f32, |slice| {
        be.transcribe_samples(slice)
    })
}

fn transcribe_chunked(
    audio_path: &str,
    backend: impl FnOnce() -> Result<Box<dyn backend::TranscribeBackend>>,
) -> Result<String> {
    let t_audio = Instant::now();
    let samples = Recording::load(Path::new(audio_path))?;
    dtrace!(
        "chunked::audio_loaded dt={}ms samples={}",
        t_audio.elapsed().as_millis(),
        samples.len()
    );

    let mut be = backend()?;

    transcribe_chunked_samples(&samples, &mut |slice| be.transcribe_samples(slice))
}

fn detect_speech(
    samples: &(impl Samples + ?Sized),
    vad_dir: &str,
    cfg: VadConfig,
) -> Result<Vec<(f32, f32)>> {
    let t_vad = Instant::now();
    let vad_path = Path::new(vad_dir).join("silero_vad.onnx");
    let mut vad = VadDetector::load(&vad_path).context("load Silero VAD")?;
    let spans = vad.detect_segments(samples, cfg)?;
    dtrace!(
        "vad::detect dt={}ms segments={}",
        t_vad.elapsed().as_millis(),
        spans.len()
    );
    Ok(spans)
}

/// VAD-preprocessed transcription: segment the audio with Silero VAD,
/// transcribe each speech span independently, stitch with spaces.
///
/// All-silence inputs fall back to a single full-file pass for short/medium
/// clips, or fixed-window chunking for very long audio, so a misconfigured
/// threshold never silently drops input and never forces unsafe full-file ASR.
fn transcribe_via_vad(
    audio_path: &str,
    backend: impl FnOnce() -> Result<Box<dyn backend::TranscribeBackend>>,
    vad_dir: &str,
    cfg: VadConfig,
    after_empty_plain: bool,
) -> Result<String> {
    ensure_vad_installed(Path::new(vad_dir))?;

    let t_audio = Instant::now();
    let samples = Recording::load(Path::new(audio_path))?;
    dtrace!(
        "vad::audio_loaded dt={}ms samples={}",
        t_audio.elapsed().as_millis(),
        samples.len()
    );

    let spans = detect_speech(&samples, vad_dir, cfg)?;

    let mut be = backend()?;

    if spans.is_empty() {
        let min_speech_samples =
            (cfg.min_speech_ms as u64 * VAD_SAMPLE_RATE as u64 / 1000) as usize;
        // #275 D7: surface the input duration + threshold the segmenter
        // saw when it concluded "no speech". With the prior `vad::detect
        // segments=0` line, this gives the user enough to tell "the audio
        // is actually silent" from "the threshold is too aggressive".
        let total_secs = samples.len() as f32 / VAD_SAMPLE_RATE as f32;
        dtrace!(
            "vad::all_silence total_secs={:.1} min_speech_ms={} threshold={:.2}",
            total_secs,
            cfg.min_speech_ms,
            cfg.threshold
        );
        // The plain pass already read the whole file and heard nothing; a second
        // full-file pass only invents text ("Thank you." on silence).
        if after_empty_plain {
            return Ok(String::new());
        }
        if samples.len() >= min_speech_samples {
            if total_secs >= FULL_FILE_SINGLE_PASS_MAX_SECONDS {
                events::warn(
                    events::W_VAD_NO_SPEECH,
                    "warning: VAD produced no speech segments for very long audio; using fixed-window ASR chunks instead of unsafe full-file ASR",
                );
                return transcribe_chunked_samples(&samples, &mut |slice| {
                    be.transcribe_samples(slice)
                });
            } else {
                events::warn(
                    events::W_VAD_NO_SPEECH,
                    "warning: VAD produced no speech segments; transcribing full file (the audio may be silent, or its speech quieter than the VAD threshold)",
                );
            }
        }
        // Not transcribe_samples: CoreML zero-pads sub-1.5 s audio and hears "Thank you." in silence (#1535).
        return be.transcribe(Path::new(audio_path));
    }

    transcribe_speech(&spans, &samples, be.as_mut())
}

fn transcribe_speech(
    speech: &[(f32, f32)],
    samples: &(impl Samples + Sync + ?Sized),
    be: &mut dyn backend::TranscribeBackend,
) -> Result<String> {
    let mut windows = pack_vad_windows(
        speech,
        VAD_WINDOW_MAX_SECONDS,
        VAD_WINDOW_MIN_PAUSE_SECONDS,
        f32::INFINITY,
    );
    // FluidAudio cuts long audio itself.
    if cfg!(portable) {
        windows = split_into_equal_parts(
            &windows,
            FULL_FILE_SINGLE_PASS_MAX_SECONDS,
            FIXED_CHUNK_OVERLAP_SECONDS,
        );
    }
    let sr = VAD_SAMPLE_RATE as f32;
    let mut text = None;
    if windows.len() > 1 {
        be.with_shared(&mut |transcribe| {
            text = Some(transcribe_spans_two_at_once(
                &windows, samples, sr, transcribe,
            ));
        });
    }
    text.unwrap_or_else(|| {
        transcribe_spans(&windows, samples, sr, |slice| be.transcribe_samples(slice))
    })
}

/// The texts of the VAD spans in order, joined with a space.
/// Pure function: takes the spans + a transcribe callback so unit tests can
/// drive it without spinning up an ONNX model. Empty / failed spans are
/// dropped (with a stderr warning on failure), but a run with no span transcribed fails.
fn transcribe_spans<F>(
    spans: &[(f32, f32)],
    samples: &(impl Samples + ?Sized),
    sr: f32,
    transcribe_span: F,
) -> Result<String>
where
    F: FnMut(&[f32]) -> Result<String>,
{
    let queue = Mutex::new((0..spans.len(), samples));
    join_spans(
        transcribe_queued(&queue, spans, sr, transcribe_span)?,
        spans,
    )
}

/// As [`transcribe_spans`], on this thread and one more.
fn transcribe_spans_two_at_once(
    spans: &[(f32, f32)],
    samples: &(impl Samples + Sync + ?Sized),
    sr: f32,
    transcribe: &backend::SharedTranscribe,
) -> Result<String> {
    let queue = Mutex::new((0..spans.len(), samples));
    let work = || transcribe_queued(&queue, spans, sr, transcribe);
    let (here, there) = std::thread::scope(|scope| {
        let there = scope.spawn(work);
        (work(), there.join())
    });
    let mut texts = here?;
    texts.extend(there.unwrap_or_else(|panic| std::panic::resume_unwind(panic))?);
    join_spans(texts, spans)
}

/// Takes spans off `queue` until it is empty; each text comes with the index of its span.
/// The samples share the lock because a `Recording` seeks one file for every read.
fn transcribe_queued<S: Samples + ?Sized>(
    queue: &Mutex<(Range<usize>, &S)>,
    spans: &[(f32, f32)],
    sr: f32,
    mut transcribe_span: impl FnMut(&[f32]) -> Result<String>,
) -> Result<Vec<(usize, Result<String>)>> {
    let mut texts = Vec::new();
    loop {
        let mut queued = queue.lock().unwrap();
        let samples = queued.1;
        let Some(index) = queued.0.next() else {
            return Ok(texts);
        };
        let (start_s, end_s) = spans[index];
        events::progress(
            Some("transcribe"),
            format!("transcribing segment {} of {}", index + 1, spans.len()),
        );
        let start = (start_s * sr) as usize;
        let end = ((end_s * sr) as usize).min(samples.len());
        if start >= end {
            continue;
        }
        let slice = samples.read(start..end)?;
        drop(queued);
        let t = Instant::now();
        let text = transcribe_span(&slice);
        match &text {
            Ok(text) => {
                dtrace!(
                    "vad::segment dt={}ms range={:.2}-{:.2}s chars={}",
                    t.elapsed().as_millis(),
                    start_s,
                    end_s,
                    text.chars().count()
                );
            }
            Err(e) => {
                // One failing segment shouldn't kill the whole transcript.
                events::warn(
                    events::W_GENERIC,
                    format!("warning: VAD segment {start_s:.2}-{end_s:.2}s failed: {e}"),
                );
            }
        }
        texts.push((index, text));
    }
}

fn join_spans(mut texts: Vec<(usize, Result<String>)>, spans: &[(f32, f32)]) -> Result<String> {
    texts.sort_by_key(|(index, _)| *index);
    let mut out: Vec<String> = Vec::with_capacity(texts.len());
    let mut any_transcribed = false;
    let mut last_failure = None;
    let mut heard_until = f32::NEG_INFINITY;
    for (index, text) in texts {
        match text {
            Ok(text) => {
                any_transcribed = true;
                push_after_seam(&mut out, &mut heard_until, &text, spans[index]);
            }
            Err(e) => last_failure = Some(e),
        }
    }
    match last_failure {
        Some(e) if !any_transcribed => Err(e)
            .context("transcribing every VAD segment failed")
            .coded(ErrorCode::TranscribeFailed),
        _ => Ok(out.join(" ")),
    }
}

/// Each part but the last ends `overlap_s` after the next one starts.
fn split_into_equal_parts(
    windows: &[(f32, f32)],
    max_part_s: f32,
    overlap_s: f32,
) -> Vec<(f32, f32)> {
    windows
        .iter()
        .flat_map(|&(start, end)| {
            let new_audio = end - start - overlap_s;
            let count = (new_audio / (max_part_s - overlap_s)).ceil().max(1.0) as usize;
            let step = new_audio / count as f32;
            (0..count).map(move |k| {
                let part_end = if k + 1 == count {
                    end
                } else {
                    start + step * (k + 1) as f32 + overlap_s
                };
                (start + step * k as f32, part_end)
            })
        })
        .collect()
}

fn pack_vad_windows(
    spans: &[(f32, f32)],
    max_window_s: f32,
    min_pause_s: f32,
    max_pause_s: f32,
) -> Vec<(f32, f32)> {
    let lead = |k: usize| match k {
        0 => spans[0].0,
        _ => {
            ((spans[k - 1].1 + spans[k].0) / 2.0).max(spans[k].0 - VAD_WINDOW_EDGE_SILENCE_SECONDS)
        }
    };
    let trail = |k: usize| match spans.get(k + 1) {
        None => spans[k].1,
        Some(next) => {
            ((spans[k].1 + next.0) / 2.0).min(spans[k].1 + VAD_WINDOW_EDGE_SILENCE_SECONDS)
        }
    };
    let ends_at_pause = |k: usize| {
        spans
            .get(k + 1)
            .is_none_or(|next| next.0 - spans[k].1 >= min_pause_s)
    };

    let mut windows = Vec::new();
    let mut first = 0;
    while first < spans.len() {
        let start = lead(first);
        let mut last = first;
        let mut last_at_pause = None;
        for k in first..spans.len() {
            let cut = k > first && spans[k].0 - spans[k - 1].1 > max_pause_s;
            if cut || trail(k) - start > max_window_s {
                break;
            }
            last = k;
            if ends_at_pause(k) {
                last_at_pause = Some(k);
            }
        }
        let last = last_at_pause.unwrap_or(last);
        let (speech_start, speech_end) = (spans[first].0, spans[last].1);
        let start = start.max(speech_end - max_window_s).min(speech_start);
        let end = trail(last).min(start + max_window_s).max(speech_end);
        windows.push((start, end));
        first = last + 1;
    }
    windows
}

fn transcribe_chunked_samples<F>(
    samples: &(impl Samples + ?Sized),
    transcribe_chunk: &mut F,
) -> Result<String>
where
    F: FnMut(&[f32]) -> Result<String>,
{
    let texts = build_chunked_output_segments(
        samples,
        VAD_SAMPLE_RATE as f32,
        FIXED_CHUNK_SECONDS,
        FIXED_CHUNK_OVERLAP_SECONDS,
        transcribe_chunk,
    )?;
    Ok(texts.join(" "))
}

fn build_chunked_output_segments<F>(
    samples: &(impl Samples + ?Sized),
    sr: f32,
    chunk_seconds: f32,
    overlap_seconds: f32,
    mut transcribe_chunk: F,
) -> Result<Vec<String>>
where
    F: FnMut(&[f32]) -> Result<String>,
{
    let windows = fixed_chunk_windows(samples.len(), sr, chunk_seconds, overlap_seconds);
    let mut out: Vec<String> = Vec::with_capacity(windows.len());
    let mut heard_until = f32::NEG_INFINITY;

    for window in windows {
        let slice = samples.read(window.input_start..window.input_end)?;
        let t = Instant::now();
        let text = transcribe_chunk(&slice)
            .with_context(|| {
                format!(
                    "transcribing {:.2}-{:.2}s of the audio failed",
                    window.output_start_s, window.output_end_s
                )
            })
            .coded(ErrorCode::TranscribeFailed)?;
        dtrace!(
            "chunked::segment dt={}ms range={:.2}-{:.2}s chars={}",
            t.elapsed().as_millis(),
            window.output_start_s,
            window.output_end_s,
            text.chars().count()
        );
        let heard = (window.input_start as f32 / sr, window.output_end_s);
        push_after_seam(&mut out, &mut heard_until, &text, heard);
    }

    Ok(out)
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct ChunkWindow {
    input_start: usize,
    input_end: usize,
    output_start_s: f32,
    output_end_s: f32,
}

fn fixed_chunk_windows(
    total_samples: usize,
    sr: f32,
    chunk_seconds: f32,
    overlap_seconds: f32,
) -> Vec<ChunkWindow> {
    if total_samples == 0 || sr <= 0.0 || chunk_seconds <= 0.0 {
        return vec![];
    }

    let chunk_samples = ((chunk_seconds * sr).round() as usize).max(1);
    let overlap_samples =
        ((overlap_seconds.max(0.0) * sr).round() as usize).min(chunk_samples.saturating_sub(1));
    let step = chunk_samples.saturating_sub(overlap_samples).max(1);

    let mut windows = Vec::new();
    let mut start = 0usize;
    while start < total_samples {
        let end = start.saturating_add(chunk_samples).min(total_samples);
        let output_start = if windows.is_empty() {
            start
        } else {
            start.saturating_add(overlap_samples).min(end)
        };
        if output_start < end {
            windows.push(ChunkWindow {
                input_start: start,
                input_end: end,
                output_start_s: output_start as f32 / sr,
                output_end_s: end as f32 / sr,
            });
        }
        if end == total_samples {
            break;
        }
        start = start.saturating_add(step);
    }
    windows
}

/// Adds `text`, heard from `start_s` to `end_s`, to `out`, whose last text was heard until
/// `heard_until`; the words both heard are kept once.
fn push_after_seam(
    out: &mut Vec<String>,
    heard_until: &mut f32,
    text: &str,
    (start_s, end_s): (f32, f32),
) {
    let mut text = text.trim();
    if text.is_empty() {
        return;
    }
    let overlap_s = *heard_until - start_s;
    if let Some(previous) = out.last_mut().filter(|_| overlap_s > 0.0) {
        let (kept, rest) = splice_seam(previous, text, seam_word_budget(overlap_s));
        previous.truncate(kept);
        text = rest;
    }
    if !text.is_empty() {
        out.push(text.to_string());
    }
    *heard_until = end_s;
}

/// How many words on either side of a seam may take part in a splice.
fn seam_word_budget(overlap_seconds: f32) -> usize {
    ((overlap_seconds.max(0.0) * SEAM_WORDS_PER_SECOND * 2.0).ceil() as usize)
        .max(SEAM_MIN_ANCHOR_WORDS * 2)
}

/// One whitespace-delimited token plus its case- and punctuation-folded
/// comparison key. `end` spans the raw token, so splicing just past a matched
/// word also carries its trailing punctuation.
struct SeamWord {
    end: usize,
    key: String,
}

fn seam_words(text: &str) -> Vec<SeamWord> {
    let mut out = Vec::new();
    let mut start: Option<usize> = None;
    let push = |start: usize, end: usize, out: &mut Vec<SeamWord>| {
        let key = text[start..end]
            .trim_matches(|c: char| !c.is_alphanumeric())
            .to_lowercase();
        if !key.is_empty() {
            out.push(SeamWord { end, key });
        }
    };
    for (i, c) in text.char_indices() {
        match (c.is_whitespace(), start) {
            (true, Some(s)) => {
                push(s, i, &mut out);
                start = None;
            }
            (false, None) => start = Some(i),
            _ => {}
        }
    }
    if let Some(s) = start {
        push(s, text.len(), &mut out);
    }
    out
}

/// Where to cut two texts that both heard the audio around a seam: how many bytes of `previous`
/// to keep and the rest of `current`, verbatim. The cut is at the end of the longest run of words
/// they share. `previous` may lose a few words after it, since its audio stops there, often
/// mid-word ("…for the new author" where `current` has "authentication").
///
/// Matching is word-granular on purpose. A byte-granular cut splits words at
/// the seam ("operational" spliced onto "…the operation" leaves "al") and can
/// swallow a whole word whose spelling merely ends the previous chunk
/// ("…the cooperation" eats the "operation" that follows) — the two failure
/// shapes upstream FluidAudio fixed in its own seam merge (#683/#688/#759).
/// When nothing anchors, both are kept whole: a duplicated seam
/// phrase is recoverable by a reader, a dropped one is not.
fn splice_seam<'a>(previous: &str, current: &'a str, budget: usize) -> (usize, &'a str) {
    let all_prev = seam_words(previous);
    let prev = &all_prev[all_prev.len().saturating_sub(budget)..];
    let cur = seam_words(current);

    let longest = (0..=SEAM_MAX_REPLACED_WORDS.min(prev.len()))
        .rev()
        .filter_map(|replaced| {
            let kept = &prev[..prev.len() - replaced];
            let (words, cur_end) = find_anchor(kept, &cur, budget)?;
            Some((words, kept[kept.len() - 1].end, cur_end))
        })
        .max_by_key(|&(words, ..)| words);
    match longest {
        Some((_, kept, cur_end)) => match current[cur_end..].trim_start() {
            "" => (previous.len(), ""),
            rest => (kept, rest),
        },
        None => (previous.len(), current),
    }
}

/// Find the longest run of words that both ends `prev` and starts within the
/// first few words of `cur`: its length and the byte where it ends in `cur`.
fn find_anchor(prev: &[SeamWord], cur: &[SeamWord], budget: usize) -> Option<(usize, usize)> {
    let limit = budget.min(cur.len());
    let max_n = prev.len().min(limit);
    if max_n < SEAM_MIN_ANCHOR_WORDS {
        return None;
    }
    for n in (SEAM_MIN_ANCHOR_WORDS..=max_n).rev() {
        let anchor = &prev[prev.len() - n..];
        // One word repeated matches anywhere inside its own run, so it cannot
        // say where the overlap ends.
        if anchor.iter().all(|w| w.key == anchor[0].key) {
            continue;
        }
        for j in 0..=(limit - n).min(SEAM_MAX_ANCHOR_SKIP_WORDS) {
            if cur[j..j + n]
                .iter()
                .map(|w| &w.key)
                .eq(anchor.iter().map(|w| &w.key))
            {
                return Some((n, cur[j + n - 1].end));
            }
        }
    }
    None
}

/// Probe audio duration for the `Auto` decision, gated on a cheap
/// file-size floor. Files too small to plausibly be ≥ 120 s skip the
/// probe entirely. Probe failures log via `dtrace!` and return `None`
/// — the decode path will surface the real error, if any, shortly.
fn probe_duration_if_plausible(path: &str) -> Option<f32> {
    if let Ok(meta) = std::fs::metadata(path) {
        if meta.len() < AUTO_VAD_MIN_FILE_SIZE {
            return None;
        }
    }
    match audio::probe_duration_seconds(path) {
        Ok(d) => d,
        Err(e) => {
            dtrace!("asr::probe_failed path={path} err={e}");
            None
        }
    }
}

fn validate_plain_transcribe_safety(
    mode: VadMode,
    duration_s: Option<f32>,
    vad_installed: bool,
) -> Result<()> {
    if mode != VadMode::Off {
        return Ok(());
    }

    let Some(duration_s) = duration_s else {
        return Ok(());
    };
    if duration_s < FULL_FILE_SINGLE_PASS_MAX_SECONDS {
        return Ok(());
    }

    let action = if vad_installed {
        "omit --no-vad so Kesha can segment the file with VAD"
    } else {
        "run `kesha install --vad`, then rerun without --no-vad"
    };
    coded_bail!(
        ErrorCode::InvalidArg,
        "refusing --no-vad for very long audio \
         (detected {duration_s:.0}s; single-pass limit is {FULL_FILE_SINGLE_PASS_MAX_SECONDS:.0}s). \
         Parakeet full-file ASR is duration/memory-bound; {action}."
    );
}

/// Returns the cached ASR model dir or bails with the install hint. Takes the
/// cache-root resolution rather than reading it, so a null home surfaces as the
/// coded `E_INTERNAL` #953 established instead of "no models installed" (#969).
pub(crate) fn ensure_asr_installed(
    cache: Result<std::path::PathBuf>,
) -> Result<std::path::PathBuf> {
    let dir = models::model_dir_at(models::ModelKind::Asr, &cache?);
    if !models::is_cached_in(models::ModelKind::Asr, &dir) {
        #[cfg(feature = "coreml")]
        let checked = models::fluidaudio_asr_dir()?;
        #[cfg(not(feature = "coreml"))]
        let checked = dir.clone();
        coded_bail!(
            ErrorCode::ModelMissing,
            "No transcription models installed in {}. Run: kesha install",
            checked.display()
        );
    }
    Ok(dir)
}

pub(crate) fn ensure_vad_installed(vad_dir: &Path) -> Result<()> {
    if !models::is_cached_in(models::ModelKind::Vad, vad_dir) {
        coded_bail!(
            ErrorCode::ModelMissing,
            "VAD model not installed in {}. Run: kesha install --vad",
            vad_dir.display()
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn vad_gate_reports_a_missing_model_with_its_path_and_install_hint() {
        let tmp = tempfile::tempdir().expect("temp vad dir");
        let err = ensure_vad_installed(tmp.path()).expect_err("an empty dir holds no VAD model");
        assert_eq!(crate::errors::code_of(&err), ErrorCode::ModelMissing);
        let msg = format!("{err:#}");
        assert!(
            msg.contains(&tmp.path().display().to_string()) && msg.contains("kesha install --vad"),
            "missing VAD model must name its path and the install command: {msg}"
        );
    }

    /// Write a 16-bit PCM mono WAV of `seconds` silence. Symphonia's probe
    /// reads `n_frames` from the WAV data-chunk size, so these files produce
    /// real durations without needing an audio-generation crate. The actual
    /// samples are zeros — a proper file, not a spoofed header, so the
    /// file-size guard in `probe_duration_if_plausible` sees real bytes.
    fn write_silent_pcm16_wav(
        path: &std::path::Path,
        seconds: u32,
        sample_rate: u32,
    ) -> std::io::Result<()> {
        let n_samples = (seconds as u64) * (sample_rate as u64);
        let data_bytes = (n_samples * 2) as u32;
        let mut f = std::fs::File::create(path)?;
        f.write_all(b"RIFF")?;
        f.write_all(&(36u32 + data_bytes).to_le_bytes())?;
        f.write_all(b"WAVE")?;
        f.write_all(b"fmt ")?;
        f.write_all(&16u32.to_le_bytes())?;
        f.write_all(&1u16.to_le_bytes())?;
        f.write_all(&1u16.to_le_bytes())?;
        f.write_all(&sample_rate.to_le_bytes())?;
        f.write_all(&(sample_rate * 2).to_le_bytes())?;
        f.write_all(&2u16.to_le_bytes())?;
        f.write_all(&16u16.to_le_bytes())?;
        f.write_all(b"data")?;
        f.write_all(&data_bytes.to_le_bytes())?;
        let zeros = vec![0u8; (n_samples * 2) as usize];
        f.write_all(&zeros)?;
        Ok(())
    }

    #[test]
    fn probe_duration_reports_seconds_for_long_wav() {
        let tmp = tempfile::Builder::new()
            .prefix("kesha-auto-vad-long-")
            .suffix(".wav")
            .tempfile()
            .unwrap();
        write_silent_pcm16_wav(tmp.path(), 121, 16_000).unwrap();
        let duration = probe_duration_if_plausible(tmp.path().to_str().unwrap());
        let secs = duration.expect("long WAV should probe to Some duration");
        assert!((120.0..122.0).contains(&secs), "expected ~121s, got {secs}");
    }

    #[test]
    fn probe_skipped_for_files_below_size_guard() {
        // 1 s of 16 kHz PCM = ~32 KB, well below the 200 KB guard → probe skips symphonia entirely.
        let tmp = tempfile::Builder::new()
            .prefix("kesha-auto-vad-tiny-")
            .suffix(".wav")
            .tempfile()
            .unwrap();
        write_silent_pcm16_wav(tmp.path(), 1, 16_000).unwrap();
        assert!(std::fs::metadata(tmp.path()).unwrap().len() < AUTO_VAD_MIN_FILE_SIZE);
        assert_eq!(
            probe_duration_if_plausible(tmp.path().to_str().unwrap()),
            None,
        );
    }

    #[test]
    fn probe_returns_none_for_missing_or_invalid_file() {
        assert_eq!(
            probe_duration_if_plausible("/nonexistent/path/to/audio.wav"),
            None
        );
    }

    #[test]
    fn no_vad_rejects_very_long_plain_runs() {
        let err = validate_plain_transcribe_safety(
            VadMode::Off,
            Some(FULL_FILE_SINGLE_PASS_MAX_SECONDS + 1.0),
            true,
        )
        .expect_err("very long --no-vad should be rejected before backend load");
        assert!(err.to_string().contains("refusing --no-vad"), "{err}");
        assert!(err.to_string().contains("omit --no-vad"), "{err}");
        assert!(err.to_string().contains("duration/memory-bound"), "{err}");
    }

    #[test]
    fn no_vad_rejection_points_at_vad_install_when_missing() {
        let err = validate_plain_transcribe_safety(
            VadMode::Off,
            Some(FULL_FILE_SINGLE_PASS_MAX_SECONDS + 1.0),
            false,
        )
        .expect_err("very long --no-vad should explain missing VAD");
        assert!(err.to_string().contains("kesha install --vad"), "{err}");
    }

    #[test]
    fn plain_safety_allows_short_or_auto_or_unknown_duration_runs() {
        assert!(
            validate_plain_transcribe_safety(
                VadMode::Off,
                Some(FULL_FILE_SINGLE_PASS_MAX_SECONDS - 1.0),
                true,
            )
            .is_ok(),
            "short --no-vad runs should still be allowed"
        );
        assert!(
            validate_plain_transcribe_safety(
                VadMode::Auto,
                Some(FULL_FILE_SINGLE_PASS_MAX_SECONDS + 1.0),
                true,
            )
            .is_ok(),
            "Auto mode should route through the VAD/chunked decision path"
        );
        assert!(
            validate_plain_transcribe_safety(VadMode::Off, None, true).is_ok(),
            "unknown duration should not fail before the backend can report the real error"
        );
    }

    #[test]
    fn fixed_windows_cover_new_audio_once_with_overlap_context() {
        let windows = fixed_chunk_windows(30, 10.0, 1.0, 0.2);
        assert_eq!(
            windows,
            vec![
                ChunkWindow {
                    input_start: 0,
                    input_end: 10,
                    output_start_s: 0.0,
                    output_end_s: 1.0,
                },
                ChunkWindow {
                    input_start: 8,
                    input_end: 18,
                    output_start_s: 1.0,
                    output_end_s: 1.8,
                },
                ChunkWindow {
                    input_start: 16,
                    input_end: 26,
                    output_start_s: 1.8,
                    output_end_s: 2.6,
                },
                ChunkWindow {
                    input_start: 24,
                    input_end: 30,
                    output_start_s: 2.6,
                    output_end_s: 3.0,
                },
            ]
        );
    }

    #[test]
    fn chunked_segments_trim_overlap() {
        let samples = vec![0.0_f32; 30];
        let mut call = 0usize;
        let segs = build_chunked_output_segments(&samples, 10.0, 1.0, 0.2, |_slice| {
            call += 1;
            match call {
                1 => Ok("hello there over the wire".to_string()),
                2 => Ok("there over the wire world".to_string()),
                3 => Ok(String::new()),
                4 => Ok("tail".to_string()),
                _ => unreachable!(),
            }
        })
        .unwrap();

        assert_eq!(segs, ["hello there over the wire", "world", "tail"]);
    }

    #[test]
    fn a_window_that_fails_fails_the_run_and_names_the_lost_part() {
        let samples = vec![0.0_f32; 30];
        let mut call = 0usize;
        let err = build_chunked_output_segments(&samples, 10.0, 1.0, 0.2, |_slice| {
            call += 1;
            if call == 2 {
                anyhow::bail!("backend unavailable");
            }
            Ok(format!("text {call}"))
        })
        .unwrap_err();
        assert_eq!(
            format!("{err:#}"),
            "transcribing 1.00-1.80s of the audio failed: backend unavailable"
        );
        assert_eq!(crate::errors::code_of(&err), ErrorCode::TranscribeFailed);
    }

    #[test]
    fn chunked_segments_are_trimmed_and_skip_empty_transcriptions() {
        let samples = vec![0.0_f32; 12];
        let mut call = 0usize;
        let segs = build_chunked_output_segments(&samples, 10.0, 1.0, 0.2, |_slice| {
            call += 1;
            if call == 1 {
                Ok("   ".to_string())
            } else {
                Ok(" spoken tail  ".to_string())
            }
        })
        .unwrap();
        assert_eq!(segs, ["spoken tail"]);
    }

    #[test]
    fn a_window_after_an_empty_one_is_not_joined_to_the_window_before_it() {
        let mut heard = [
            "we say it again today please",
            "",
            "we say it again tomorrow",
        ]
        .into_iter();
        let samples = vec![0.0; 26 * 16_000];
        let texts = build_chunked_output_segments(&samples, 16_000.0, 12.0, 5.0, |_| {
            Ok(heard.next().unwrap().to_string())
        });
        assert_eq!(
            texts.unwrap(),
            ["we say it again today please", "we say it again tomorrow"]
        );
    }

    #[test]
    fn chunked_segments_handle_multibyte_transcripts_without_panicking() {
        let samples = vec![0.0_f32; 30];
        let long_ru = "я".repeat(300);
        let mut call = 0usize;
        let segs = build_chunked_output_segments(&samples, 10.0, 1.0, 0.2, |_slice| {
            call += 1;
            Ok(match call {
                1 => long_ru.clone(),
                2 => "привет".to_string(),
                3 => "мир".to_string(),
                _ => "конец".to_string(),
            })
        })
        .expect("cyrillic transcripts must not panic while trimming overlap");

        assert_eq!(segs.len(), 4);
        assert_eq!(segs[0], long_ru);
        assert_eq!(segs[3], "конец");
    }

    #[test]
    fn chunked_segments_splice_a_cyrillic_seam() {
        let samples = vec![0.0_f32; 30];
        let mut call = 0usize;
        let segs = build_chunked_output_segments(&samples, 10.0, 1.0, 0.2, |_slice| {
            call += 1;
            Ok(match call {
                1 => "давайте начнём с обзора текущих задач",
                2 => "с обзора текущих задач а потом обсудим план",
                3 => "а потом обсудим план и на этом всё",
                _ => "и на этом всё спасибо",
            }
            .to_string())
        })
        .expect("cyrillic seams must splice");

        assert_eq!(
            segs,
            [
                "давайте начнём с обзора текущих задач",
                "а потом обсудим план",
                "и на этом всё",
                "спасибо",
            ]
        );
    }

    #[test]
    fn spans_are_joined_in_order() {
        let spans = vec![(0.5, 1.5), (2.0, 3.5), (4.0, 5.2)];
        let samples = seconds_as_samples(16_000 * 6);
        let text = transcribe_spans(&spans, &samples, 16_000.0, |slice| {
            Ok(format!("from {}", slice[0]))
        });
        assert_eq!(text.unwrap(), "from 0 from 2 from 4");
    }

    #[test]
    fn spans_are_trimmed_and_empty_ones_skipped() {
        let spans = vec![(0.5, 1.5), (2.0, 3.5), (4.0, 5.2)];
        let samples = vec![0.0_f32; 16_000 * 6];
        let mut call = 0;
        let text = transcribe_spans(&spans, &samples, 16_000.0, |_| {
            call += 1;
            if call == 2 {
                Ok("  ".to_string())
            } else {
                Ok(format!("  utterance {call} "))
            }
        });
        assert_eq!(text.unwrap(), "utterance 1 utterance 3");
    }

    #[test]
    fn zero_length_spans_are_skipped() {
        // Spans where `start_s * sr >= samples_len` should be silently dropped
        // rather than panicking on the slice bounds.
        let spans = vec![(0.5, 0.5), (10.0, 11.0)];
        let samples = vec![0.0_f32; 16_000];
        let text = transcribe_spans(&spans, &samples, 16_000.0, |_| Ok(String::from("ignore")));
        assert_eq!(text.unwrap(), "");
    }

    #[test]
    fn a_run_whose_every_span_fails_is_an_error() {
        let samples = vec![0.0_f32; 16_000 * 6];
        for spans in [&[(0.5, 1.5)][..], &[(0.5, 1.5), (2.0, 3.5)]] {
            let error = transcribe_spans(spans, &samples, 16_000.0, |_| {
                Err(anyhow::anyhow!("encoder broke"))
            })
            .expect_err("no span was transcribed");
            assert_eq!(
                crate::errors::code_of(&error),
                ErrorCode::TranscribeFailed,
                "{error:#}"
            );
            assert!(format!("{error:#}").contains("encoder broke"), "{error:#}");
        }
    }

    #[test]
    fn a_run_keeps_the_text_of_the_spans_that_did_not_fail() {
        let samples = seconds_as_samples(16_000 * 6);
        let spans = [(0.0, 1.0), (2.0, 3.0), (4.0, 5.0)];
        for (heard, expected) in [(0.0, "from 0"), (2.0, "from 2"), (4.0, "from 4")] {
            let text = transcribe_spans(&spans, &samples, 16_000.0, |slice| {
                anyhow::ensure!(slice[0] == heard, "encoder broke");
                Ok(format!("from {}", slice[0]))
            });
            assert_eq!(text.unwrap(), expected);
        }
        let silent_or_failed = transcribe_spans(&spans, &samples, 16_000.0, |slice| {
            anyhow::ensure!(slice[0] == 2.0, "encoder broke");
            Ok(String::new())
        });
        assert_eq!(silent_or_failed.unwrap(), "");
    }

    fn assert_windows(actual: Vec<(f32, f32)>, expected: &[(f32, f32)]) {
        assert_eq!(actual.len(), expected.len(), "{actual:?} vs {expected:?}");
        for (a, e) in actual.iter().zip(expected) {
            assert!(
                (a.0 - e.0).abs() < 1e-4 && (a.1 - e.1).abs() < 1e-4,
                "{actual:?} vs {expected:?}"
            );
        }
    }

    #[test]
    fn vad_windows_pack_spans_greedily_up_to_the_last_pause_that_fits() {
        let spans = [
            (0.0, 3.0),
            (3.1, 6.0),
            (7.0, 9.0),
            (9.6, 12.0),
            (12.1, 15.0),
        ];
        assert_windows(
            pack_vad_windows(&spans, 10.0, 0.3, f32::INFINITY),
            &[(0.0, 9.3), (9.3, 15.0)],
        );
    }

    #[test]
    fn vad_windows_keep_at_most_half_a_second_of_silence_at_each_edge() {
        let spans = [(1.0, 4.0), (6.0, 8.0)];
        assert_windows(
            pack_vad_windows(&spans, 4.0, 0.3, f32::INFINITY),
            &[(1.0, 4.5), (5.5, 8.0)],
        );
    }

    #[test]
    fn vad_windows_cut_mid_gap_at_a_short_gap_when_no_pause_fits_the_limit() {
        let spans = [(0.0, 4.0), (4.1, 8.0), (8.1, 12.0), (13.0, 14.0)];
        assert_windows(
            pack_vad_windows(&spans, 10.0, 0.3, f32::INFINITY),
            &[(0.0, 8.05), (8.05, 14.0)],
        );
    }

    #[test]
    fn vad_windows_keep_a_span_longer_than_the_limit_whole() {
        let spans = [(0.0, 25.0), (26.0, 28.0)];
        assert_windows(
            pack_vad_windows(&spans, 10.0, 0.3, f32::INFINITY),
            &[(0.0, 25.0), (25.5, 28.0)],
        );
    }

    #[test]
    fn vad_windows_of_spans_within_the_limit_stay_within_it_with_edge_silence() {
        for spans in [
            vec![(0.0, 9.9), (11.0, 12.0)],
            vec![(0.0, 1.0), (2.0, 11.9)],
        ] {
            let windows = pack_vad_windows(&spans, 10.0, 0.3, f32::INFINITY);
            for &(start, end) in &windows {
                assert!(end - start <= 10.0 + 1e-4, "{windows:?} from {spans:?}");
            }
            for &(start, end) in &spans {
                assert!(
                    windows.iter().any(|w| w.0 <= start && end <= w.1),
                    "{windows:?} drops {start}-{end}"
                );
            }
        }
    }

    #[test]
    fn vad_windows_of_no_spans_are_empty() {
        assert!(pack_vad_windows(&[], 10.0, 0.3, f32::INFINITY).is_empty());
    }

    #[test]
    fn vad_windows_default_rule_is_ten_seconds_cut_at_300_ms_pauses() {
        let spans = [(0.0, 4.0), (4.5, 9.0), (9.25, 11.0)];
        assert_windows(
            pack_vad_windows(
                &spans,
                VAD_WINDOW_MAX_SECONDS,
                VAD_WINDOW_MIN_PAUSE_SECONDS,
                f32::INFINITY,
            ),
            &[(0.0, 4.25), (4.25, 11.0)],
        );
    }

    #[test]
    fn itn_reads_a_number_split_across_two_windows_as_one() {
        let mut samples = vec![0.0_f32; 32_000];
        samples[8_000..16_000].fill(0.1);
        samples[17_600..25_600].fill(0.2);
        let windows = [(0.5, 1.0), (1.1, 1.6)];
        let text = transcribe_spans(&windows, &samples, 16_000.0, |slice| {
            let heard = [(0.1, "twenty"), (0.2, "one")]
                .iter()
                .filter(|(level, _)| slice.contains(level))
                .map(|&(_, word)| word)
                .collect::<Vec<_>>();
            Ok(heard.join(" "))
        })
        .unwrap();
        assert_eq!(finalize_output(text.clone(), true), "21");
        assert_eq!(finalize_output(text, false), "twenty one");
    }

    #[test]
    fn from_flags_maps_cli_arguments_to_modes() {
        assert_eq!(VadMode::from_flags(true, false), VadMode::On);
        assert_eq!(VadMode::from_flags(false, true), VadMode::Off);
        assert_eq!(VadMode::from_flags(false, false), VadMode::Auto);
        // Should-be-unreachable (clap rejects), but resolve deterministically.
        assert_eq!(VadMode::from_flags(true, true), VadMode::On);
    }

    #[test]
    fn on_mode_always_uses_vad_regardless_of_other_inputs() {
        assert_eq!(decide(VadMode::On, None, false), VadDecision::Vad);
        assert_eq!(decide(VadMode::On, Some(5.0), false), VadDecision::Vad);
        assert_eq!(decide(VadMode::On, Some(300.0), true), VadDecision::Vad);
    }

    #[test]
    fn off_mode_always_uses_plain_regardless_of_other_inputs() {
        assert_eq!(decide(VadMode::Off, None, true), VadDecision::Plain);
        assert_eq!(decide(VadMode::Off, Some(3600.0), true), VadDecision::Plain);
    }

    #[test]
    fn auto_short_audio_uses_plain_with_no_hint() {
        assert_eq!(decide(VadMode::Auto, Some(30.0), true), VadDecision::Plain);
        assert_eq!(decide(VadMode::Auto, Some(119.9), true), VadDecision::Plain);
    }

    #[test]
    fn auto_long_audio_with_vad_installed_routes_through_vad() {
        assert_eq!(
            decide(VadMode::Auto, Some(AUTO_VAD_MIN_SECONDS), true),
            VadDecision::Vad
        );
        assert_eq!(decide(VadMode::Auto, Some(3600.0), true), VadDecision::Vad);
    }

    #[test]
    fn auto_long_audio_without_vad_prints_hint() {
        assert_eq!(
            decide(VadMode::Auto, Some(299.0), false),
            VadDecision::PlainWithHint
        );
    }

    /// The Parakeet encoder fails above 400 s (#1773).
    #[test]
    #[cfg(portable)]
    fn onnx_never_gets_more_than_five_minutes_in_one_pass() {
        assert_eq!(
            decide(VadMode::Auto, Some(300.0), false),
            VadDecision::ChunkedWithHint
        );
        let no_vad = |seconds| validate_plain_transcribe_safety(VadMode::Off, Some(seconds), true);
        assert!(no_vad(299.0).is_ok());
        assert_eq!(
            crate::errors::code_of(&no_vad(300.0).unwrap_err()),
            ErrorCode::InvalidArg
        );
        let mut longest = 0;
        let text = transcribe_chunked_samples(&seconds_as_samples(900 * 16_000), &mut |slice| {
            longest = longest.max(slice.len());
            Ok(format!("from {}", slice[0]))
        })
        .unwrap();
        assert_eq!(longest, 300 * 16_000);
        assert_eq!(text, "from 0 from 295 from 590 from 885");
    }

    #[test]
    fn auto_very_long_audio_without_vad_routes_to_chunked_fallback() {
        assert_eq!(
            decide(
                VadMode::Auto,
                Some(FULL_FILE_SINGLE_PASS_MAX_SECONDS),
                false
            ),
            VadDecision::ChunkedWithHint
        );
    }

    #[test]
    fn cohere_takes_very_long_audio_without_vad_whole_rather_than_in_fixed_windows() {
        let very_long = decide(
            VadMode::Auto,
            Some(FULL_FILE_SINGLE_PASS_MAX_SECONDS),
            false,
        );
        let cohere = AsrChoice::Cohere {
            language: Some("ja".to_owned()),
        };
        assert_eq!(for_asr(very_long, &cohere), VadDecision::PlainWithHint);
        assert_eq!(
            for_asr(very_long, &AsrChoice::Parakeet),
            VadDecision::ChunkedWithHint
        );
        assert_eq!(for_asr(VadDecision::Vad, &cohere), VadDecision::Vad);
    }

    /// Every sample holds the second it is in, so a fake can say which audio it heard.
    fn seconds_as_samples(count: usize) -> Vec<f32> {
        (0..count).map(|i| (i / 16_000) as f32).collect()
    }

    /// Answers with the second its audio starts in and keeps the samples of each pass.
    struct RecordsPasses(std::rc::Rc<std::cell::RefCell<Vec<usize>>>);

    impl backend::TranscribeBackend for RecordsPasses {
        fn transcribe(&mut self, _: &Path) -> Result<String> {
            panic!("the audio is already decoded")
        }

        fn transcribe_samples(&mut self, samples: &[f32]) -> Result<String> {
            self.0.borrow_mut().push(samples.len());
            Ok(format!("from {}", samples[0]))
        }
    }

    /// The transcript and the samples of each pass, where VAD hears `speech`; `None` is for audio VAD must not see.
    fn on_gigaam(
        samples: usize,
        mode: VadMode,
        speech: Option<&[(f32, f32)]>,
    ) -> Result<(String, Vec<usize>)> {
        let passes = std::rc::Rc::default();
        let text = transcribe_gigaam(
            &seconds_as_samples(samples),
            mode,
            |_| Ok(speech.expect("VAD must not run").to_vec()),
            || Ok(Box::new(RecordsPasses(std::rc::Rc::clone(&passes)))),
        )?;
        let passes = passes.borrow().clone();
        Ok((text, passes))
    }

    #[test]
    fn speech_without_a_pause_reaches_the_onnx_encoder_in_parts_of_at_most_5_minutes() {
        // FluidAudio cuts long audio itself, so CoreML gets even 25 minutes whole.
        let cases: &[(f32, &[usize], &str)] = if cfg!(portable) {
            &[
                (300.0, &[4_800_000], "from 0"),
                (301.0, &[2_448_000, 2_448_000], "from 0 from 148"),
            ]
        } else {
            &[(1500.0, &[24_000_000], "from 0")]
        };
        for &(seconds, expected, heard) in cases {
            let passes = std::rc::Rc::default();
            let text = transcribe_speech(
                &[(0.0, seconds)],
                &seconds_as_samples(seconds as usize * 16_000),
                &mut RecordsPasses(std::rc::Rc::clone(&passes)),
            );
            assert_eq!(*passes.borrow(), expected, "{seconds} s");
            assert_eq!(text.unwrap(), heard, "{seconds} s");
        }
    }

    /// Two threads may call it at once.
    struct TwoAtOnce<F>(F, Asked);
    type Asked = bool;

    impl<F: Fn(&[f32]) -> Result<String> + Sync> backend::TranscribeBackend for TwoAtOnce<F> {
        fn transcribe(&mut self, _: &Path) -> Result<String> {
            panic!("the audio is already decoded")
        }

        fn transcribe_samples(&mut self, samples: &[f32]) -> Result<String> {
            (self.0)(samples)
        }

        fn with_shared(&mut self, work: &mut dyn FnMut(&backend::SharedTranscribe)) {
            self.1 = true;
            work(&self.0);
        }
    }

    /// The transcript where speech starts at each of `seconds`, one window each, and whether two at once was asked for.
    fn on_two_at_once(
        seconds: &[f32],
        transcribe: impl Fn(&[f32]) -> Result<String> + Sync,
    ) -> (Result<String>, Asked) {
        let speech: Vec<_> = seconds.iter().map(|s| (s + 0.5, s + 9.0)).collect();
        let samples = seconds_as_samples(70 * 16_000);
        let mut be = TwoAtOnce(transcribe, false);
        (transcribe_speech(&speech, &samples, &mut be), be.1)
    }

    #[test]
    fn two_windows_overlap_and_keep_their_order_when_the_later_ends_first() {
        let (started, change) = (Mutex::new(vec![]), std::sync::Condvar::new());
        let (text, _) = on_two_at_once(&[0.0, 20.0, 40.0, 60.0], |samples| {
            let mut started = started.lock().unwrap();
            started.push(samples[0]);
            change.notify_all();
            // One thread gets 0 and 60, the other 20 and 40: neither has a run of the text.
            let awaited = match samples[0] {
                0.0 => 40.0,
                40.0 => 60.0,
                _ => samples[0],
            };
            let limit = std::time::Duration::from_secs(5);
            let (_started, wait) = change
                .wait_timeout_while(started, limit, |s| !s.contains(&awaited))
                .unwrap();
            anyhow::ensure!(!wait.timed_out(), "{awaited} did not start beside this one");
            Ok(format!("from {}", samples[0]))
        });
        assert_eq!(text.unwrap(), "from 0 from 20 from 40 from 60");
    }

    /// Holds each read until another joins it or the time is up; keeps the readers inside and if two ever met.
    struct SlowReads(Vec<f32>, Mutex<(usize, bool)>, std::sync::Condvar);

    impl Samples for SlowReads {
        fn len(&self) -> usize {
            self.0.len()
        }

        fn read(&self, range: Range<usize>) -> Result<std::borrow::Cow<'_, [f32]>> {
            let mut readers = self.1.lock().unwrap();
            readers.0 += 1;
            readers.1 |= readers.0 > 1;
            self.2.notify_all();
            let limit = std::time::Duration::from_millis(500);
            let (mut readers, _) = self
                .2
                .wait_timeout_while(readers, limit, |readers| !readers.1)
                .unwrap();
            readers.0 -= 1;
            self.0.read(range)
        }
    }

    #[test]
    fn two_windows_never_read_the_recording_at_the_same_time() {
        let samples = seconds_as_samples(30 * 16_000);
        let samples = SlowReads(samples, Mutex::default(), std::sync::Condvar::new());
        let mut be = TwoAtOnce(|s: &[f32]| Ok(format!("from {}", s[0])), false);
        let text = transcribe_speech(&[(0.5, 9.0), (20.5, 29.0)], &samples, &mut be);
        assert_eq!((text.unwrap().as_str(), be.1), ("from 0 from 20", true));
        assert!(!samples.1.lock().unwrap().1, "two reads overlapped");
    }

    #[test]
    fn a_failure_beside_another_window_costs_its_own_text_and_failures_only_are_an_error() {
        events::capture_warnings();
        let (text, _) = on_two_at_once(&[0.0, 20.0, 40.0], |samples| {
            anyhow::ensure!(samples[0] != 20.0, "encoder broke");
            Ok(format!("from {}", samples[0]))
        });
        let warnings = events::take_warnings();
        assert_eq!(text.unwrap(), "from 0 from 40");
        let failed = "warning: VAD segment 20.00-29.50s failed: encoder broke";
        assert_eq!(warnings, [("W_GENERIC".into(), failed.into())]);
        let (text, _) = on_two_at_once(&[0.0, 20.0, 40.0], |samples| {
            anyhow::bail!("encoder broke at {}", samples[0])
        });
        let error = text.expect_err("no window was transcribed");
        assert_eq!(crate::errors::code_of(&error), ErrorCode::TranscribeFailed);
        assert!(
            format!("{error:#}").contains("broke at 40"),
            "the last failure is named: {error:#}"
        );
    }

    #[test]
    fn a_single_window_does_not_ask_for_two_at_once() {
        let (text, asked) = on_two_at_once(&[20.0], |samples| Ok(format!("from {}", samples[0])));
        assert_eq!((text.unwrap().as_str(), asked), ("from 20", false));
    }

    const THIRTY_SECONDS: usize = 30 * 16_000;

    #[test]
    fn the_second_look_hears_ten_seconds_from_the_first_speech() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("long.wav");
        write_silent_pcm16_wav(&path, 80, 16_000).unwrap();
        let (passes, searched) = (std::rc::Rc::default(), std::cell::Cell::new(0));
        let opening = opening_text_on(
            path.to_str().unwrap(),
            |samples| {
                searched.set(samples.len());
                Ok(vec![(59.0, 60.0)])
            },
            || Ok(Box::new(RecordsPasses(std::rc::Rc::clone(&passes)))),
        );
        assert_eq!(opening.unwrap().0, "from 0");
        assert_eq!(searched.get(), 60 * 16_000);
        assert_eq!(*passes.borrow(), [10 * 16_000]);
    }

    #[test]
    fn the_opening_starts_at_the_first_speech_from_5_s_on() {
        let second = |n: usize| n * 16_000;
        for (length, speech, expected) in [
            (70, Ok(vec![(4.9, 20.0), (25.0, 30.0)]), (0, 10)),
            (70, Ok(vec![(5.0, 20.0)]), (5, 15)),
            (70, Ok(vec![(12.0, 20.0), (30.0, 40.0)]), (12, 22)),
            (18, Ok(vec![(12.0, 18.0)]), (12, 18)),
            (70, Ok(vec![]), (0, 10)),
            (70, Err(anyhow::anyhow!("no session")), (0, 10)),
        ] {
            let case = format!("{speech:?}");
            let samples: Vec<f32> = (0..second(length)).map(|i| i as f32).collect();
            let got = opening(&samples, |_| speech);
            assert_eq!(
                got,
                &samples[second(expected.0)..second(expected.1)],
                "{case}"
            );
        }
    }

    #[test]
    fn what_vad_finds_decides_how_gigaam_hears_the_audio_by_mode_and_length() {
        type Heard = Result<(&'static str, &'static [usize]), &'static str>;
        const WHOLE: Heard = Ok(("from 0", &[THIRTY_SECONDS]));
        const CUT: Heard = Ok(("from 1 from 13", &[184_000, 248_000]));
        const PACKED: Heard = Ok(("from 1 from 12", &[180_000, 268_000]));
        const EMPTY: Heard = Ok(("", &[]));
        const FAILS: Heard = Err("no session");
        const REFUSED: Heard = Err("refusing --no-vad");

        let found: [Result<&[(f32, f32)], &str>; 4] = [
            Ok(&[(1.0, 12.0), (14.0, 29.0)]),
            Ok(&[(1.0, 12.0), (12.5, 29.0)]),
            Ok(&[]),
            Err("no session"),
        ];
        let (up_to_30_s, over_30_s) = (THIRTY_SECONDS, THIRTY_SECONDS + 1);
        for (samples, mode, by_found) in [
            // long pause, short pause, no speech, VAD fails
            (up_to_30_s, VadMode::Auto, [CUT, WHOLE, WHOLE, WHOLE]),
            (up_to_30_s, VadMode::On, [CUT, PACKED, EMPTY, FAILS]),
            (up_to_30_s, VadMode::Off, [WHOLE; 4]),
            (over_30_s, VadMode::Auto, [CUT, PACKED, EMPTY, FAILS]),
            (over_30_s, VadMode::On, [CUT, PACKED, EMPTY, FAILS]),
            (over_30_s, VadMode::Off, [REFUSED; 4]),
        ] {
            for (found, expected) in found.into_iter().zip(by_found) {
                let case = format!("{samples} samples, {mode:?}, VAD: {found:?}");
                let passes = std::rc::Rc::default();
                let loaded = std::cell::Cell::new(false);
                let text = transcribe_gigaam(
                    &seconds_as_samples(samples),
                    mode,
                    |_| {
                        assert_ne!(mode, VadMode::Off, "VAD must not run: {case}");
                        found.map(<[_]>::to_vec).map_err(anyhow::Error::msg)
                    },
                    || {
                        loaded.set(true);
                        Ok(Box::new(RecordsPasses(std::rc::Rc::clone(&passes))))
                    },
                );
                let passes = passes.borrow();
                match (text, expected) {
                    (Ok(text), Ok(expected)) => {
                        assert_eq!((text.as_str(), passes.as_slice()), expected, "{case}");
                    }
                    (Err(err), Err(expected)) => {
                        assert!(err.to_string().starts_with(expected), "{case}: {err:#}");
                    }
                    (text, _) => panic!("{case}: {text:?}, not {expected:?}"),
                }
                assert_eq!(loaded.get(), !passes.is_empty(), "model loaded: {case}");
            }
        }
    }

    #[test]
    fn gigaam_audio_of_any_length_is_cut_at_a_pause_over_one_second() {
        let (short, long) = (20 * 16_000, 31 * 16_000);
        for (samples, second_start, expected) in [
            (short, 9.0, vec![short]),
            (short, 9.0625, vec![120_000, 119_000]),
            (long, 9.0, vec![240_000]),
            (long, 9.0625, vec![120_000, 119_000]),
        ] {
            let speech = [(1.0, 8.0), (second_start, 16.0)];
            let (_, passes) = on_gigaam(samples, VadMode::Auto, Some(&speech)).unwrap();
            assert_eq!(passes, expected, "{samples} samples, {second_start} s");
        }
    }

    #[test]
    fn parakeet_keeps_speech_around_a_long_pause_in_one_window() {
        let passes = std::rc::Rc::default();
        let text = transcribe_speech(
            &[(1.0, 4.0), (6.0, 9.0)],
            &seconds_as_samples(10 * 16_000),
            &mut RecordsPasses(std::rc::Rc::clone(&passes)),
        );
        assert_eq!(text.unwrap(), "from 1");
        assert_eq!(*passes.borrow(), [8 * 16_000]);
    }

    struct HearsLength(bool);

    impl backend::TranscribeBackend for HearsLength {
        fn transcribe(&mut self, _: &Path) -> Result<String> {
            panic!("the audio is already decoded")
        }

        fn transcribe_samples(&mut self, _: &[f32]) -> Result<String> {
            Ok(format!("long: {}", self.0))
        }

        fn expect_long_audio(&mut self) {
            self.0 = true;
        }
    }

    #[test]
    fn gigaam_is_told_before_the_first_pass_that_audio_is_over_30_s() {
        for (samples, mode, expected) in [
            (THIRTY_SECONDS, VadMode::Auto, "long: false"),
            (THIRTY_SECONDS, VadMode::On, "long: false"),
            (THIRTY_SECONDS + 1, VadMode::Auto, "long: true"),
            (THIRTY_SECONDS + 1, VadMode::On, "long: true"),
        ] {
            let output = transcribe_gigaam(
                &vec![0.1; samples],
                mode,
                |_| Ok(vec![(1.0, 12.0)]),
                || {
                    let heard = Box::new(HearsLength(false));
                    Ok(Box::new(backend::SilenceGuard(heard)))
                },
            );
            assert_eq!(output.unwrap(), expected, "{samples}, {mode:?}");
        }
    }

    #[test]
    fn gigaam_gets_pieces_of_at_most_20_s_unless_the_speech_has_no_pause() {
        let speech = [(1.0, 9.0), (10.0, 18.0), (19.0, 27.0), (28.0, 63.0)];
        let (_, passes) = on_gigaam(64 * 16_000, VadMode::Auto, Some(&speech)).unwrap();
        let seconds: Vec<f32> = passes.iter().map(|p| *p as f32 / 16_000.0).collect();
        assert_eq!(
            seconds,
            [17.5, 9.0, 17.5, 17.5],
            "two spans, one span, no pause"
        );
    }

    /// Hears one word per second of `seconds_as_samples`, and only a piece of one cut short.
    fn one_word_a_second(samples: &[f32]) -> Result<String> {
        let words = samples
            .chunk_by(|a, b| a == b)
            .map(|second| match second.len() {
                16_000 => format!("w{}", second[0]),
                _ => format!("piece{}", second[0]),
            });
        Ok(words.collect::<Vec<_>>().join(" "))
    }

    #[test]
    fn a_word_on_the_cut_of_long_speech_is_heard_whole_and_once() {
        // Cuts inside words 148 and 153, which the other part has whole.
        let parts = split_into_equal_parts(&[(0.0, 302.0)], 300.0, 5.0);
        assert_eq!(parts, [(0.0, 153.5), (148.5, 302.0)]);
        let samples = seconds_as_samples(302 * 16_000);
        let text = transcribe_spans(&parts, &samples, 16_000.0, one_word_a_second).unwrap();
        let every_word: Vec<String> = (0..302).map(|n| format!("w{n}")).collect();
        assert_eq!(text, every_word.join(" "));
    }

    #[test]
    fn words_repeated_across_parts_that_only_touch_are_kept() {
        let parts = split_into_equal_parts(&[(0.0, 40.0)], 30.0, 0.0);
        assert_eq!(parts, [(0.0, 20.0), (20.0, 40.0)]);
        let samples = seconds_as_samples(40 * 16_000);
        let text = transcribe_spans(&parts, &samples, 16_000.0, |slice| match slice[0] {
            0.0 => Ok("we say it again".into()),
            _ => Ok("we say it again tomorrow".into()),
        });
        assert_eq!(text.unwrap(), "we say it again we say it again tomorrow");
    }

    #[test]
    fn a_part_after_a_failed_or_empty_one_is_not_joined_to_the_part_before_it() {
        let parts = split_into_equal_parts(&[(0.0, 26.0)], 12.0, 5.0);
        assert_eq!(parts, [(0.0, 12.0), (7.0, 19.0), (14.0, 26.0)]);
        let samples = seconds_as_samples(26 * 16_000);
        for fails in [true, false] {
            let text = transcribe_spans(&parts, &samples, 16_000.0, |slice| match slice[0] {
                7.0 if fails => anyhow::bail!("one part fails"),
                7.0 => Ok(String::new()),
                0.0 => Ok("so we say it again".into()),
                _ => Ok("we say it again and go".into()),
            });
            assert_eq!(text.unwrap(), "so we say it again we say it again and go");
        }
    }

    #[test]
    fn a_piece_of_speech_over_30_s_goes_to_gigaam_in_equal_parts() {
        let cases: [(f32, &[usize], &str); 3] = [
            (69.0, &[368_000, 368_000, 368_000], "from 0 from 23 from 46"),
            (30.0, &[480_000], "from 0"),
            (30.5, &[244_000, 244_000], "from 0 from 15"),
        ];
        for (seconds, expected, heard) in cases {
            let samples = (seconds * 16_000.0) as usize + 16_000;
            let (text, passes) =
                on_gigaam(samples, VadMode::Auto, Some(&[(0.0, seconds)])).unwrap();
            assert_eq!(passes, expected, "{seconds} s");
            assert_eq!(text, heard, "{seconds} s");
        }
    }

    #[test]
    fn the_parts_of_a_split_piece_tile_it_with_no_sample_lost() {
        let span = (0.0, 960_320_f32 / 16_000.0);
        let (_, passes) = on_gigaam(960_320, VadMode::Auto, Some(&[span])).unwrap();
        assert_eq!((passes.len(), passes.iter().sum::<usize>()), (3, 960_320));
    }

    #[test]
    fn a_file_that_decodes_to_nothing_is_an_audio_error_on_gigaam() {
        for mode in [VadMode::Auto, VadMode::On, VadMode::Off] {
            let error = on_gigaam(0, mode, Some(&[])).unwrap_err();
            assert_eq!(
                crate::errors::code_of(&error),
                ErrorCode::BadAudio,
                "{mode:?}"
            );
        }
    }

    #[test]
    fn no_vad_on_gigaam_is_refused_above_30_s_whatever_the_header_says() {
        let opts = TranscribeOptions {
            mode: VadMode::Off,
            asr: AsrChoice::GigaAm {
                hint: "auto".to_owned(),
            },
            ..Default::default()
        };
        for streamed in [false, true] {
            let mut wav = tempfile::Builder::new().suffix(".wav").tempfile().unwrap();
            write_silent_pcm16_wav(wav.path(), 31, 8_000).unwrap();
            let path = wav.path().to_str().unwrap().to_owned();
            if streamed {
                use std::io::{Seek, SeekFrom};
                for at in [4, 40] {
                    wav.seek(SeekFrom::Start(at)).unwrap();
                    wav.write_all(&u32::MAX.to_le_bytes()).unwrap();
                }
                assert_eq!(audio::probe_duration_seconds(&path).unwrap(), None);
            }
            let err = transcribe_with_options(&path, &opts, None, &load_backend).unwrap_err();
            let refused = err.downcast_ref::<crate::errors::HintedError>();
            let refused = refused.unwrap_or_else(|| panic!("streamed: {streamed}: {err:#}"));
            assert_eq!(refused.code, ErrorCode::InvalidArg);
            assert_eq!(
                refused.message,
                "refusing --no-vad: GigaAM takes at most 30 seconds in a single pass and this audio is 31.0s"
            );
            assert_eq!(
                refused.hint,
                "drop `--no-vad`, or pass `--asr parakeet` for a single pass"
            );
        }
    }

    #[test]
    fn auto_empty_plain_transcript_retries_through_vad_when_installed() {
        assert_eq!(
            decide_after_empty_plain(VadMode::Auto, " ", true),
            Some(VadDecision::Vad)
        );
    }

    #[test]
    fn auto_empty_plain_transcript_without_vad_keeps_result_with_hint() {
        assert_eq!(
            decide_after_empty_plain(VadMode::Auto, "", false),
            Some(VadDecision::PlainWithHint)
        );
    }

    #[test]
    fn nonempty_or_explicit_no_vad_plain_transcript_is_kept() {
        assert_eq!(decide_after_empty_plain(VadMode::Auto, "Wait.", true), None);
        assert_eq!(decide_after_empty_plain(VadMode::Off, "", true), None);
    }

    #[test]
    fn auto_unknown_duration_skips_trigger_silently() {
        // Unknown duration → treat as short, never surprise the user with VAD.
        assert_eq!(decide(VadMode::Auto, None, true), VadDecision::Plain);
        assert_eq!(decide(VadMode::Auto, None, false), VadDecision::Plain);
    }

    #[test]
    fn transcribe_options_default_is_auto_without_itn() {
        let o = TranscribeOptions::default();
        assert_eq!(o.mode, VadMode::Auto);
        assert!(!o.itn, "the ITN pass must never be on by default (#710)");
    }

    // #969: with no resolvable home the ASR gate cannot know whether the models
    // are installed — reporting them missing sends the user to a fix that isn't one.
    #[test]
    fn asr_gate_reports_unresolvable_home_as_internal() {
        let err = ensure_asr_installed(models::cache_dir_from(None, None))
            .expect_err("a null home cannot yield an ASR model dir");
        assert_eq!(crate::errors::code_of(&err), ErrorCode::Internal);
        let msg = format!("{err:#}");
        assert!(
            !msg.contains("No transcription models installed"),
            "a home failure must not be reported as a missing model: {msg}"
        );
        assert!(
            msg.contains("KESHA_CACHE_DIR"),
            "message must name the escape hatch: {msg}"
        );
    }

    // The other half of #969: a cache root that resolves fine but holds no
    // weights is still the install hint, not an environment failure. CoreML is
    // excluded because there `is_cached_in(Asr, …)` ignores the dir and probes
    // FluidAudio's own cache, so a staged ANE machine would see no error at all.
    #[cfg(not(feature = "coreml"))]
    #[test]
    fn asr_gate_reports_resolved_cache_without_model_as_missing() {
        let tmp = tempfile::tempdir().expect("temp cache root");
        let err = ensure_asr_installed(Ok(tmp.path().to_path_buf()))
            .expect_err("an empty cache root holds no ASR model");
        assert_eq!(crate::errors::code_of(&err), ErrorCode::ModelMissing);
        let msg = format!("{err:#}");
        assert!(
            msg.contains("No transcription models installed")
                && msg.contains(&tmp.path().display().to_string())
                && msg.contains("kesha install"),
            "an absent model must name its path and keep the install hint: {msg}"
        );
        assert!(
            !msg.contains("KESHA_CACHE_DIR"),
            "a resolved cache must not be reported as a home failure: {msg}"
        );
    }

    // ── seam splice: one test per failure shape upstream FluidAudio hit ─────

    /// The rest of `curr`, where the seam takes nothing off `prev`.
    fn trim_repeated_prefix<'a>(prev: &str, curr: &'a str, budget: usize) -> &'a str {
        let (kept, rest) = splice_seam(prev, curr, budget);
        assert_eq!(&prev[..kept], prev);
        rest
    }

    /// Budget for a 5 s overlap, matching the production chunker.
    fn budget() -> usize {
        seam_word_budget(FIXED_CHUNK_OVERLAP_SECONDS)
    }

    #[test]
    fn seam_splice_without_previous_text_returns_current_unchanged() {
        assert_eq!(
            trim_repeated_prefix("", "hello world again now", budget()),
            "hello world again now"
        );
    }

    #[test]
    fn seam_splice_drops_the_re_transcribed_overlap() {
        let prev = "we can merge it into the main branch";
        let curr = "merge it into the main branch and then deploy";
        assert_eq!(
            trim_repeated_prefix(prev, curr, budget()),
            "and then deploy"
        );
    }

    #[test]
    fn seam_splice_skips_a_mangled_overlap_head() {
        // The new window has no left context, so its first word is often
        // garbage ("engaging" for "staging"). The anchor has to be findable
        // past it, or the whole overlap lands in the transcript twice.
        let prev = "deploy to the staging environment and run the smoke tests";
        let curr = "engaging environment and run the smoke tests then verify";
        assert_eq!(trim_repeated_prefix(prev, curr, budget()), "then verify");
    }

    #[test]
    fn seam_splice_recovers_when_the_previous_window_ends_mid_word() {
        // Window edge cut "authentication" down to "author"; every anchor
        // ending in that fragment is unmatchable.
        let prev = "we should schedule a code review session for the new author";
        let curr = "schedule a code review session for the new authentication module next week";
        let (kept, rest) = splice_seam(prev, curr, budget());
        assert_eq!(
            &prev[..kept],
            "we should schedule a code review session for the new"
        );
        assert_eq!(rest, "authentication module next week");
    }

    #[test]
    fn seam_splice_takes_the_later_window_where_the_two_heard_the_overlap_differently() {
        // Heard by Parakeet at a cut of tests/fixtures/benchmark (#1955).
        let prev = "можно только гадать, что станет клавиатуры с появлением";
        let curr =
            "Можно только гадать, что станет с клавиатурой с появлением более новых технологий.";
        let (kept, rest) = splice_seam(prev, curr, budget());
        assert_eq!(&prev[..kept], "можно только гадать, что станет");
        assert_eq!(rest, "с клавиатурой с появлением более новых технологий.");
    }

    #[test]
    fn seam_splice_prefers_the_longest_shared_run_to_the_last_one() {
        let prev = "we can do this today we can do this";
        let curr = "we can do this today together";
        let (kept, rest) = splice_seam(prev, curr, budget());
        assert_eq!((&prev[..kept], rest), ("we can do this today", "together"));
    }

    #[test]
    fn seam_splice_replaces_at_most_eight_words() {
        let run = "the budget is approved";
        let curr = "the budget is approved so we start";
        let tail = " one two three four five six seven eight";
        let (kept, rest) = splice_seam(&format!("{run}{tail}"), curr, budget());
        assert_eq!((kept, rest), (run.len(), "so we start"));
        let prev = format!("{run}{tail} nine");
        assert_eq!(splice_seam(&prev, curr, budget()), (prev.len(), curr));
    }

    #[test]
    fn seam_splice_keeps_the_previous_tail_when_the_new_window_adds_nothing() {
        let prev = "we can merge it into the main branch today";
        let curr = "merge it into the main branch";
        assert_eq!(splice_seam(prev, curr, budget()), (prev.len(), ""));
    }

    #[test]
    fn seam_splice_never_cuts_a_word_in_half() {
        // Byte-granular matching spliced "operational" onto "…the operation"
        // and emitted "al" — upstream FluidAudio #683/#688.
        let prev = "we discussed the operation";
        let curr = "operational costs went up sharply";
        assert_eq!(
            trim_repeated_prefix(prev, curr, budget()),
            "operational costs went up sharply"
        );
    }

    #[test]
    fn seam_splice_keeps_a_word_whose_spelling_ends_the_previous_chunk() {
        // "cooperation" ends with "operation"; a byte-granular match ate the
        // real word that followed — the DROP shape of upstream #759.
        let prev = "they praised the cooperation";
        let curr = "operation nightfall begins at dawn";
        assert_eq!(
            trim_repeated_prefix(prev, curr, budget()),
            "operation nightfall begins at dawn"
        );
    }

    #[test]
    fn seam_splice_ignores_an_anchor_shorter_than_the_minimum() {
        let prev = "the report is ready to send";
        let curr = "to send it out by five";
        assert_eq!(
            trim_repeated_prefix(prev, curr, budget()),
            "to send it out by five",
            "a {SEAM_MIN_ANCHOR_WORDS}-word floor keeps coincidental phrases from splicing"
        );
    }

    #[test]
    fn seam_splice_keeps_everything_when_nothing_anchors() {
        let prev = "the database migration completed successfully";
        let curr = "unrelated speech about something else entirely";
        assert_eq!(
            trim_repeated_prefix(prev, curr, budget()),
            "unrelated speech about something else entirely"
        );
    }

    #[test]
    fn seam_splice_folds_case_and_trailing_punctuation() {
        let prev = "run the smoke tests, then wait.";
        let curr = "Run the Smoke Tests, then wait! Results follow";
        assert_eq!(trim_repeated_prefix(prev, curr, budget()), "Results follow");
    }

    #[test]
    fn seam_splice_handles_multibyte_text() {
        let prev = "проверь все свои конфиги перед запуском";
        let curr = "все свои конфиги перед запуском и потом отпишись";
        assert_eq!(
            trim_repeated_prefix(prev, curr, budget()),
            "и потом отпишись"
        );
    }

    #[test]
    fn seam_splice_keeps_a_late_repeat_of_the_previous_tail() {
        // The speaker re-quotes an earlier phrase several words into the new
        // window. Anchoring on that recurrence would delete the clause in
        // between — real speech, not re-transcribed overlap.
        let prev = "we should probably just let's take that offline";
        let curr =
            "garbled audio before we continue I said let's take that offline but actually stay here";
        assert_eq!(trim_repeated_prefix(prev, curr, budget()), curr);
    }

    #[test]
    fn seam_splice_keeps_a_phrase_the_speaker_repeated_across_the_seam() {
        // Said twice on purpose: the overlap copy goes, the second one stays.
        let prev = "can you check the logs now please";
        let curr = "check the logs now please check the logs now please again";
        assert_eq!(
            trim_repeated_prefix(prev, curr, budget()),
            "check the logs now please again"
        );
    }

    #[test]
    fn seam_splice_will_not_truncate_a_repeated_word_run() {
        // A run of one repeated word carries no positional information: an
        // anchor inside it matches anywhere in it, so splicing would cut the
        // run at an arbitrary point.
        let prev = "ну да да да да да";
        let curr = "да да да да да да потом поехали дальше";
        assert_eq!(trim_repeated_prefix(prev, curr, budget()), curr);
    }

    #[test]
    fn seam_splice_retry_keeps_everything_when_the_shortened_anchor_sits_late() {
        // Previous window ends mid-word ("rev" for "review") and the phrase
        // before it recurs deep in the new chunk. Dropping the fragment must
        // not let the retry treat that recurrence as the overlap.
        let prev = "the release notes are ready for the final rev";
        let curr =
            "some other clause entirely the release notes are ready for the final review ship it";
        assert_eq!(trim_repeated_prefix(prev, curr, budget()), curr);
    }

    #[test]
    fn seam_splice_retry_needs_more_than_the_minimum_anchor() {
        // Dropping the truncated final word of a 4-word segment leaves too
        // little to anchor on, so the overlap is emitted twice rather than
        // spliced on a 3-word guess.
        let prev = "for the new author";
        let curr = "for the new authentication module ships today";
        assert_eq!(trim_repeated_prefix(prev, curr, budget()), curr);
    }

    #[test]
    fn seam_splice_will_not_reach_past_its_budget() {
        // A repeat this far into the new window belongs to later speech, not
        // to the overlap; splicing on it would delete everything before it.
        let prev = "the meeting has been rescheduled";
        let filler = "one two three four five six seven eight nine ten ".repeat(4);
        let curr = format!("{filler}{prev} tail");
        let out = trim_repeated_prefix(prev, &curr, seam_word_budget(1.0));
        assert_eq!(out, curr, "budget must bound how much can be discarded");
    }

    // ── fixed_chunk_windows guard tests ─────────────────────────────────────

    #[test]
    fn fixed_chunk_windows_total_zero_returns_empty() {
        assert!(fixed_chunk_windows(
            0,
            16_000.0,
            FIXED_CHUNK_SECONDS,
            FIXED_CHUNK_OVERLAP_SECONDS
        )
        .is_empty());
    }

    #[test]
    fn fixed_chunk_windows_sr_zero_returns_empty() {
        assert!(fixed_chunk_windows(
            16_000,
            0.0,
            FIXED_CHUNK_SECONDS,
            FIXED_CHUNK_OVERLAP_SECONDS
        )
        .is_empty());
    }

    #[test]
    fn fixed_chunk_windows_chunk_zero_returns_empty() {
        assert!(fixed_chunk_windows(16_000, 16_000.0, 0.0, FIXED_CHUNK_OVERLAP_SECONDS).is_empty());
    }

    #[test]
    fn fixed_chunk_windows_overlap_ge_chunk_clamped_no_infinite_loop() {
        // overlap ≥ chunk → step clamped to 1; must terminate and cover all samples.
        let windows = fixed_chunk_windows(100, 10.0, 1.0, 5.0);
        assert!(!windows.is_empty(), "should produce at least one window");
        // last window must reach the end
        assert_eq!(windows.last().unwrap().input_end, 100);
    }

    #[test]
    fn fixed_chunk_windows_tile_the_audio_exactly_once() {
        // Upstream FluidAudio #747/#800 (final window truncated) and #761
        // (seam-gap content drop) are both "some audio reaches no window".
        // Output ranges must abut with no gap, no overlap, and reach the end.
        for total in [1usize, 999, 16_000, 160_001, 1_234_567] {
            for (chunk, overlap) in [(1.0_f32, 0.2_f32), (10.0, 5.0), (600.0, 5.0), (0.5, 0.49)] {
                let ctx = format!("total={total} chunk={chunk} overlap={overlap}");
                let windows = fixed_chunk_windows(total, 16_000.0, chunk, overlap);
                assert!(!windows.is_empty(), "{ctx}: no windows");
                assert_eq!(windows[0].output_start_s, 0.0, "{ctx}: gap at the start");
                assert_eq!(
                    windows.last().unwrap().input_end,
                    total,
                    "{ctx}: final window stops short of the audio"
                );
                for w in &windows {
                    assert!(w.input_start < w.input_end, "{ctx}: empty input {w:?}");
                    assert!(
                        w.output_end_s > w.output_start_s,
                        "{ctx}: empty output {w:?}"
                    );
                    assert!(
                        w.input_start as f32 / 16_000.0 <= w.output_start_s,
                        "{ctx}: {w:?}"
                    );
                }
                for pair in windows.windows(2) {
                    assert_eq!(
                        pair[0].output_end_s, pair[1].output_start_s,
                        "{ctx}: output ranges must abut, got {pair:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn chunked_segments_stay_ordered_across_seams() {
        // Upstream FluidAudio #825/#830 reordered tokens at a seam. Kesha's
        // merge appends windows in time order, so this locks that in.
        let samples = seconds_as_samples(16_000 * 40);
        let segs = build_chunked_output_segments(&samples, 16_000.0, 10.0, 5.0, |slice| {
            Ok(format!("from {}", slice[0]))
        })
        .unwrap();
        assert_eq!(
            segs,
            ["from 0", "from 5", "from 10", "from 15", "from 20", "from 25", "from 30"]
        );
    }

    #[test]
    fn fixed_chunk_windows_single_chunk_when_total_le_chunk_samples() {
        // 5 samples, chunk = 1.0 s × 10 Hz = 10 samples → only one window needed.
        let windows = fixed_chunk_windows(5, 10.0, 1.0, 0.0);
        assert_eq!(windows.len(), 1);
        assert_eq!(windows[0].input_start, 0);
        assert_eq!(windows[0].input_end, 5);
    }

    // ── validate_plain_transcribe_safety exact boundary test ─────────────────

    #[test]
    fn validate_plain_transcribe_safety_exact_boundary_off() {
        // At exactly FULL_FILE_SINGLE_PASS_MAX_SECONDS with VadMode::Off, must reject.
        let err = validate_plain_transcribe_safety(
            VadMode::Off,
            Some(FULL_FILE_SINGLE_PASS_MAX_SECONDS),
            false,
        )
        .expect_err("exact boundary must be rejected");
        assert!(err.to_string().contains("refusing --no-vad"), "{err}");
    }
}

/// Long-form seam audit against real speech (#722). Kesha's overlapped
/// windowing and merge are its own code, never inherited from upstream
/// FluidAudio, so they never inherited upstream's seam fixes either. These
/// run the chunk-and-merge path against a single full-file pass over the
/// same audio and diff the seams.
///
/// Skips — without failing — when the Parakeet weights aren't installed,
/// matching the cache-gated convention in `rust/tests/common/mod.rs`.
#[cfg(test)]
mod seam_long_form {
    use super::*;

    const SR: f32 = 16_000.0;
    const OVERLAP_S: f32 = FIXED_CHUNK_OVERLAP_SECONDS;

    /// Eight unrelated English utterances. Concatenated they run ~36 s, so a
    /// chunk length in the teens puts a seam inside a sentence — and, at some
    /// lengths, inside a word.
    const FIXTURES: &[&str] = &[
        "01-check-email.ogg",
        "02-meeting-rescheduled.ogg",
        "03-review-pull-request.ogg",
        "04-deploy-staging.ogg",
        "05-database-migration.ogg",
        "06-code-review-session.ogg",
        "07-run-test-suite.ogg",
        "08-update-documentation.ogg",
    ];

    fn backend_or_skip() -> Option<Box<dyn backend::TranscribeBackend>> {
        if !models::is_cached(models::ModelKind::Asr) {
            eprintln!("SKIP seam_long_form: ASR weights not installed (`kesha install`)");
            return None;
        }
        let dir = models::model_dir(models::ModelKind::Asr).expect("resolve ASR model dir");
        Some(backend::create_backend(&dir).expect("create ASR backend"))
    }

    fn fixture(name: &str) -> Vec<f32> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../tests/fixtures/benchmark-en")
            .join(name);
        audio::load_audio(&path).unwrap_or_else(|e| panic!("load {name}: {e}"))
    }

    fn keys(text: &str) -> Vec<String> {
        seam_words(text).into_iter().map(|w| w.key).collect()
    }

    /// Fraction of `reference` words recoverable from `actual` in order.
    fn recall(reference: &[String], actual: &[String]) -> f32 {
        if reference.is_empty() {
            return 1.0;
        }
        let mut cursor = 0usize;
        let mut hits = 0usize;
        for want in reference {
            if let Some(at) = actual[cursor..].iter().position(|w| w == want) {
                cursor += at + 1;
                hits += 1;
            }
        }
        hits as f32 / reference.len() as f32
    }

    /// The first word run of length `n` present in both slices, if any.
    fn shared_run(a: &[String], b: &[String], n: usize) -> Option<String> {
        if a.len() < n || b.len() < n {
            return None;
        }
        a.windows(n)
            .find(|run| b.windows(n).any(|other| other == *run))
            .map(|run| run.join(" "))
    }

    /// The whole point of the overlap is that both windows hear it; exactly one
    /// of them may print it. A word run repeated across the seam is the
    /// duplicate shape upstream FluidAudio chased through #708/#825/#830.
    fn assert_no_duplicated_seam(texts: &[String], ctx: &str) {
        let budget = seam_word_budget(OVERLAP_S);
        for pair in texts.windows(2) {
            let left = keys(&pair[0]);
            let right = keys(&pair[1]);
            let tail = &left[left.len().saturating_sub(budget)..];
            let head = &right[..budget.min(right.len())];
            if let Some(run) = shared_run(tail, head, SEAM_MIN_ANCHOR_WORDS) {
                panic!(
                    "{ctx}: a seam emits \"{run}\" twice\n  left tail:  {}\n  right head: {}",
                    tail.join(" "),
                    head.join(" "),
                );
            }
        }
    }

    fn audit(
        be: &mut Box<dyn backend::TranscribeBackend>,
        samples: &[f32],
        reference: &[String],
        single: &[String],
        chunk_s: f32,
        ctx: &str,
    ) {
        let texts = build_chunked_output_segments(samples, SR, chunk_s, OVERLAP_S, |slice| {
            be.transcribe_samples(slice)
        })
        .unwrap_or_else(|e| panic!("{ctx}: chunked transcription failed: {e}"));
        assert!(
            texts.len() >= 2,
            "{ctx}: needs at least one seam, got {} piece(s)",
            texts.len()
        );

        assert_no_duplicated_seam(&texts, ctx);

        let merged = keys(&texts.join(" "));
        let r = recall(reference, &merged);
        assert!(
            r >= 0.9,
            "{ctx}: merge dropped speech — reference recall {r:.2}\n  reference: {}\n  merged:    {}",
            reference.join(" "),
            merged.join(" "),
        );
        let inflation = merged.len() as f32 / single.len() as f32;
        eprintln!("{ctx}: recall {r:.3} inflation {inflation:.3}");
        // Measured 1.00-1.09 across these fixtures; the bug this locks out
        // inflated real transcripts 1.11-1.57x (#722).
        assert!(
            inflation <= 1.15,
            "{ctx}: merged transcript is {inflation:.2}x the single-pass one \
             ({} vs {} words)\n  merged: {}",
            merged.len(),
            single.len(),
            merged.join(" "),
        );
    }

    #[test]
    fn chunked_merge_of_long_form_speech_matches_a_single_pass() {
        let Some(mut be) = backend_or_skip() else {
            return;
        };

        let mut samples: Vec<f32> = Vec::new();
        let mut reference: Vec<String> = Vec::new();
        for name in FIXTURES {
            let utterance = fixture(name);
            reference.extend(keys(&be.transcribe_samples(&utterance).unwrap()));
            samples.extend_from_slice(&utterance);
        }
        let single = keys(&be.transcribe_samples(&samples).unwrap());
        eprintln!(
            "seam audit: {:.1}s of speech, {} reference words, {} single-pass words",
            samples.len() as f32 / SR,
            reference.len(),
            single.len()
        );

        // Three seam placements: mid-sentence, and two that cut the previous
        // window off mid-word ("…the AP" for "API", "…the new author" for
        // "authentication"). Production chunks at 600 s; the teens are the
        // adversarial end of the same code path.
        for chunk_s in [15.5_f32, 20.0, 25.0] {
            audit(
                &mut be,
                &samples,
                &reference,
                &single,
                chunk_s,
                &format!("chunk={chunk_s}s"),
            );
        }
    }

    #[test]
    fn chunked_merge_survives_silence_between_utterances() {
        let Some(mut be) = backend_or_skip() else {
            return;
        };

        let gap = vec![0.0_f32; (3.0 * SR) as usize];
        let mut samples: Vec<f32> = Vec::new();
        let mut reference: Vec<String> = Vec::new();
        for name in FIXTURES {
            let utterance = fixture(name);
            reference.extend(keys(&be.transcribe_samples(&utterance).unwrap()));
            samples.extend_from_slice(&utterance);
            samples.extend_from_slice(&gap);
        }
        let single = keys(&be.transcribe_samples(&samples).unwrap());

        audit(
            &mut be,
            &samples,
            &reference,
            &single,
            20.0,
            "silence-padded chunk=20s",
        );
    }
}
