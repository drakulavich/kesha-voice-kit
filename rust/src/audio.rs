use std::borrow::Cow;
use std::ops::ControlFlow;
use std::path::Path;

use anyhow::{Context, Result};
use audioadapter_buffers::direct::SequentialSliceOfVecs;
use rubato::{
    Async, FixedAsync, Resampler, SincInterpolationParameters, SincInterpolationType,
    WindowFunction,
};
use symphonia::core::codecs::audio::{AudioCodecParameters, AudioDecoderOptions};
use symphonia::core::codecs::registry::CodecRegistry;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::probe::{Hint, Probe};
use symphonia::core::formats::{FormatOptions, FormatReader, TrackType};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;

use crate::coded_bail;

// Keep in step with the symphonia features in rust/Cargo.toml.
const SUPPORTED_AUDIO: &str = "ogg, opus, mp3, m4a, aac, wav, flac, aiff and webm";
use crate::debug::stage;
use crate::errors::{CodedContext, ErrorCode};

pub(crate) const TARGET_SAMPLE_RATE: u32 = 16000;

fn get_codec_registry() -> CodecRegistry {
    let mut registry = CodecRegistry::new();
    symphonia::default::register_enabled_codecs(&mut registry);
    registry.register_audio_decoder::<symphonia_adapter_libopus::OpusDecoder>();
    registry
}

/// Build a [`Hint`] from a file path's extension, normalised to lowercase.
///
/// Symphonia's internal extension matching is case-insensitive today,
/// but normalising at the boundary is a defensive zero-cost guard
/// against an upstream contract change. Inputs like `recording.OGG`
/// from Windows downloads or `.M4A` from a screen-recorder export
/// continue to probe correctly even if symphonia tightens the match.
///
/// Returns an empty [`Hint`] when the path has no extension or the
/// extension is non-UTF-8.
fn build_hint(path: &Path) -> Hint {
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(&ext.to_ascii_lowercase());
    }
    hint
}

struct OpenedTrack {
    format: Box<dyn FormatReader>,
    track_id: u32,
    codec_params: AudioCodecParameters,
    num_frames: Option<u64>,
}

/// Open `path`, probe format + select the first supported audio track.
/// Shared by the decode loop and the duration probes so container
/// detection + error messages live in one place.
fn open_format(path: &Path) -> Result<OpenedTrack> {
    let src = std::fs::File::open(path).map_err(|e| {
        let code = if e.kind() == std::io::ErrorKind::NotFound {
            ErrorCode::InputNotFound
        } else {
            ErrorCode::BadAudio
        };
        let message = if code == ErrorCode::InputNotFound {
            format!("file not found: {}", path.display())
        } else {
            format!("could not open audio file: {}: {e}", path.display())
        };
        anyhow::Error::new(crate::errors::CodedError { code, message })
    })?;
    if src.metadata().is_ok_and(|m| m.len() == 0) {
        coded_bail!(
            ErrorCode::BadAudio,
            "{} is empty (0 bytes); pass a file that holds audio",
            path.display()
        );
    }
    let mss = MediaSourceStream::new(Box::new(src), Default::default());

    let hint = build_hint(path);

    let mut probe = Probe::default();
    symphonia::default::register_enabled_formats(&mut probe);

    // symphonia 0.5 panicked inside the probe on a WAV declaring sample rate 0; keep the guard for other headers.
    let probed = match crate::errors::catch_panic(|| {
        probe.probe(
            &hint,
            mss,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
    }) {
        Ok(Ok(probed)) => probed,
        Ok(Err(e)) => {
            crate::dtrace!("audio::probe_failed path={} err={e}", path.display());
            coded_bail!(
                ErrorCode::BadAudio,
                "unsupported audio format: {}; Kesha reads {SUPPORTED_AUDIO}",
                path.display()
            )
        }
        Err(panic) => coded_bail!(
            ErrorCode::BadAudio,
            "malformed audio header in: {}: {panic}; re-export the file",
            path.display()
        ),
    };

    let track = probed
        .first_track_known_codec(TrackType::Audio)
        .with_context(|| format!("no supported audio tracks in: {}", path.display()))
        .coded(ErrorCode::BadAudio)?;

    let track_id = track.id;
    let num_frames = track.num_frames;
    let codec_params = track
        .codec_params
        .as_ref()
        .and_then(|p| p.audio())
        .cloned()
        .with_context(|| format!("no supported audio tracks in: {}", path.display()))
        .coded(ErrorCode::BadAudio)?;
    if codec_params.sample_rate == Some(0) {
        coded_bail!(
            ErrorCode::BadAudio,
            "malformed audio header in: {}: sample rate 0; re-export the file",
            path.display()
        );
    }
    Ok(OpenedTrack {
        format: probed,
        track_id,
        codec_params,
        num_frames,
    })
}

/// Stream `path` through the decoder, handing every decoded buffer's
/// interleaved samples, the channel count and the track's sample rate to
/// `on_samples`. Consumers that don't need the audio itself must not
/// retain the slice, so they stay O(1) in memory.
fn decode_packets<F: FnMut(&[f32], usize, u32) -> Result<ControlFlow<()>>>(
    path: &Path,
    mut on_samples: F,
) -> Result<()> {
    let OpenedTrack {
        mut format,
        track_id,
        codec_params,
        ..
    } = open_format(path)?;

    let sample_rate = codec_params
        .sample_rate
        .with_context(|| format!("unknown sample rate in: {}", path.display()))
        .coded(ErrorCode::BadAudio)?;
    let channels = codec_params.channels.as_ref().map_or(1, |c| c.count());

    let dec_opts = AudioDecoderOptions::default();
    let codec_registry = get_codec_registry();
    let mut decoder = codec_registry
        .make_audio_decoder(&codec_params, &dec_opts)
        .with_context(|| format!("unsupported codec in: {}", path.display()))
        .coded(ErrorCode::BadAudio)?;

    let mut samples: Vec<f32> = Vec::new();

    loop {
        let packet = match format.next_packet() {
            Ok(Some(p)) => p,
            Ok(None) | Err(SymphoniaError::IoError(_)) | Err(SymphoniaError::ResetRequired) => {
                break
            }
            Err(e) => {
                return Err(e)
                    .with_context(|| format!("decode error in: {}", path.display()))
                    .coded(ErrorCode::BadAudio)
            }
        };

        while !format.metadata().is_latest() {
            format.metadata().pop();
        }

        if packet.track_id != track_id {
            continue;
        }

        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymphoniaError::IoError(_)) | Err(SymphoniaError::DecodeError(_)) => continue,
            Err(e) => {
                return Err(e)
                    .with_context(|| format!("decode error in: {}", path.display()))
                    .coded(ErrorCode::BadAudio)
            }
        };

        decoded.copy_to_vec_interleaved(&mut samples);
        if on_samples(&samples, channels, sample_rate)?.is_break() {
            break;
        }
    }

    Ok(())
}

fn mix_to_mono(samples: &[f32], channels: usize, mono: &mut Vec<f32>) {
    if channels <= 1 {
        mono.extend_from_slice(samples);
        return;
    }
    mono.extend(
        samples
            .chunks_exact(channels)
            .map(|frame| frame.iter().sum::<f32>() / channels as f32),
    );
}

/// One filter shape for every resampling path in the engine, so live capture and
/// batch decode reach the model through the same filter. `FixedAsync::Input`
/// makes `input_frames_next()` a constant `chunk_size`, which is what lets the
/// live path buffer whole blocks.
fn sinc_resampler(ratio: f64, chunk_size: usize) -> Result<Async<f32>> {
    let sinc_len = 128;
    let window = WindowFunction::BlackmanHarris2;
    let params = SincInterpolationParameters {
        sinc_len,
        f_cutoff: None,
        interpolation: SincInterpolationType::Cubic,
        oversampling_factor: 256,
        window,
    };
    Async::<f32>::new_sinc(ratio, 1.1, &params, chunk_size, 1, FixedAsync::Input)
        .context("failed to create resampler")
}

const RESAMPLER_CHUNK_SIZE: usize = 1024;

/// A resampler that outlives a single call, so a live session's chunk boundaries
/// don't each get a flushed-and-restarted filter the way repeated
/// [`resample_mono`] calls would.
pub(crate) struct StreamResampler {
    inner: Option<Async<f32>>,
    pending: Vec<f32>,
    ratio: f64,
}

impl StreamResampler {
    pub(crate) fn new(src_rate: u32, dst_rate: u32) -> Result<Self> {
        if src_rate == 0 {
            anyhow::bail!("the audio reports a sample rate of 0 Hz");
        }
        let ratio = dst_rate as f64 / src_rate as f64;
        let inner = if src_rate == dst_rate {
            None
        } else {
            Some(sinc_resampler(ratio, RESAMPLER_CHUNK_SIZE)?)
        };
        Ok(Self {
            inner,
            pending: Vec::new(),
            ratio,
        })
    }

    /// Converts as many whole blocks as `samples` completes, carrying the
    /// remainder into the next call so no input is dropped at a boundary.
    pub(crate) fn push(&mut self, samples: &[f32]) -> Result<Vec<f32>> {
        let Some(resampler) = self.inner.as_mut() else {
            return Ok(samples.to_vec());
        };

        self.pending.extend_from_slice(samples);
        let mut out = Vec::new();
        let mut consumed = 0usize;
        loop {
            let needed = resampler.input_frames_next();
            if self.pending.len() - consumed < needed {
                break;
            }
            let block = vec![self.pending[consumed..consumed + needed].to_vec()];
            out.extend_from_slice(&process_block(resampler, &block, needed)?);
            consumed += needed;
        }
        self.pending.drain(..consumed);
        Ok(out)
    }

    /// Zero-pads the leftover partial block and keeps only the output that
    /// corresponds to real input, matching `resample_mono`'s tail handling.
    pub(crate) fn drain(&mut self) -> Result<Vec<f32>> {
        let Some(resampler) = self.inner.as_mut() else {
            return Ok(std::mem::take(&mut self.pending));
        };
        if self.pending.is_empty() {
            return Ok(Vec::new());
        }

        let remaining = self.pending.len();
        let needed = resampler.input_frames_next();
        let mut last = std::mem::take(&mut self.pending);
        last.resize(needed, 0.0);
        let block = vec![last];
        let produced = process_block(resampler, &block, needed)?;
        let real = ((remaining as f64 * self.ratio) as usize).min(produced.len());
        Ok(produced[..real].to_vec())
    }
}

fn process_block(
    resampler: &mut Async<f32>,
    block: &[Vec<f32>],
    frames: usize,
) -> Result<Vec<f32>> {
    let input = SequentialSliceOfVecs::new(block, 1, frames)
        .context("failed to create resampler input adapter")?;
    let out_max = resampler.output_frames_max();
    let mut out_data: Vec<Vec<f32>> = vec![vec![0.0f32; out_max]; 1];
    let mut output = SequentialSliceOfVecs::new_mut(&mut out_data, 1, out_max)
        .context("failed to create resampler output adapter")?;
    let (_frames_in, frames_out) = resampler
        .process_into_buffer(&input, &mut output, None)
        .context("resampling failed")?;
    out_data[0].truncate(frames_out);
    Ok(out_data.remove(0))
}

pub(crate) fn resample_mono<'a>(
    samples: impl Into<Cow<'a, [f32]>>,
    src_rate: u32,
    dst_rate: u32,
) -> Result<Vec<f32>> {
    let samples = samples.into();
    if src_rate == dst_rate {
        return Ok(samples.into_owned());
    }

    let mut resampler = StreamResampler::new(src_rate, dst_rate)?;
    let mut out = Vec::with_capacity(samples.len() * dst_rate as usize / src_rate as usize);
    for piece in samples.chunks(RESAMPLER_CHUNK_SIZE) {
        out.extend(resampler.push(piece)?);
    }
    out.extend(resampler.drain()?);
    Ok(out)
}

/// Hands over 16 kHz mono in pieces while the file decodes, so the source-rate audio is never held whole.
pub(crate) fn decode_resampled(
    path: &Path,
    mut on_piece: impl FnMut(Vec<f32>) -> Result<()>,
) -> Result<()> {
    let mut resampler = None;
    let mut mono: Vec<f32> = Vec::new();
    decode_packets(path, |samples, channels, rate| {
        mono.clear();
        mix_to_mono(samples, channels, &mut mono);
        let resampler = match &mut resampler {
            Some(open) => open,
            None => resampler.insert(StreamResampler::new(rate, TARGET_SAMPLE_RATE)?),
        };
        on_piece(resampler.push(&mono)?)?;
        Ok(ControlFlow::Continue(()))
    })?;
    match resampler {
        Some(mut resampler) => on_piece(resampler.drain()?),
        None => Ok(()),
    }
}

/// Takes `&Path` rather than `&str`: the sole call site that needed to
/// express an arbitrary OS path without a lossy round-trip (#958).
pub fn load_audio(path: &Path) -> Result<Vec<f32>> {
    stage("audio", || {
        let mut resampled = Vec::new();
        decode_resampled(path, |piece| {
            resampled.extend(piece);
            Ok(())
        })?;
        Ok(resampled)
    })
}

/// Decodes only what the first `max_seconds` need, so a long recording is not decoded whole.
pub fn load_audio_truncated(path: &str, max_seconds: f32) -> Result<Vec<f32>> {
    stage("audio", || {
        let path = Path::new(path);
        let params = open_format(path)?.codec_params;
        let rate = params.sample_rate.unwrap_or(TARGET_SAMPLE_RATE);
        // A second past the window keeps the resampler's zero-padded flush out of it.
        let keep = ((max_seconds + 1.0) * rate as f32) as usize;
        let mut mono: Vec<f32> = Vec::new();
        decode_packets(path, |samples, channels, _| {
            mix_to_mono(samples, channels, &mut mono);
            Ok(if mono.len() >= keep {
                ControlFlow::Break(())
            } else {
                ControlFlow::Continue(())
            })
        })?;
        let samples = resample_mono(mono, rate, TARGET_SAMPLE_RATE)?;
        let max_samples = (max_seconds * TARGET_SAMPLE_RATE as f32) as usize;
        Ok(samples.into_iter().take(max_samples).collect())
    })
}

/// Probe audio duration in seconds without decoding. Returns `None` when the
/// container reports neither a frame count nor its own length (some streaming Ogg/Opus files);
/// callers should treat `None` as "unknown — skip auto-trigger" rather than
/// falling back to a decode-and-measure, which would defeat the purpose of a
/// cheap probe.
pub fn probe_duration_seconds(path: &str) -> Result<Option<f32>> {
    let track = open_format(Path::new(path))?;
    match (track.num_frames, track.codec_params.sample_rate) {
        (Some(n), Some(sr)) if sr > 0 => Ok(Some(n as f32 / sr as f32)),
        // WebM names its length for the whole file, not for the track.
        _ => {
            let info = track.format.media_info();
            let length = info.time_base.zip(info.duration);
            Ok(length
                .and_then(|(base, ticks)| base.calc_duration(ticks))
                .map(|t| t.as_secs_f64() as f32))
        }
    }
}

const DIGITAL_SILENCE_PEAK: f32 = 1.0 / 32768.0;

pub fn samples_are_digital_silence(samples: &[f32]) -> bool {
    samples.iter().all(|s| s.abs() <= DIGITAL_SILENCE_PEAK)
}

/// Stops decoding at the first sample above one 16-bit step, so audio with sound costs a packet or two.
pub fn is_digital_silence(path: &Path) -> Result<bool> {
    let mut decoded = 0usize;
    let mut silent = true;
    decode_packets(path, |samples, _, _| {
        decoded += samples.len();
        Ok(if !samples_are_digital_silence(samples) {
            silent = false;
            ControlFlow::Break(())
        } else {
            ControlFlow::Continue(())
        })
    })?;
    // A file that decodes to nothing is damaged, not silent: the backend reports it.
    Ok(silent && decoded > 0)
}

/// Validate that the file is a supported audio container with at least one
/// audio track. Reads container headers only — never decodes frames or
/// scans for `n_frames` (so it stays cheap even for the Xing-less CBR MP3
/// worst case). Errors on:
///
/// - `"unsupported audio format: ..."` — no symphonia demuxer for the
///   container, e.g. m4a without the `isomp4` feature.
/// - `"no supported audio tracks in: ..."` — video-only / corrupted
///   container, e.g. a webm carrying only a VP8 video track.
///
/// Designed to be called once at the top of every transcribe entry point
/// so the user sees a clean symphonia error instead of a cryptic
/// downstream backend failure (FluidAudio's "Swift bridge error:
/// Transcription failed" is the worst offender, since it lands ~25 s into
/// the ASR cold-load on a file we knew at the top was unusable).
pub fn ensure_audio_track(path: &str) -> Result<()> {
    open_format(Path::new(path)).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_wav(dir: &Path, name: &str, samples: &[f32]) -> std::path::PathBuf {
        let path = dir.join(name);
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 16_000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut w = hound::WavWriter::create(&path, spec).unwrap();
        for s in samples {
            w.write_sample((s * 32767.0) as i16).unwrap();
        }
        w.finalize().unwrap();
        path
    }

    // #1578: the ASR model hears "Thank you." in 0.1, 0.2 and 1.5 s of zeros.
    #[test]
    fn digital_silence_is_detected_and_any_sound_is_not() {
        let dir = tempfile::tempdir().unwrap();
        for secs in [0.1f32, 0.2, 1.5, 3.0] {
            let zeros = vec![0.0; (secs * 16_000.0) as usize];
            let path = write_wav(dir.path(), &format!("zeros-{secs}.wav"), &zeros);
            assert!(is_digital_silence(&path).unwrap(), "{secs}s of zeros");
        }
        let mut late_click = vec![0.0; 24_000];
        late_click[23_000] = 0.01;
        let path = write_wav(dir.path(), "late-click.wav", &late_click);
        assert!(!is_digital_silence(&path).unwrap());

        let header_only = write_wav(dir.path(), "header-only.wav", &[]);
        assert!(!matches!(is_digital_silence(&header_only), Ok(true)));
    }

    #[test]
    fn truncated_load_matches_the_start_of_a_full_decode() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("stereo-44k-15s.wav");
        let spec = hound::WavSpec {
            channels: 2,
            sample_rate: 44_100,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut w = hound::WavWriter::create(&path, spec).unwrap();
        for i in 0..44_100 * 15 {
            let t = i as f32 / 44_100.0;
            let v = (t * 440.0 * std::f32::consts::TAU).sin() * 0.5;
            w.write_sample((v * 32767.0) as i16).unwrap();
            w.write_sample((v * 16383.0) as i16).unwrap();
        }
        w.finalize().unwrap();

        let full = load_audio(&path).unwrap();
        let truncated = load_audio_truncated(path.to_str().unwrap(), 10.0).unwrap();
        assert_eq!(truncated.len(), 160_000);
        assert_eq!(truncated, full[..160_000]);
    }

    #[test]
    fn a_file_resampled_packet_by_packet_equals_one_resampled_whole() {
        let dir = tempfile::tempdir().unwrap();
        for (rate, frames) in [
            (8_000, 30_001_usize),
            (16_000, 5_000),
            (44_100, 100_000),
            (48_000, 1),
        ] {
            let whole: Vec<f32> = (0..frames)
                .map(|i| f32::from((i * 7_919 % 30_011) as i16) / 32_768.0)
                .collect();
            let path = dir.path().join(format!("{rate}.wav"));
            let spec = hound::WavSpec {
                channels: 2,
                sample_rate: rate,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            };
            let mut w = hound::WavWriter::create(&path, spec).unwrap();
            for s in &whole {
                w.write_sample((s * 32_768.0) as i16).unwrap();
                w.write_sample((s * 32_768.0) as i16).unwrap();
            }
            w.finalize().unwrap();

            let loaded = load_audio(&path).unwrap();
            assert_eq!(
                loaded,
                resample_mono(whole.as_slice(), rate, 16_000).unwrap(),
                "{rate}"
            );
            let mut whole_blocks = whole;
            whole_blocks.resize(frames.next_multiple_of(1024), 0.0);
            let never_drained = resample_mono(whole_blocks, rate, 16_000).unwrap();
            assert_eq!(loaded, never_drained[..loaded.len()], "{rate}");
        }
    }

    fn mixed(samples: &[f32], channels: usize) -> Vec<f32> {
        let mut mono = Vec::new();
        mix_to_mono(samples, channels, &mut mono);
        mono
    }

    #[test]
    fn mix_to_mono_passes_mono_through() {
        let samples = vec![0.1, -0.2, 0.3];
        assert_eq!(mixed(&samples, 1), samples);
    }

    #[test]
    fn mix_to_mono_averages_interleaved_frames() {
        let stereo = vec![1.0, 0.0, 0.0, 1.0, -1.0, -1.0];
        assert_eq!(mixed(&stereo, 2), vec![0.5, 0.5, -1.0]);

        let six = vec![0.6; 6];
        let mono = mixed(&six, 6);
        assert_eq!(mono.len(), 1);
        assert!((mono[0] - 0.6).abs() < 1e-6);
    }

    #[test]
    fn mix_to_mono_does_not_panic_on_zero_channels() {
        let samples = vec![0.1, 0.2];
        assert_eq!(mixed(&samples, 0), samples);
    }

    #[test]
    fn resample_mono_same_rate_is_identity() {
        let samples = vec![0.25; 480];
        assert_eq!(resample_mono(&samples, 16000, 16000).unwrap(), samples);
    }

    #[test]
    fn resample_mono_output_length_tracks_ratio() {
        for src in [8000u32, 22050, 44100, 48000] {
            let one_second = vec![0.0f32; src as usize];
            let out = resample_mono(&one_second, src, 16000).unwrap();
            let expected = 16000f64;
            let delta = (out.len() as f64 - expected).abs();
            assert!(
                delta <= 16.0,
                "{src} Hz -> 16 kHz produced {} frames, expected ~{expected}",
                out.len()
            );
        }
    }

    #[test]
    fn resample_mono_upsamples_short_input() {
        let out = resample_mono(vec![0.0f32; 800], 8000, 16000).unwrap();
        let delta = (out.len() as i64 - 1600).abs();
        assert!(delta <= 16, "expected ~1600 frames, got {}", out.len());
    }
}
