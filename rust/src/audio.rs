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
/// interleaved samples to `on_samples`. Returns the track's sample rate and
/// channel count. Consumers that don't need the audio itself must not retain
/// the slice, so they stay O(1) in memory.
fn decode_packets<F: FnMut(&[f32]) -> ControlFlow<()>>(
    path: &Path,
    mut on_samples: F,
) -> Result<(u32, usize)> {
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
        if on_samples(&samples).is_break() {
            break;
        }
    }

    Ok((sample_rate, channels))
}

fn decode_audio(path: &Path) -> Result<(Vec<f32>, u32, usize)> {
    let mut all_samples: Vec<f32> = Vec::new();
    let (sample_rate, channels) = decode_packets(path, |samples| {
        all_samples.extend_from_slice(samples);
        ControlFlow::Continue(())
    })?;
    Ok((all_samples, sample_rate, channels))
}

fn mix_to_mono(samples: &[f32], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return samples.to_vec();
    }
    samples
        .chunks_exact(channels)
        .map(|frame| frame.iter().sum::<f32>() / channels as f32)
        .collect()
}

/// One filter shape for every resampling path in the engine, so live capture and
/// batch decode reach the model through the same filter. `FixedAsync::Input`
/// makes `input_frames_next()` a constant `chunk_size`, which is what lets the
/// live path buffer whole blocks.
pub(crate) fn sinc_resampler(ratio: f64, chunk_size: usize) -> Result<Async<f32>> {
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

pub(crate) const RESAMPLER_CHUNK_SIZE: usize = 1024;

pub(crate) fn resample_mono(samples: &[f32], src_rate: u32, dst_rate: u32) -> Result<Vec<f32>> {
    if src_rate == dst_rate {
        return Ok(samples.to_vec());
    }

    let ratio = dst_rate as f64 / src_rate as f64;
    let chunk_size = RESAMPLER_CHUNK_SIZE;
    let channels = 1usize;

    let mut resampler = sinc_resampler(ratio, chunk_size)?;

    let input_data = [samples.to_vec()];
    let total_frames = input_data[0].len();

    let mut output_mono: Vec<f32> =
        Vec::with_capacity((total_frames as f64 * ratio * 1.1) as usize);

    let mut frame_offset = 0usize;

    while frame_offset + chunk_size <= total_frames {
        let frames_needed = resampler.input_frames_next();
        if frame_offset + frames_needed > total_frames {
            break;
        }

        let chunk: Vec<Vec<f32>> = input_data
            .iter()
            .map(|ch| ch[frame_offset..frame_offset + frames_needed].to_vec())
            .collect();

        let input_adapter = SequentialSliceOfVecs::new(&chunk, channels, frames_needed)
            .context("failed to create input adapter")?;

        let out_max = resampler.output_frames_max();
        let mut out_data: Vec<Vec<f32>> = vec![vec![0.0f32; out_max]; channels];
        let mut output_adapter = SequentialSliceOfVecs::new_mut(&mut out_data, channels, out_max)
            .context("failed to create output adapter")?;

        let (_frames_in, frames_out) = resampler
            .process_into_buffer(&input_adapter, &mut output_adapter, None)
            .context("resampling failed")?;

        output_mono.extend_from_slice(&out_data[0][..frames_out]);
        frame_offset += frames_needed;
    }

    // Flush remaining samples with zero-padding
    if frame_offset < total_frames {
        let remaining = total_frames - frame_offset;
        let frames_needed = resampler.input_frames_next();
        let mut last_chunk: Vec<f32> = input_data[0][frame_offset..].to_vec();
        last_chunk.resize(frames_needed, 0.0);

        let chunk: Vec<Vec<f32>> = vec![last_chunk];
        let input_adapter = SequentialSliceOfVecs::new(&chunk, channels, frames_needed)
            .context("failed to create input adapter")?;

        let out_max = resampler.output_frames_max();
        let mut out_data: Vec<Vec<f32>> = vec![vec![0.0f32; out_max]; channels];
        let mut output_adapter = SequentialSliceOfVecs::new_mut(&mut out_data, channels, out_max)
            .context("failed to create output adapter")?;

        let (_frames_in, frames_out) = resampler
            .process_into_buffer(&input_adapter, &mut output_adapter, None)
            .context("resampling failed")?;

        // Only keep output proportional to remaining real input
        let real_out = ((remaining as f64 * ratio) as usize).min(frames_out);
        output_mono.extend_from_slice(&out_data[0][..real_out]);
    }

    Ok(output_mono)
}

/// Takes `&Path` rather than `&str`: the sole call site that needed to
/// express an arbitrary OS path without a lossy round-trip (#958).
pub fn load_audio(path: &Path) -> Result<Vec<f32>> {
    stage("audio", || {
        let (interleaved, sample_rate, channels) = decode_audio(path)?;
        let mono = mix_to_mono(&interleaved, channels);
        resample_mono(&mono, sample_rate, TARGET_SAMPLE_RATE)
    })
}

/// Decodes only what the first `max_seconds` need, so a long recording is not decoded whole.
pub fn load_audio_truncated(path: &str, max_seconds: f32) -> Result<Vec<f32>> {
    stage("audio", || {
        let path = Path::new(path);
        let params = open_format(path)?.codec_params;
        let rate = params.sample_rate.unwrap_or(TARGET_SAMPLE_RATE);
        let channels = params.channels.as_ref().map_or(1, |c| c.count());
        // A second past the window keeps the resampler's zero-padded flush out of it.
        let keep = ((max_seconds + 1.0) * rate as f32) as usize * channels;
        let mut interleaved: Vec<f32> = Vec::new();
        let (sample_rate, channels) = decode_packets(path, |samples| {
            interleaved.extend_from_slice(samples);
            if interleaved.len() >= keep {
                ControlFlow::Break(())
            } else {
                ControlFlow::Continue(())
            }
        })?;
        let mono = mix_to_mono(&interleaved, channels);
        let samples = resample_mono(&mono, sample_rate, TARGET_SAMPLE_RATE)?;
        let max_samples = (max_seconds * TARGET_SAMPLE_RATE as f32) as usize;
        Ok(samples.into_iter().take(max_samples).collect())
    })
}

/// Probe audio duration in seconds without decoding. Returns `None` when the
/// container doesn't report a frame count (some streaming Ogg/Opus files);
/// callers should treat `None` as "unknown — skip auto-trigger" rather than
/// falling back to a decode-and-measure, which would defeat the purpose of a
/// cheap probe.
pub fn probe_duration_seconds(path: &str) -> Result<Option<f32>> {
    let track = open_format(Path::new(path))?;
    match (track.num_frames, track.codec_params.sample_rate) {
        (Some(n), Some(sr)) if sr > 0 => Ok(Some(n as f32 / sr as f32)),
        _ => Ok(None),
    }
}

/// Measure audio duration in seconds by streaming the file through the decoder
/// and counting frames, retaining no samples. Unlike [`probe_duration_seconds`]
/// it answers for containers that declare no frame count, but it costs a full
/// decode pass and errors on containers that decode to nothing (truncated or
/// metadata-only) — call it only when the duration is required, never for
/// advisory routing decisions.
pub fn measure_duration_seconds(path: &str) -> Result<f32> {
    let mut decoded_samples = 0usize;
    let (sample_rate, channels) = decode_packets(Path::new(path), |samples| {
        decoded_samples += samples.len();
        ControlFlow::Continue(())
    })?;
    let frames = decoded_samples / channels.max(1);
    if frames == 0 || sample_rate == 0 {
        coded_bail!(
            ErrorCode::BadAudio,
            "decoded no audio frames from: {path} (the container may be truncated or hold only metadata); \
             re-export the file or transcribe without timestamps"
        );
    }
    Ok(frames as f32 / sample_rate as f32)
}

const DIGITAL_SILENCE_PEAK: f32 = 1.0 / 32768.0;

pub fn samples_are_digital_silence(samples: &[f32]) -> bool {
    samples.iter().all(|s| s.abs() <= DIGITAL_SILENCE_PEAK)
}

/// Stops decoding at the first sample above one 16-bit step, so audio with sound costs a packet or two.
pub fn is_digital_silence(path: &Path) -> Result<bool> {
    let mut decoded = 0usize;
    let mut silent = true;
    decode_packets(path, |samples| {
        decoded += samples.len();
        if !samples_are_digital_silence(samples) {
            silent = false;
            ControlFlow::Break(())
        } else {
            ControlFlow::Continue(())
        }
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
    fn mix_to_mono_passes_mono_through() {
        let samples = vec![0.1, -0.2, 0.3];
        assert_eq!(mix_to_mono(&samples, 1), samples);
    }

    #[test]
    fn mix_to_mono_averages_interleaved_frames() {
        let stereo = vec![1.0, 0.0, 0.0, 1.0, -1.0, -1.0];
        assert_eq!(mix_to_mono(&stereo, 2), vec![0.5, 0.5, -1.0]);

        let six = vec![0.6; 6];
        let mixed = mix_to_mono(&six, 6);
        assert_eq!(mixed.len(), 1);
        assert!((mixed[0] - 0.6).abs() < 1e-6);
    }

    #[test]
    fn mix_to_mono_does_not_panic_on_zero_channels() {
        let samples = vec![0.1, 0.2];
        assert_eq!(mix_to_mono(&samples, 0), samples);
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
        let out = resample_mono(&vec![0.0f32; 800], 8000, 16000).unwrap();
        let delta = (out.len() as i64 - 1600).abs();
        assert!(delta <= 16, "expected ~1600 frames, got {}", out.len());
    }
}
