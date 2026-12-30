//! TTS dispatcher: route a [`SayOptions`] request to the right per-engine
//! pipeline (Kokoro / GigaEdge), thread SSML segmentation through it,
//! and encode the result into the caller's chosen wire format.
//!
//! The entry point is [`say`], synth-and-encode (re-exported from `tts/mod.rs`).

use std::path::Path;
use std::time::Instant;

use super::charsiu::Charsiu;
use super::encode::OutputFormat;
use super::sessions::KokoroSession;
use super::{
    en, encode, g2p, gigaedge, kokoro, ru, seam, ssml, EngineChoice, SayOptions, TtsError,
    MAX_TEXT_CHARS,
};

/// Per-`<break>` ceiling so a hostile SSML input can't allocate gigabytes of
/// silence. 30s × 24 kHz × 4 B ≈ 2.9 MB max per tag, easily affordable.
const MAX_BREAK_SECS: f64 = 30.0;

const WARN_BREAK_CAPPED: &str = "break-capped";

fn silence_len(dur: std::time::Duration, sample_rate: u32) -> usize {
    let asked = dur.as_secs_f64();
    if asked > MAX_BREAK_SECS {
        crate::tts::warn::warn_once(
            WARN_BREAK_CAPPED,
            &format!("<break> of {asked}s capped to {MAX_BREAK_SECS}s, the longest pause one break can insert"),
        );
    }
    (asked.min(MAX_BREAK_SECS) * sample_rate as f64).round() as usize
}

/// Engine-safe playback rate: Kokoro honors rate within ~7% of theoretical at these endpoints (#236).
pub const RATE_RANGE: std::ops::RangeInclusive<f32> = 0.5..=2.0;

/// Refuse a `--rate` no engine can honour before one is chosen: FluidAudio's Swift traps on 0 (T4-3).
pub fn validate_rate(rate: f32) -> Result<(), String> {
    if rate.is_finite() && RATE_RANGE.contains(&rate) {
        return Ok(());
    }
    Err(format!(
        "--rate must be between {:.1} and {:.1} (got {rate})",
        RATE_RANGE.start(),
        RATE_RANGE.end()
    ))
}

/// Saturating composition of the CLI `--rate` flag with an SSML
/// `<prosody rate>` multiplier. Both factors are unit-less multipliers
/// against the engine's default rate; the result is clamped to the
/// engine-safe range so downstream `GigaEdge::synthesize` / `Kokoro::infer` never
/// see a 0× or 10× rate that would render unintelligible audio.
///
/// Range pinned to `0.5..=2.0` per the #236 spike findings: Kokoro
/// (`kokoro-82M`) honors rate within ~7% of theoretical at these endpoints;
/// past them quality degrades. Single source of truth for the clamp range —
/// change here and the shared walker in `walk_segments` picks it up.
///
/// Emits a `warn_once` to stderr the first time a clamp diverges from
/// the raw product — without that line, an SSML `rate="300%"` capped to
/// `2.0` looks indistinguishable from a clean 2× rate (#267 F9).
fn compose_rate(cli_rate: f32, ssml_rate: f32) -> f32 {
    let raw = cli_rate * ssml_rate;
    let clamped = raw.clamp(*RATE_RANGE.start(), *RATE_RANGE.end());
    // Exact bound check, not `(raw - clamped).abs() > EPSILON`: at raw≈0.5
    // the f32 ULP (~6e-8) is below `EPSILON` (~1.2e-7), so a value one ULP
    // outside the bound would clamp silently (Greptile P2 on #287). NaN
    // is unordered against any bound → `contains` returns false → the
    // warning DOES fire ("rate NaN ... clamped to NaN"). That's
    // intentional: NaN here means an upstream bug parsed `cli_rate` or
    // `ssml_rate` as not-a-number, and surfacing it on stderr beats
    // silently propagating NaN sample-rate params downstream.
    if !RATE_RANGE.contains(&raw) {
        crate::tts::warn::warn_once(
            "compose-rate-clamped",
            &format!(
                "rate {raw:.2} (cli={cli_rate:.2} × ssml={ssml_rate:.2}) \
                 clamped to {clamped:.2} (engine-safe range 0.5..=2.0)"
            ),
        );
    }
    clamped
}

pub(crate) const WARN_EXPAND_ABBREV_IGNORED: &str = "no-expand-abbrev-ignored";

/// `--no-expand-abbrev` is accepted on every voice but only the English
/// Kokoro path can act on it; the rest spell initialisms inside their
/// own G2P with no opt-out, so the request is announced rather than dropped (#842).
fn warn_expand_abbrev_ignored(engine: &str) {
    crate::tts::warn::warn_once(
        WARN_EXPAND_ABBREV_IGNORED,
        &format!(
            "--no-expand-abbrev has no effect with {engine}: acronym expansion is suppressible \
             only for English on ONNX Kokoro builds. Synthesizing with the \
             engine's own initialism handling instead."
        ),
    );
}

/// Synthesize speech and return WAV bytes (mono float32; sample rate depends on engine).
///
/// Loads the ONNX session fresh on each call (~100-800ms); callers that synthesize
/// in a loop should hold an engine handle and drive it via `infer` directly.
pub fn say(opts: SayOptions) -> Result<Vec<u8>, TtsError> {
    if opts.text.is_empty() {
        return Err(TtsError::EmptyText);
    }
    let len = opts.text.chars().count();
    if len > MAX_TEXT_CHARS {
        return Err(TtsError::TextTooLong {
            max: MAX_TEXT_CHARS,
            actual: len,
        });
    }
    let engine_label = engine_label(&opts.engine);
    crate::dtrace!(
        "tts::say engine={engine_label} lang={} ssml={} chars={len}",
        opts.lang,
        opts.ssml
    );

    match opts.engine {
        #[cfg(all(system_kokoro, target_arch = "aarch64"))]
        EngineChoice::FluidKokoro { voice_id, speed } => {
            if !opts.expand_abbrev {
                warn_expand_abbrev_ignored("FluidAudio Kokoro voices");
            }
            super::fluid_kokoro::with_kokoro(voice_id, |kokoro| {
                say_fluid_kokoro(kokoro, opts.text, voice_id, speed, opts.format, opts.ssml)
            })
        }
        EngineChoice::GigaEdge {
            voice_id,
            model_dir,
            voice,
            speed,
        } => say_gigaedge(
            opts.text,
            voice_id,
            model_dir,
            voice,
            speed,
            opts.format,
            opts.ssml,
            opts.expand_abbrev,
        ),
        EngineChoice::Kokoro {
            voice_id,
            model_path,
            voice_path,
            speed,
        } => say_kokoro(
            opts.text,
            voice_id,
            opts.lang,
            model_path,
            voice_path,
            speed,
            opts.format,
            opts.ssml,
            opts.expand_abbrev,
        ),
    }
}

fn engine_label(engine: &EngineChoice) -> &'static str {
    match engine {
        EngineChoice::Kokoro { .. } => "kokoro",
        #[cfg(all(system_kokoro, target_arch = "aarch64"))]
        EngineChoice::FluidKokoro { .. } => "fluid-kokoro",
        EngineChoice::GigaEdge { .. } => "gigaedge",
    }
}

/// FluidAudio Kokoro arm: SSML → segment walker; plain text → synthesize directly.
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
fn say_fluid_kokoro(
    kokoro: &super::fluid_kokoro::Kokoro,
    text: &str,
    voice_id: &str,
    speed: f32,
    format: OutputFormat,
    ssml: bool,
) -> Result<Vec<u8>, TtsError> {
    if ssml {
        return synth_segments_fluid_kokoro(kokoro, text, voice_id, speed, format);
    }
    let mut sample_rate = super::fluid_kokoro::SAMPLE_RATE;
    let mut synth = |t: &str| -> Result<Vec<f32>, TtsError> {
        let (samples, rate) = kokoro.synthesize(t, speed).map_err(|e| TtsError::Coded {
            // Preserve a precise code from the chain, e.g. ScriptUnsupported.
            code: crate::errors::code_of(&e),
            message: format!("fluid-kokoro: {e}"),
        })?;
        sample_rate = rate;
        Ok(samples)
    };
    let chunks = fluid_plain_chunks(voice_id, text, speed)?;
    let samples = if chunks.len() < 2 {
        // The whole text, so an empty or unpronounceable input keeps its own error.
        synth(text)?
    } else {
        let mut parts = Vec::with_capacity(chunks.len());
        for chunk in &chunks {
            parts.push(synth(chunk)?);
        }
        seam::join_chunks(parts, sample_rate)
    };
    encode_or_fail(&samples, sample_rate, format)
}

#[cfg(all(system_kokoro, target_arch = "aarch64"))]
fn fluid_script_gate(voice_id: &str, text: &str) -> Result<(), TtsError> {
    super::fluid_kokoro::ensure_script_supported(voice_id, text).map_err(|e| TtsError::Coded {
        code: crate::errors::code_of(&e),
        message: format!("fluid-kokoro: {e}"),
    })
}

/// Gate the whole utterance once, then chunk the text FluidAudio will receive: a minority script must not be refused for dominating one chunk, and verbalized amounts must count against the frame budget.
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
fn fluid_plain_chunks(voice_id: &str, text: &str, speed: f32) -> Result<Vec<String>, TtsError> {
    fluid_script_gate(voice_id, text)?;
    let prepared = super::fluid_kokoro::prepare_text(voice_id, text);
    Ok(seam::chunk_text(&prepared, seam::fluid_chunk_budget(speed)))
}

/// GigaEdge arm: the model's own text preparation reads numbers, abbreviations and Latin words.
#[allow(clippy::too_many_arguments)]
fn say_gigaedge(
    text: &str,
    voice_id: &str,
    model_dir: &Path,
    voice: gigaedge::Voice,
    speed: f32,
    format: OutputFormat,
    ssml: bool,
    expand_abbrev: bool,
) -> Result<Vec<u8>, TtsError> {
    if !expand_abbrev {
        warn_expand_abbrev_ignored("ru-giga-* voices");
    }
    let segments = if ssml {
        ssml::parse(text).map_err(|e| TtsError::Coded {
            code: crate::errors::code_of(&e),
            message: format!("ssml: {e:#}"),
        })?
    } else {
        vec![ssml::Segment::Text(text.to_string())]
    };
    if segments.is_empty() {
        return Err(TtsError::Coded {
            code: crate::errors::ErrorCode::TextEmpty,
            message: "SSML had no speakable content".into(),
        });
    }
    ensure_script_supported(voice_id, &speakable_text(&segments, IpaText::Spoken))?;
    let segments = ru::normalize_segments(segments);
    let engine =
        gigaedge::GigaEdge::open(model_dir).map_err(|e| TtsError::from_engine("gigaedge", e))?;
    let mut sink = GigaEdgeSink { engine, voice };
    synth_segments(&mut sink, &segments, speed, format)
}

/// Kokoro arm: SSML, English segment pipeline, and non-English G2P paths.
#[allow(clippy::too_many_arguments)]
fn say_kokoro(
    text: &str,
    voice_id: &str,
    lang: &str,
    model_path: &Path,
    voice_path: &Path,
    speed: f32,
    format: OutputFormat,
    ssml: bool,
    expand_abbrev: bool,
) -> Result<Vec<u8>, TtsError> {
    // Non-English Kokoro goes straight to CharsiuG2P, which never sees the
    // segment normalizer that would honor the flag.
    if !expand_abbrev && !en::is_en(lang) {
        warn_expand_abbrev_ignored("non-English Kokoro voices");
    }
    let segments = if ssml {
        let segments = ssml::parse(text).map_err(|e| TtsError::Coded {
            code: crate::errors::code_of(&e),
            message: format!("ssml: {e:#}"),
        })?;
        if segments.is_empty() {
            return Err(TtsError::Coded {
                code: crate::errors::ErrorCode::TextEmpty,
                message: "SSML had no speakable content".into(),
            });
        }
        ensure_script_supported(voice_id, &speakable_text(&segments, IpaText::Replaced))?;
        segments
    } else if en::is_en(lang) {
        ensure_script_supported(voice_id, text)?;
        // English: segment pipeline so IPA_LEXICON overrides bypass G2P;
        // letter-spell + STOP_LIST run inside en::normalize_segments (#244).
        vec![ssml::Segment::Text(text.to_string())]
    } else {
        ensure_script_supported(voice_id, text)?;
        let ipa = g2p::text_to_ipa_cached(&mut None, text, lang)
            .map_err(|e| TtsError::from_engine("g2p", e))?;
        if ipa.trim().is_empty() {
            return Err(TtsError::SynthesisFailed(
                "no phonemes produced for input (empty after G2P)".into(),
            ));
        }
        let sess = kokoro_session(model_path, voice_path)?;
        return say_with_kokoro(sess, &ipa, speed, format);
    };
    // en::normalize_segments maps Spell→Text, expands acronyms, strips Emphasis.
    // Mirror of say_gigaedge's ru::normalize_segments call (#244).
    let segments = if en::is_en(lang) {
        en::normalize_segments(segments, expand_abbrev)
    } else {
        segments
    };
    let mut sink = KokoroSink {
        sess: kokoro_session(model_path, voice_path)?,
        charsiu: None,
        lang,
    };
    synth_segments(&mut sink, &segments, speed, format)
}

fn kokoro_session(model_path: &Path, voice_path: &Path) -> Result<KokoroSession, TtsError> {
    KokoroSession::load(model_path, voice_path).map_err(|e| TtsError::from_engine("kokoro", e))
}

/// What an engine with no IPA input speaks: a `<phoneme>` degrades to the text
/// it wrapped, and a tag with no body has nothing left to say.
fn no_ipa_unit<'a>(seg: Speakable<'a>) -> Option<&'a str> {
    match seg {
        Speakable::Text(t) | Speakable::Spell(t) => Some(t),
        Speakable::Ipa { text, .. } => (!text.is_empty()).then_some(text),
    }
}

/// One speakable segment on its way to a sink.
enum Speakable<'a> {
    Text(&'a str),
    Spell(&'a str),
    /// The `<phoneme>` override and the text it wrapped, for sinks that take neither.
    Ipa {
        ph: &'a str,
        text: &'a str,
    },
}

/// Per-engine leaf synthesis for the shared SSML walker. `Break` silence,
/// `ProsodyRate` recursion, the `Emphasis` strip-and-warn fallback, and the
/// empty-output check live once in [`synth_segments`].
///
/// A sink splits its work in two so the walker can merge an adjacent run of
/// speakable segments into a single utterance (#825): [`SegmentSink::unit`]
/// turns one segment into the engine's native input string (IPA for ONNX
/// Kokoro, plain text for GigaEdge and FluidAudio), and [`SegmentSink::synth`]
/// turns a merged run of those into samples.
trait SegmentSink {
    fn sample_rate(&mut self) -> Result<u32, TtsError>;
    /// `None` drops the segment — a `<phoneme>` with no text to fall back on.
    fn unit(&mut self, seg: Speakable<'_>) -> Result<Option<String>, TtsError>;
    fn synth(&mut self, unit: &str, speed: f32) -> Result<Vec<f32>, TtsError>;
    fn emphasis_warning(&self) -> &'static str;
}

fn synth_segments(
    sink: &mut dyn SegmentSink,
    segments: &[ssml::Segment],
    speed: f32,
    format: OutputFormat,
) -> Result<Vec<u8>, TtsError> {
    let sample_rate = sink.sample_rate()?;
    let mut out = seam::SeamBuf::new(sample_rate);
    walk_segments(sink, segments, speed, sample_rate, &mut out)?;
    if !out.has_speech() && !speakable_text(segments, IpaText::Spoken).trim().is_empty() {
        return Err(TtsError::Coded {
            code: crate::errors::ErrorCode::ScriptUnsupported,
            message: "no pronounceable content in the text".into(),
        });
    }
    if out.is_empty() {
        return Err(TtsError::Coded {
            code: crate::errors::ErrorCode::TextEmpty,
            message: "no audio produced from SSML input".into(),
        });
    }
    encode_or_fail(&out.finish(), sample_rate, format)
}

/// Punctuation that binds to the word before it, so no separator is inserted
/// ahead of it — the lexicon leaves a token's trailing punct in the *next*
/// text segment, which would otherwise merge as `ˈiːpæm .`.
const CLINGING_PUNCTUATION: [char; 7] = [',', '.', ';', ':', '!', '?', '…'];

/// Append one speakable segment's engine-native form to the pending run,
/// separated by a single space unless either side already carries one.
fn push_unit(
    sink: &mut dyn SegmentSink,
    run: &mut String,
    seg: Speakable<'_>,
) -> Result<(), TtsError> {
    let Some(unit) = sink.unit(seg)? else {
        return Ok(());
    };
    if unit.is_empty() {
        return Ok(());
    }
    let clings = unit.starts_with(|c| CLINGING_PUNCTUATION.contains(&c));
    if !run.is_empty()
        && !clings
        && !run.ends_with(char::is_whitespace)
        && !unit.starts_with(char::is_whitespace)
    {
        run.push(' ');
    }
    run.push_str(&unit);
    Ok(())
}

/// Whitespace is collapsed so the engine sees the same input wherever the
/// segment boundaries happened to fall — a dropped unit between two spaced
/// segments would otherwise leave a double space behind (a `<phoneme>` with an
/// empty body drops), and on Kokoro each space is its own token.
fn flush_run(
    sink: &mut dyn SegmentSink,
    run: &mut String,
    speed: f32,
    out: &mut seam::SeamBuf,
) -> Result<(), TtsError> {
    let merged = run.split_whitespace().collect::<Vec<_>>().join(" ");
    run.clear();
    if merged.is_empty() {
        return Ok(());
    }
    out.push_synth(sink.synth(&merged, speed)?);
    Ok(())
}

/// Walk the segment list, synthesizing each maximal run of adjacent speakable
/// segments as one utterance. Only `Break` (deliberate silence) and
/// `ProsodyRate` (a different speed argument) end a run — every engine emits
/// per-utterance lead-in and tail padding, so a run split anywhere else would
/// stack that padding into a mid-sentence pause and restart the intonation
/// contour (#825).
///
/// The runs reach [`seam::SeamBuf`] rather than a raw sample buffer, so the two
/// paddings a `<break>` would otherwise stack around its silence are clipped
/// and the break lasts what the document asked for (T3-4).
fn walk_segments(
    sink: &mut dyn SegmentSink,
    segments: &[ssml::Segment],
    speed: f32,
    sample_rate: u32,
    out: &mut seam::SeamBuf,
) -> Result<(), TtsError> {
    let mut run = String::new();
    for seg in segments {
        match seg {
            ssml::Segment::Text(t) => push_unit(sink, &mut run, Speakable::Text(t))?,
            ssml::Segment::Spell(t) => push_unit(sink, &mut run, Speakable::Spell(t))?,
            ssml::Segment::Ipa { ph, text } => {
                push_unit(sink, &mut run, Speakable::Ipa { ph, text })?
            }
            ssml::Segment::Break(dur) => {
                flush_run(sink, &mut run, speed, out)?;
                out.push_silence(silence_len(*dur, sample_rate));
            }
            // Defensive fallback: the en/ru normalizers convert Emphasis
            // upstream; skip the warning when suppress=true — level="none"
            // explicitly opted out of stress markers (#238, #244).
            ssml::Segment::Emphasis { content, suppress } => {
                if !suppress {
                    crate::tts::warn::warn_once("emphasis-ignored", sink.emphasis_warning());
                }
                let stripped = super::strip_emphasis_markers(content.clone());
                push_unit(sink, &mut run, Speakable::Text(&stripped))?;
            }
            ssml::Segment::ProsodyRate { rate, content } => {
                flush_run(sink, &mut run, speed, out)?;
                let effective = compose_rate(speed, *rate);
                walk_segments(sink, content, effective, sample_rate, out)?;
            }
        }
    }
    flush_run(sink, &mut run, speed, out)
}

struct KokoroSink<'a> {
    sess: KokoroSession,
    charsiu: Option<Charsiu>,
    lang: &'a str,
}

impl SegmentSink for KokoroSink<'_> {
    fn sample_rate(&mut self) -> Result<u32, TtsError> {
        Ok(kokoro::SAMPLE_RATE)
    }
    // Spell is G2P-routed like Text (the en normalizer expands it upstream).
    fn unit(&mut self, seg: Speakable<'_>) -> Result<Option<String>, TtsError> {
        let ipa = match seg {
            Speakable::Ipa { ph, .. } => ph.to_string(),
            Speakable::Text(t) | Speakable::Spell(t) => {
                g2p::text_to_ipa_cached(&mut self.charsiu, t, self.lang)
                    .map_err(|e| TtsError::from_engine("g2p", e))?
            }
        };
        Ok(Some(ipa))
    }
    /// A merged run past Kokoro's active-token cap is split by `chunk_ipa`
    /// inside `infer_ipa`, so merging trades N utterance seams for at most
    /// one chunk seam per 510 phonemes (#715, #807).
    fn synth(&mut self, unit: &str, speed: f32) -> Result<Vec<f32>, TtsError> {
        self.sess
            .infer_ipa(unit, speed)
            .map_err(|e| TtsError::from_engine("infer", e))
    }
    fn emphasis_warning(&self) -> &'static str {
        "<emphasis> stress markers are honored only on ru-giga-* voices; \
         stripping `+` from content for this voice"
    }
}

/// SSML path for FluidAudio Kokoro (CoreML/ANE), behind `system_kokoro`.
///
/// FluidAudio performs its own internal G2P from raw text, so — unlike the ONNX
/// Kokoro path — we deliberately do NOT run `en::normalize_segments` (which
/// would emit `Segment::Ipa` chunks FluidAudio cannot accept). Instead we walk
/// the parsed segments feeding plain text per chunk, threading `<prosody rate>`
/// into the model-native `speed` and interleaving `<break>` silence. This
/// restores the prosody/break parity the pre-#479 ONNX path had on
/// darwin-arm64 (closes #481).
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
fn synth_segments_fluid_kokoro(
    kokoro: &super::fluid_kokoro::Kokoro,
    text: &str,
    voice_id: &str,
    speed: f32,
    format: OutputFormat,
) -> Result<Vec<u8>, TtsError> {
    let segments = ssml::parse(text).map_err(|e| TtsError::Coded {
        code: crate::errors::code_of(&e),
        message: format!("ssml: {e:#}"),
    })?;
    if segments.is_empty() {
        return Err(TtsError::Coded {
            code: crate::errors::ErrorCode::TextEmpty,
            message: "SSML had no speakable content".into(),
        });
    }
    fluid_script_gate(voice_id, &speakable_text(&segments, IpaText::Spoken))?;
    let synth = |t: &str, sp: f32| kokoro.synthesize_pcm(t, sp);
    let mut sink = FluidKokoroSink {
        synth: &synth,
        voice_id,
    };
    synth_segments(&mut sink, &segments, speed, format)
}

/// `synth(text, speed)` turns a text chunk into f32 samples (the real impl
/// calls `Kokoro::synthesize_pcm`; tests inject a deterministic fake).
/// FluidAudio does its own internal G2P, so `Spell` degrades to plain text and
/// `Ipa` to the text the tag wrapped (both warn-once) — it can't accept IPA.
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
struct FluidKokoroSink<'a> {
    synth: &'a dyn Fn(&str, f32) -> anyhow::Result<Vec<f32>>,
    voice_id: &'a str,
}

#[cfg(all(system_kokoro, target_arch = "aarch64"))]
impl FluidKokoroSink<'_> {
    /// A run past the frame cap is chunked like plain text and rejoined, so a
    /// slow `<prosody rate>` cannot fail the utterance (T4-1).
    fn synth(&self, text: &str, speed: f32) -> Result<Vec<f32>, TtsError> {
        let text = &*super::fluid_kokoro::prepare_text(self.voice_id, text);
        let chunks = seam::chunk_text(text, seam::fluid_chunk_budget(speed));
        if chunks.len() > 1 {
            let mut parts = Vec::with_capacity(chunks.len());
            for chunk in &chunks {
                parts.push(self.synth_one(chunk, speed)?);
            }
            return Ok(seam::join_chunks(parts, super::fluid_kokoro::SAMPLE_RATE));
        }
        self.synth_one(text, speed)
    }

    fn synth_one(&self, text: &str, speed: f32) -> Result<Vec<f32>, TtsError> {
        (self.synth)(text, speed).map_err(|e| TtsError::Coded {
            // Preserve a precise code from the engine chain (e.g.
            // ScriptUnsupported for native-script input); plain synthesis
            // failures carry no CodedError, so code_of falls back to Internal.
            code: crate::errors::code_of(&e),
            message: format!("fluid-kokoro: {e}"),
        })
    }
}

#[cfg(all(system_kokoro, target_arch = "aarch64"))]
impl SegmentSink for FluidKokoroSink<'_> {
    fn sample_rate(&mut self) -> Result<u32, TtsError> {
        Ok(super::fluid_kokoro::SAMPLE_RATE)
    }
    fn unit(&mut self, seg: Speakable<'_>) -> Result<Option<String>, TtsError> {
        Ok(match seg {
            Speakable::Text(t) => Some(t.to_string()),
            Speakable::Spell(t) => {
                crate::tts::warn::warn_once(
                    "spell-fluid-kokoro",
                    "SSML <say-as interpret-as=\"characters\"> letter-spelling is not honored on \
                     FluidAudio Kokoro; reading the content as plain text",
                );
                Some(t.to_string())
            }
            Speakable::Ipa { .. } => {
                crate::tts::warn::warn_once(
                    "ipa-fluid-kokoro",
                    "SSML <phoneme alphabet=\"ipa\"> is not supported on FluidAudio Kokoro \
                     (internal G2P only); reading the contained text instead",
                );
                no_ipa_unit(seg).map(str::to_string)
            }
        })
    }
    fn synth(&mut self, unit: &str, speed: f32) -> Result<Vec<f32>, TtsError> {
        FluidKokoroSink::synth(self, unit, speed)
    }
    fn emphasis_warning(&self) -> &'static str {
        "<emphasis> stress markers are honored only on ru-giga-* voices; \
         stripping `+` from content for FluidAudio Kokoro"
    }
}

/// Whether an engine speaks the text a `<phoneme>` wraps (no IPA input) or the phonemes it supplies.
#[derive(Clone, Copy)]
enum IpaText {
    Spoken,
    Replaced,
}

/// The words an SSML utterance will actually phonemize, so a script gate counts those rather than the Latin tag names wrapping them.
fn speakable_text(segments: &[ssml::Segment], ipa: IpaText) -> String {
    fn walk(segments: &[ssml::Segment], ipa: IpaText, out: &mut String) {
        for segment in segments {
            match segment {
                ssml::Segment::Text(t)
                | ssml::Segment::Spell(t)
                | ssml::Segment::Emphasis { content: t, .. } => {
                    out.push_str(t);
                    out.push(' ');
                }
                ssml::Segment::Ipa { text: t, .. } => {
                    if matches!(ipa, IpaText::Spoken) {
                        out.push_str(t);
                        out.push(' ');
                    }
                }
                ssml::Segment::ProsodyRate { content, .. } => walk(content, ipa, out),
                ssml::Segment::Break(_) => {}
            }
        }
    }
    let mut out = String::new();
    walk(segments, ipa, &mut out);
    out
}

fn ensure_script_supported(voice_id: &str, text: &str) -> Result<(), TtsError> {
    super::script::ensure_supported(voice_id, text).map_err(|e| TtsError::Coded {
        code: crate::errors::code_of(&e),
        message: format!("{e}"),
    })
}

fn say_with_kokoro(
    mut sess: KokoroSession,
    ipa: &str,
    speed: f32,
    format: OutputFormat,
) -> Result<Vec<u8>, TtsError> {
    // #275 D1: boundary trace so a "no recognizable phonemes in input"
    // bail carries inputs (IPA length + voice file) and outputs (sample
    // count + wall time) instead of pointing at nothing.
    let ipa_len = ipa.chars().count();
    crate::dtrace!(
        "kokoro::infer.start ipa_len={ipa_len} voice={}",
        sess.voice_path.display()
    );
    let t = Instant::now();
    let audio = sess
        .infer_ipa(ipa, speed)
        .map_err(|e| TtsError::from_engine("infer", e))?;
    crate::dtrace!(
        "kokoro::infer.end samples={} dt={}ms",
        audio.len(),
        t.elapsed().as_millis()
    );
    if audio.is_empty() {
        crate::dtrace!(
            "kokoro::infer.empty ipa_first_20={:?}",
            ipa.chars().take(20).collect::<String>()
        );
        return Err(TtsError::SynthesisFailed(
            "no recognizable phonemes in input".into(),
        ));
    }
    encode_or_fail(&audio, kokoro::SAMPLE_RATE, format)
}

struct GigaEdgeSink {
    engine: gigaedge::GigaEdge,
    voice: gigaedge::Voice,
}

impl SegmentSink for GigaEdgeSink {
    fn sample_rate(&mut self) -> Result<u32, TtsError> {
        Ok(gigaedge::SAMPLE_RATE as u32)
    }
    // ru::normalize_segments expands Spell upstream.
    fn unit(&mut self, seg: Speakable<'_>) -> Result<Option<String>, TtsError> {
        if matches!(seg, Speakable::Ipa { .. }) {
            crate::tts::warn::warn_once(
                "ipa-gigaedge",
                "SSML <phoneme alphabet=\"ipa\"> is not supported on ru-giga-* voices \
                 (internal G2P only); reading the contained text instead",
            );
        }
        Ok(no_ipa_unit(seg).map(str::to_string))
    }
    fn synth(&mut self, unit: &str, speed: f32) -> Result<Vec<f32>, TtsError> {
        self.engine
            .synthesize(unit, self.voice, speed)
            .map_err(|e| TtsError::from_engine("gigaedge", e))
    }
    fn emphasis_warning(&self) -> &'static str {
        "<emphasis> reached the GigaEdge synth without ru::normalize_segments \
         preprocessing; stripping `+` markers as a fallback"
    }
}

/// Common tail: PCM samples → chosen wire format. Centralised so every engine
/// path emits the same error shape when encoding fails (#223).
fn encode_or_fail(
    samples: &[f32],
    sample_rate: u32,
    format: OutputFormat,
) -> Result<Vec<u8>, TtsError> {
    encode::encode(samples, sample_rate, format).map_err(|e| TtsError::from_engine("encode", e))
}

#[cfg(test)]
mod tests {
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    mod fluid_chunk_gate {
        use crate::tts::say::fluid_plain_chunks;

        #[test]
        fn currency_expansion_is_chunked_on_the_text_fluidaudio_receives() {
            let budget = crate::tts::seam::fluid_chunk_budget(0.5);
            let text = "It cost $1,234,567.89, then $9,876,543.21, then $5,555,555.55 and finally $7,777,777.77 more.";
            assert!(
                text.chars().count() <= budget,
                "the raw text must fit one chunk for this test to mean anything"
            );
            let chunks = fluid_plain_chunks("am_michael", text, 0.5).expect("speaks");
            assert!(
                chunks.len() >= 2,
                "the verbalized amounts must split: {chunks:?}"
            );
            assert!(
                chunks.iter().all(|c| c.chars().count() <= budget),
                "{chunks:?}"
            );
        }

        #[test]
        fn a_prosody_run_is_chunked_on_the_verbalized_text() {
            use std::cell::RefCell;
            let log: RefCell<Vec<usize>> = RefCell::new(Vec::new());
            let synth = |t: &str, _sp: f32| -> anyhow::Result<Vec<f32>> {
                log.borrow_mut().push(t.chars().count());
                Ok(vec![0.0; 10])
            };
            let sink = crate::tts::say::FluidKokoroSink {
                synth: &synth,
                voice_id: "am_michael",
            };
            let text = "It cost $1,234,567.89, then $9,876,543.21, then $5,555,555.55 and finally $7,777,777.77 more.";
            sink.synth(text, 0.5).expect("speaks");
            let budget = crate::tts::seam::fluid_chunk_budget(0.5);
            let calls = log.borrow();
            assert!(
                calls.len() >= 2 && calls.iter().all(|n| *n <= budget),
                "{calls:?}"
            );
        }

        #[test]
        fn a_minority_script_that_dominates_one_chunk_is_not_refused() {
            let english = "The quick brown fox jumps over the lazy dog. ".repeat(6);
            let text = format!("{english}Привет мир, как дела сегодня утром.");
            let chunks = fluid_plain_chunks("am_michael", &text, 0.5)
                .expect("a minority run warns, never refuses");
            let last = chunks.last().expect("chunks");
            assert!(
                chunks.len() >= 2,
                "the text must split for this test to mean anything: {chunks:?}"
            );
            assert!(
                crate::tts::fluid_kokoro::ensure_script_supported("am_michael", last).is_err(),
                "the last chunk must be Cyrillic-dominant on its own: {last:?}"
            );
        }
    }

    use super::*;

    #[test]
    fn onnx_kokoro_does_not_gate_the_text_a_phoneme_override_replaces() {
        // The ONNX arm synthesizes the IPA, so the wrapped text's script is not what it phonemizes.
        let err = say_kokoro(
            r#"<speak><phoneme alphabet="ipa" ph="pɹʲɪvʲet mʲir">Привет мир</phoneme></speak>"#,
            "en-am_michael",
            "en",
            Path::new("/nonexistent/kokoro/model.onnx"),
            Path::new("/nonexistent/kokoro/voice.bin"),
            1.0,
            OutputFormat::Wav,
            true,
            true,
        )
        .expect_err("the model is missing, so it fails later");
        assert_ne!(
            err.code(),
            crate::errors::ErrorCode::ScriptUnsupported,
            "{err}"
        );
    }

    #[test]
    fn onnx_kokoro_refuses_an_unpronounceable_script_before_it_loads_a_model() {
        let err = say_kokoro(
            "Привет мир, как дела",
            "en-am_michael",
            "en",
            Path::new("/nonexistent/kokoro/model.onnx"),
            Path::new("/nonexistent/kokoro/voice.bin"),
            1.0,
            OutputFormat::Wav,
            false,
            true,
        )
        .expect_err("dominant Cyrillic on a Latin voice is refused");
        assert_eq!(
            err.code(),
            crate::errors::ErrorCode::ScriptUnsupported,
            "{err}"
        );
        assert!(format!("{err}").contains("en-am_michael"), "{err}");
    }

    /// Requires CHARSIU_ONNX; the coverage job stages byt5-tiny, so this is not skipped in CI.
    #[test]
    fn segments_share_one_g2p_session_and_read_fullwidth_letters_as_plain_ones() {
        let Some(dir) = std::env::var_os("CHARSIU_ONNX") else {
            assert!(
                std::env::var_os("KESHA_REQUIRE_G2P_TESTS").is_none(),
                "CHARSIU_ONNX unset while KESHA_REQUIRE_G2P_TESTS is set — this lane stages CharsiuG2P (#741)"
            );
            eprintln!("CHARSIU_ONNX not set; skipping");
            return;
        };
        let cache = tempfile::tempdir().expect("tempdir");
        let staged = cache.path().join("models/g2p/byt5-tiny");
        std::fs::create_dir_all(&staged).expect("create the g2p dir");
        for file in [
            "encoder_model.onnx",
            "decoder_model.onnx",
            "decoder_with_past_model.onnx",
        ] {
            std::fs::copy(Path::new(&dir).join(file), staged.join(file)).expect("stage the g2p");
        }
        let env = crate::util::test_env::lock();
        let _cache = crate::util::test_env::EnvGuard::set(
            &env,
            "KESHA_CACHE_DIR",
            cache.path().to_str().expect("UTF-8 tempdir"),
        );
        let mini =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/mini-models/kokoro");
        let mut sink = KokoroSink {
            sess: kokoro_session(&mini.join("model.onnx"), &mini.join("am_michael.bin"))
                .expect("mini loads"),
            charsiu: None,
            lang: "es",
        };

        let plain = sink.unit(Speakable::Text("hola")).expect("phonemes");
        assert_eq!(plain.as_deref(), Some("olao"));

        std::fs::remove_file(staged.join("encoder_model.onnx")).expect("unstage the encoder");
        let fullwidth = sink
            .unit(Speakable::Text("ｈｏｌａ"))
            .expect("the second segment must not load the g2p model again");
        assert_eq!(fullwidth.as_deref(), Some("olao"));
        let french = g2p::text_to_ipa_cached(&mut sink.charsiu, "bonjour", "fr");
        assert_eq!(french.expect("phonemes"), "bɔ̃ʒuʁ");
    }

    /// Tag names are Latin, which the voice reads, and would outvote the Han they wrap.
    #[test]
    fn gigaedge_refuses_an_unpronounceable_script_before_it_loads_a_model() {
        for (text, ssml) in [("你好世界", false), ("<speak>你好</speak>", true)] {
            let err = say(SayOptions {
                text,
                lang: "ru",
                engine: EngineChoice::GigaEdge {
                    voice_id: "ru-giga-m01",
                    model_dir: Path::new("/nonexistent/gigaedge-ru"),
                    voice: gigaedge::Voice::Male,
                    speed: 1.0,
                },
                ssml,
                format: OutputFormat::Wav,
                expand_abbrev: true,
            })
            .expect_err("dominant Han on a Russian voice is refused");
            assert_eq!(
                err.code(),
                crate::errors::ErrorCode::ScriptUnsupported,
                "{text}: {err}"
            );
        }
    }

    #[test]
    fn prosody_rate_multiplies_and_clamps() {
        let cases = [
            (1.0_f32, 1.0_f32, 1.0_f32), // identity
            (0.8, 0.75, 0.6),            // 0.8 × 0.75 = 0.6, within range
            (0.5, 0.5, 0.5),             // 0.25 → clamped up to 0.5
            (2.0, 2.0, 2.0),             // 4.0 → clamped down to 2.0
            (1.0, 0.5, 0.5),             // identity × x-slow
            (1.0, 1.5, 1.5),             // identity × x-fast
        ];
        for (cli, ssml, expected) in cases {
            let effective = super::compose_rate(cli, ssml);
            assert!(
                (effective - expected).abs() < 1e-6,
                "cli={cli}, ssml={ssml}: got {effective}, expected {expected}"
            );
        }
    }

    #[test]
    fn compose_rate_warns_once_on_clamp() {
        // F9: clamping must surface a stderr warn so a user passing
        // SSML rate="300%" learns it was capped. Subsequent clamps reuse
        // the same key — process-wide warn_once dedupes.
        let _ = super::compose_rate(2.0, 2.0); // 4.0 → 2.0 (clamp high)
        assert!(
            crate::tts::warn::was_warned("compose-rate-clamped"),
            "compose_rate must record the warn key when clamping"
        );
        // Idempotent: a second clamp doesn't change set membership.
        let _ = super::compose_rate(0.1, 0.1); // 0.01 → 0.5 (clamp low)
        assert!(crate::tts::warn::was_warned("compose-rate-clamped"));
    }

    /// #842: `--no-expand-abbrev` reaches the engine on every voice, but only
    /// the English Kokoro path can act on it. Ignoring it in silence
    /// is what made `--help` unfalsifiable, so the ignored case must warn.
    #[test]
    fn no_expand_abbrev_warns_when_kokoro_cannot_honor_it() {
        let _ = say_kokoro(
            "hola",
            "es-em_alex",
            "es",
            Path::new("/nonexistent/kokoro/model.onnx"),
            Path::new("/nonexistent/kokoro/voice.bin"),
            1.0,
            OutputFormat::Wav,
            false,
            false,
        );
        assert!(
            crate::tts::warn::was_warned(WARN_EXPAND_ABBREV_IGNORED),
            "a non-English Kokoro voice cannot suppress expansion and must say so"
        );
    }

    #[test]
    fn no_expand_abbrev_stays_quiet_on_the_english_kokoro_path() {
        let _ = say_kokoro(
            "FBI",
            "en-am_michael",
            "en",
            Path::new("/nonexistent/kokoro/model.onnx"),
            Path::new("/nonexistent/kokoro/voice.bin"),
            1.0,
            OutputFormat::Wav,
            false,
            false,
        );
        assert!(
            !crate::tts::warn::was_warned(WARN_EXPAND_ABBREV_IGNORED),
            "English on Kokoro honors the flag; warning there would be the opposite lie"
        );
    }

    #[test]
    fn an_engine_without_ipa_speaks_the_text_the_phoneme_wrapped() {
        assert_eq!(
            no_ipa_unit(Speakable::Ipa {
                ph: "ˈkeʃa",
                text: "Kesha"
            }),
            Some("Kesha"),
            "the IPA would be read out letter by letter by a G2P that cannot take it"
        );
        assert_eq!(
            no_ipa_unit(Speakable::Ipa {
                ph: "ˈkeʃa",
                text: ""
            }),
            None
        );
        assert_eq!(no_ipa_unit(Speakable::Text("hello")), Some("hello"));
        assert_eq!(no_ipa_unit(Speakable::Spell("ВОЗ")), Some("ВОЗ"));
    }

    fn walked(
        sink: &mut dyn SegmentSink,
        segments: &[ssml::Segment],
        speed: f32,
        sample_rate: u32,
    ) -> Vec<f32> {
        let mut out = seam::SeamBuf::new(sample_rate);
        walk_segments(sink, segments, speed, sample_rate, &mut out).unwrap();
        out.finish()
    }

    /// Records every synthesized utterance and returns one sentinel sample
    /// per char. Each variant tags its content so a mis-routed segment is
    /// visible in the merged run.
    struct RecordingSink {
        calls: Vec<(String, f32)>,
        fail_on_text: bool,
        fail_on_synth: bool,
    }

    impl RecordingSink {
        fn new() -> Self {
            Self {
                calls: Vec::new(),
                fail_on_text: false,
                fail_on_synth: false,
            }
        }
    }

    impl SegmentSink for RecordingSink {
        fn sample_rate(&mut self) -> Result<u32, TtsError> {
            // Deliberately not 1 kHz: durations in ms must NOT equal sample
            // counts, or a walker that ignores the rate would pass.
            Ok(8_000)
        }
        fn unit(&mut self, seg: Speakable<'_>) -> Result<Option<String>, TtsError> {
            Ok(Some(match seg {
                Speakable::Text(t) => {
                    if self.fail_on_text {
                        return Err(TtsError::SynthesisFailed("boom".into()));
                    }
                    t.to_string()
                }
                Speakable::Spell(t) => format!("spell:{t}"),
                Speakable::Ipa { ph, .. } => format!("ipa:{ph}"),
            }))
        }
        fn synth(&mut self, unit: &str, speed: f32) -> Result<Vec<f32>, TtsError> {
            if self.fail_on_synth {
                return Err(TtsError::SynthesisFailed("kaboom".into()));
            }
            self.calls.push((unit.to_string(), speed));
            Ok(vec![0.5_f32; unit.chars().count()])
        }
        fn emphasis_warning(&self) -> &'static str {
            "recording-sink emphasis fallback"
        }
    }

    #[test]
    fn walker_routes_each_variant_to_its_leaf_and_sizes_breaks() {
        use std::time::Duration;
        let mut sink = RecordingSink::new();
        let segs = [
            ssml::Segment::Text("ab".into()),
            ssml::Segment::Break(Duration::from_millis(250)), // 8 kHz → 2000 samples
            ssml::Segment::Spell("cde".into()),
            ssml::Segment::Ipa {
                ph: "fg".into(),
                text: "eff gee".into(),
            },
        ];
        let out = walked(&mut sink, &segs, 1.0, 8_000);
        assert_eq!(
            sink.calls,
            vec![
                ("ab".to_string(), 1.0),
                ("spell:cde ipa:fg".to_string(), 1.0),
            ]
        );
        assert_eq!(out.len(), 2 + 2_000 + "spell:cde ipa:fg".len());
    }

    #[test]
    fn walker_composes_nested_prosody_rates_with_clamp() {
        // In-range factors whose product differs from either factor alone:
        // only true multiplicative composition yields 0.8 × 0.9 = 0.72.
        let seg = ssml::Segment::ProsodyRate {
            rate: 0.8,
            content: vec![
                ssml::Segment::Text("outer".into()),
                ssml::Segment::ProsodyRate {
                    rate: 0.9,
                    content: vec![ssml::Segment::Text("inner".into())],
                },
            ],
        };
        let mut sink = RecordingSink::new();
        walked(&mut sink, std::slice::from_ref(&seg), 1.0, 8_000);
        // Two utterances, not one: <prosody rate> ends a merged run because
        // its content needs a different speed argument.
        assert_eq!(sink.calls.len(), 2, "{:?}", sink.calls);
        assert!((sink.calls[0].1 - 0.8).abs() < 1e-6, "{:?}", sink.calls);
        assert!((sink.calls[1].1 - 0.72).abs() < 1e-6, "{:?}", sink.calls);

        // And the ceiling: 1.5 × 2.0 = 3.0 clamps to the engine-safe 2.0.
        let clamped = ssml::Segment::ProsodyRate {
            rate: 1.5,
            content: vec![ssml::Segment::ProsodyRate {
                rate: 2.0,
                content: vec![ssml::Segment::Text("x".into())],
            }],
        };
        let mut sink = RecordingSink::new();
        walked(&mut sink, std::slice::from_ref(&clamped), 1.0, 8_000);
        assert!((sink.calls[0].1 - 2.0).abs() < 1e-6, "{:?}", sink.calls);
    }

    #[test]
    fn synth_segments_sizes_breaks_from_the_sink_rate() {
        use std::time::Duration;
        // Break-only SSML: the walker gets its sample rate from
        // sink.sample_rate() (8 kHz) — 250 ms must yield 2000 f32 samples in
        // the encoded WAV, not a millisecond-scaled or constant-rate count.
        let mut sink = RecordingSink::new();
        let bytes = synth_segments(
            &mut sink,
            &[ssml::Segment::Break(Duration::from_millis(250))],
            1.0,
            OutputFormat::Wav,
        )
        .unwrap();
        let pcm_bytes = 2_000 * 4;
        assert!(
            bytes.len() > pcm_bytes && bytes.len() <= pcm_bytes + 128,
            "expected ~{pcm_bytes} PCM bytes plus a small header, got {}",
            bytes.len()
        );
    }

    #[test]
    fn trailing_punctuation_joins_without_a_separator() {
        // The lexicon leaves a token's trailing punct in the following text
        // segment, so `<say-as>` / `<phoneme>` before a period must not merge
        // as "… ." — raw-text engines would read the gap as a pause.
        let mut sink = RecordingSink::new();
        let segs = [
            ssml::Segment::Ipa {
                ph: "ˈiːpæm".into(),
                text: "EPAM".into(),
            },
            ssml::Segment::Text(", and more.".into()),
        ];
        walked(&mut sink, &segs, 1.0, 8_000);
        assert_eq!(sink.calls, vec![("ipa:ˈiːpæm, and more.".to_string(), 1.0)]);
    }

    #[test]
    fn a_dropped_unit_between_spaced_segments_leaves_no_double_space() {
        // A dropped unit mid-run would otherwise splice into "before  after".
        struct DropIpaSink(Vec<String>);
        impl SegmentSink for DropIpaSink {
            fn sample_rate(&mut self) -> Result<u32, TtsError> {
                Ok(8_000)
            }
            fn unit(&mut self, seg: Speakable<'_>) -> Result<Option<String>, TtsError> {
                Ok(match seg {
                    Speakable::Ipa { .. } => None,
                    Speakable::Text(t) | Speakable::Spell(t) => Some(t.to_string()),
                })
            }
            fn synth(&mut self, unit: &str, _speed: f32) -> Result<Vec<f32>, TtsError> {
                self.0.push(unit.to_string());
                Ok(vec![0.5_f32; unit.chars().count()])
            }
            fn emphasis_warning(&self) -> &'static str {
                "drop-ipa-sink emphasis fallback"
            }
        }

        let mut sink = DropIpaSink(Vec::new());
        let segs = [
            ssml::Segment::Text("before ".into()),
            ssml::Segment::Ipa {
                ph: "hˈaɪ".into(),
                text: String::new(),
            },
            ssml::Segment::Text(" after".into()),
        ];
        walked(&mut sink, &segs, 1.0, 8_000);
        assert_eq!(sink.0, vec!["before after".to_string()]);
    }

    /// Every inference emits its own lead-in and tail padding (#825). One
    /// call → `[silence, tone, silence]`; the walker must not stack those
    /// paddings mid-utterance.
    struct PaddedSink {
        pad: usize,
        tone: usize,
    }

    impl PaddedSink {
        fn new() -> Self {
            // 8 kHz: 300 ms of padding either side of 200 ms of tone.
            Self {
                pad: 2_400,
                tone: 1_600,
            }
        }
        fn utterance(&self) -> Vec<f32> {
            let mut v = vec![0.0_f32; self.pad];
            v.extend(std::iter::repeat_n(0.5_f32, self.tone));
            v.extend(std::iter::repeat_n(0.0_f32, self.pad));
            v
        }
    }

    impl SegmentSink for PaddedSink {
        fn sample_rate(&mut self) -> Result<u32, TtsError> {
            Ok(8_000)
        }
        fn unit(&mut self, seg: Speakable<'_>) -> Result<Option<String>, TtsError> {
            let unit = match seg {
                Speakable::Text(t) | Speakable::Spell(t) => t,
                Speakable::Ipa { text, .. } => text,
            };
            Ok(Some(unit.to_string()))
        }
        fn synth(&mut self, _unit: &str, _speed: f32) -> Result<Vec<f32>, TtsError> {
            Ok(self.utterance())
        }
        fn emphasis_warning(&self) -> &'static str {
            "padded-sink emphasis fallback"
        }
    }

    /// Longest run of near-silence that is neither the leading nor the
    /// trailing one, in samples.
    fn longest_interior_silence(samples: &[f32]) -> usize {
        let loud = |s: &f32| s.abs() >= 1e-3;
        let Some(first) = samples.iter().position(loud) else {
            return 0;
        };
        let last = samples.iter().rposition(loud).unwrap();
        let mut longest = 0;
        let mut run = 0;
        for s in &samples[first..=last] {
            if loud(s) {
                run = 0;
            } else {
                run += 1;
                longest = longest.max(run);
            }
        }
        longest
    }

    #[test]
    fn adjacent_speech_segments_leave_no_interior_dead_air() {
        // "The JSON file is ready." — Text / Ipa / Text after the lexicon
        // rewrite. The user asked for no pause, so there must be none.
        let segs = [
            ssml::Segment::Text("The ".into()),
            ssml::Segment::Ipa {
                ph: "ˈdʒeɪsən".into(),
                text: "JSON".into(),
            },
            ssml::Segment::Text(" file is ready.".into()),
        ];
        let mut sink = PaddedSink::new();
        let out = walked(&mut sink, &segs, 1.0, 8_000);
        let dead = longest_interior_silence(&out);
        assert!(
            dead <= 800,
            "interior dead air of {} ms where none was requested",
            dead / 8
        );
    }

    #[test]
    fn a_break_past_the_cap_is_capped_with_a_warning() {
        use std::time::Duration;
        assert_eq!(silence_len(Duration::from_secs(30), 1_000), 30_000);
        assert!(!crate::tts::warn::was_warned(WARN_BREAK_CAPPED));
        assert_eq!(silence_len(Duration::from_secs(999), 1_000), 30_000);
        assert!(crate::tts::warn::was_warned(WARN_BREAK_CAPPED));
    }

    #[test]
    fn a_break_adds_only_the_silence_it_asked_for() {
        use std::time::Duration;
        // 500 ms at 8 kHz is 4000 samples; the stacked paddings around it were the ~800 ms of T3-4.
        let segs = [
            ssml::Segment::Text("before".into()),
            ssml::Segment::Break(Duration::from_millis(500)),
            ssml::Segment::Text("after".into()),
        ];
        let mut sink = PaddedSink::new();
        let out = walked(&mut sink, &segs, 1.0, 8_000);
        let dead = longest_interior_silence(&out);
        assert!(
            (4_000..=5_200).contains(&dead),
            "a 500 ms <break> produced {} ms of silence",
            dead / 8
        );
    }

    #[test]
    fn explicit_break_still_produces_its_silence() {
        use std::time::Duration;
        let segs = [
            ssml::Segment::Text("before".into()),
            ssml::Segment::Break(Duration::from_millis(500)),
            ssml::Segment::Text("after".into()),
        ];
        let mut sink = PaddedSink::new();
        let out = walked(&mut sink, &segs, 1.0, 8_000);
        assert!(
            longest_interior_silence(&out) >= 4_000,
            "the 500 ms <break> was swallowed"
        );
    }

    #[test]
    fn walker_strips_emphasis_markers_and_routes_to_text() {
        let seg = ssml::Segment::Emphasis {
            content: "д+ома".into(),
            suppress: true,
        };
        let mut sink = RecordingSink::new();
        walked(&mut sink, std::slice::from_ref(&seg), 1.0, 1_000);
        assert_eq!(sink.calls, vec![("дома".to_string(), 1.0)]);
    }

    #[test]
    fn synth_segments_rejects_empty_output_and_propagates_leaf_errors() {
        let mut sink = RecordingSink::new();
        let err = synth_segments(&mut sink, &[], 1.0, OutputFormat::Wav).unwrap_err();
        assert_eq!(err.code(), crate::errors::ErrorCode::TextEmpty, "{err}");

        for (fail_g2p, expected) in [(true, "boom"), (false, "kaboom")] {
            let mut failing = RecordingSink::new();
            failing.fail_on_text = fail_g2p;
            failing.fail_on_synth = !fail_g2p;
            let err = synth_segments(
                &mut failing,
                &[ssml::Segment::Text("x".into())],
                1.0,
                OutputFormat::Wav,
            )
            .unwrap_err();
            assert!(err.to_string().contains(expected), "{err}");
        }
    }

    #[test]
    fn compose_rate_in_range_does_not_warn() {
        // The `0.5..=2.0` range is honored exactly — values just inside
        // the bounds must NOT trigger the clamp warning. (Outside-the-
        // bound coverage is exercised by `compose_rate_warns_once_on_clamp`
        // above; we can't assert "warn key absent" portably because the
        // warn set persists across tests in this `cargo test --lib` proc.)
        assert!((super::compose_rate(0.5, 1.0) - 0.5).abs() < 1e-6);
        assert!((super::compose_rate(2.0, 1.0) - 2.0).abs() < 1e-6);
        assert!((super::compose_rate(1.0, 1.0) - 1.0).abs() < 1e-6);
    }
}

/// Walker tests for the FluidAudio Kokoro SSML path (#481). A fake `synth`
/// callback records `(text, speed)` and returns one sentinel sample per
/// character, so the whole table runs without the FluidAudio model. Gated on
/// the same triple as the walker; runs locally on darwin-arm64 and is
/// compile-checked by CI's macos `system_kokoro` clippy step.
#[cfg(all(test, system_kokoro, target_arch = "aarch64"))]
mod fluid_kokoro_ssml_tests {
    use super::*;
    use crate::tts::ssml::Segment;
    use std::cell::RefCell;
    use std::time::Duration;

    /// Build a fake synth recording every call into `log`; returns
    /// `text.chars().count()` sentinel samples so the caller can assert which
    /// chunks were synthesized and in what order.
    fn recording_synth(
        log: &RefCell<Vec<(String, f32)>>,
    ) -> impl Fn(&str, f32) -> anyhow::Result<Vec<f32>> + '_ {
        move |t: &str, sp: f32| {
            log.borrow_mut().push((t.to_string(), sp));
            Ok(vec![0.5_f32; t.chars().count()])
        }
    }

    fn walk(
        synth: &dyn Fn(&str, f32) -> anyhow::Result<Vec<f32>>,
        segs: &[Segment],
        speed: f32,
    ) -> Vec<f32> {
        let mut sink = FluidKokoroSink {
            synth,
            voice_id: "am_michael",
        };
        let mut out = seam::SeamBuf::new(24_000);
        walk_segments(&mut sink, segs, speed, 24_000, &mut out).unwrap();
        out.finish()
    }

    #[test]
    fn text_and_break_concatenate_with_silence() {
        let log = RefCell::new(Vec::new());
        let synth = recording_synth(&log);
        // 24 kHz × 0.25 s = 6000 samples of silence between two text chunks.
        let segs = [
            Segment::Text("abc".into()),
            Segment::Break(Duration::from_millis(250)),
            Segment::Text("de".into()),
        ];
        let out = walk(&synth, &segs, 1.0);
        assert_eq!(out.len(), 3 + 6000 + 2);
        let calls = log.borrow();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].0, "abc");
        assert_eq!(calls[1].0, "de");
    }

    #[test]
    fn an_utterance_of_three_chunks_opens_one_bridge() {
        use crate::tts::fluid_kokoro::{Bridge, Kokoro};
        use std::{cell::Cell, rc::Rc};
        let plain = "The quick brown fox jumps over the lazy dog. ".repeat(30);
        let ssml = r#"<speak>One<break time="10ms"/>two<break time="10ms"/>three</speak>"#;
        for (text, is_ssml) in [(plain.as_str(), false), (ssml, true)] {
            let (opened, spoken) = (Cell::new(0), Rc::new(Cell::new(0)));
            let open = || -> anyhow::Result<Bridge> {
                opened.set(opened.get() + 1);
                let spoken = Rc::clone(&spoken);
                Ok(Box::new(move |_, _| {
                    spoken.set(spoken.get() + 1);
                    Ok((vec![0.5; 240], 24_000))
                }))
            };
            let kokoro = Kokoro::new("am_michael", &open);
            say_fluid_kokoro(&kokoro, text, "am_michael", 1.0, OutputFormat::Wav, is_ssml).unwrap();
            assert_eq!((spoken.get(), opened.get()), (3, 1), "ssml: {is_ssml}");
        }
    }

    #[test]
    fn prosody_rate_threads_composed_speed_to_inner_text() {
        let log = RefCell::new(Vec::new());
        let synth = recording_synth(&log);
        // x-fast (1.5) wrapping the whole utterance, CLI rate 1.0 → effective 1.5.
        let seg = Segment::ProsodyRate {
            rate: 1.5,
            content: vec![Segment::Text("hi".into())],
        };
        walk(&synth, std::slice::from_ref(&seg), 1.0);
        let calls = log.borrow();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, "hi");
        assert!(
            (calls[0].1 - 1.5).abs() < 1e-6,
            "expected composed speed 1.5, got {}",
            calls[0].1
        );
    }

    #[test]
    fn emphasis_strips_plus_markers_before_synth() {
        let log = RefCell::new(Vec::new());
        let synth = recording_synth(&log);
        let seg = Segment::Emphasis {
            content: "д+ома".into(),
            suppress: false,
        };
        walk(&synth, std::slice::from_ref(&seg), 1.0);
        let calls = log.borrow();
        assert_eq!(calls[0].0, "дома", "`+` stress markers must be stripped");
    }

    #[test]
    fn spell_segment_reads_as_plain_text() {
        // FluidAudio can't letter-spell, so `<say-as interpret-as="characters">`
        // degrades to synthesizing the raw content (warn-once on the side).
        let log = RefCell::new(Vec::new());
        let synth = recording_synth(&log);
        let seg = Segment::Spell("ВОЗ".into());
        let out = walk(&synth, std::slice::from_ref(&seg), 1.0);
        let calls = log.borrow();
        assert_eq!(calls.len(), 1, "Spell must synthesize its content as text");
        assert_eq!(calls[0].0, "ВОЗ");
        assert_eq!(out.len(), 3, "expected one sentinel sample per character");
    }

    #[test]
    fn dropped_ipa_mid_run_splices_the_surrounding_text_into_one_call() {
        let log = RefCell::new(Vec::new());
        let synth = recording_synth(&log);
        let segs = [
            Segment::Text("before ".into()),
            Segment::Ipa {
                ph: "həˈloʊ".into(),
                text: String::new(),
            },
            Segment::Text(" after".into()),
        ];
        walk(&synth, &segs, 1.0);
        let calls = log.borrow();
        assert_eq!(calls.len(), 1, "the dropped Ipa must not split the run");
        assert_eq!(calls[0].0, "before after");
    }

    #[test]
    fn a_phoneme_speaks_the_text_it_wrapped() {
        let log = RefCell::new(Vec::new());
        let synth = recording_synth(&log);
        let segs = [
            Segment::Text("Hello".into()),
            Segment::Ipa {
                ph: "ˈkeʃa".into(),
                text: "Kesha".into(),
            },
            Segment::Text("world".into()),
        ];
        walk(&synth, &segs, 1.0);
        let calls = log.borrow();
        assert_eq!(
            calls[0].0, "Hello Kesha world",
            "the wrapped word must reach the engine, not the IPA and not nothing"
        );
    }

    #[test]
    fn a_phoneme_alone_in_the_document_still_produces_audio() {
        let log = RefCell::new(Vec::new());
        let synth = recording_synth(&log);
        let seg = Segment::Ipa {
            ph: "ˈkeʃa".into(),
            text: "Kesha".into(),
        };
        let out = walk(&synth, std::slice::from_ref(&seg), 1.0);
        assert_eq!(
            out.len(),
            "Kesha".chars().count(),
            "expected audio for the wrapped text"
        );
    }

    #[test]
    fn a_phoneme_with_no_text_is_dropped_without_calling_synth() {
        let log = RefCell::new(Vec::new());
        let synth = recording_synth(&log);
        let seg = Segment::Ipa {
            ph: "həˈloʊ".into(),
            text: String::new(),
        };
        let out = walk(&synth, std::slice::from_ref(&seg), 1.0);
        assert!(
            out.is_empty(),
            "an empty <phoneme> body must produce no audio"
        );
        assert!(
            log.borrow().is_empty(),
            "synth must not be called for bare IPA"
        );
    }
}
