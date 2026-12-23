use anyhow::Result;
use std::path::PathBuf;

use unicode_normalization::UnicodeNormalization;

use crate::protocol::events;
use crate::{models, say_loop, tts};

#[derive(clap::Args)]
pub struct SayArgs {
    /// Text to synthesize (omit to read from stdin)
    pub text: Option<String>,
    /// Voice id, e.g. `en-am_michael`, or `auto` to route by language
    #[arg(long)]
    pub voice: Option<String>,
    /// Override the voice's default BCP 47 language code, e.g. `en-gb`
    #[arg(long)]
    pub lang: Option<String>,
    /// Output file (default: stdout)
    #[arg(long)]
    pub out: Option<PathBuf>,
    /// Speaking rate (0.5–2.0)
    #[arg(long, default_value_t = 1.0)]
    pub rate: f32,
    /// List installed voices and exit
    #[arg(long)]
    pub list_voices: bool,
    /// Parse the input as SSML (supports <speak>, <break>; strips unknown tags).
    /// See issue #122 for the v1 tag matrix.
    #[arg(long)]
    pub ssml: bool,
    /// Output audio format. Defaults to `wav` (or inferred from `--out`
    /// extension when omitted). Supported: `wav`, `ogg-opus`. See #223.
    #[arg(long, value_name = "FORMAT")]
    pub format: Option<String>,
    /// Opus bitrate in bits/second (e.g. 16000, 32000, 64000). Only valid
    /// with `--format ogg-opus`. Default 32000 (Telegram-grade).
    #[arg(long, value_name = "BPS")]
    pub bitrate: Option<i32>,
    /// Encoder sample rate. Only valid with `--format ogg-opus`. Must be
    /// one of 8000/12000/16000/24000/48000. Default 24000.
    #[arg(long = "sample-rate", value_name = "HZ")]
    pub sample_rate: Option<u32>,
    /// Explicit model path (testing override)
    #[arg(long, hide = true)]
    pub model: Option<PathBuf>,
    /// Explicit voice embedding file (testing override)
    #[arg(long = "voice-file", hide = true)]
    pub voice_file: Option<PathBuf>,
    /// Long-lived loop: read newline-delimited JSON requests on stdin,
    /// reuse loaded engines across calls, write framed binary responses
    /// on stdout. Protocol: `rust/src/say_loop.rs`. Issue #213.
    #[arg(long = "stdin-loop", hide = true)]
    pub stdin_loop: bool,
    /// Disable acronym auto-expansion for English on ONNX Kokoro builds
    /// (FBI → "ef bee eye"). No effect on FluidAudio Kokoro or
    /// non-English voices, which spell initialisms on their own; those paths
    /// warn on stderr instead (#842).
    /// `<say-as interpret-as="characters">` in SSML remains honored.
    #[arg(long = "no-expand-abbrev", default_value_t = false)]
    pub no_expand_abbrev: bool,
}

/// Resolve `--format` / `--bitrate` / `--sample-rate` / `--out` into a
/// [`tts::OutputFormat`]. Priority: explicit flag > `--out` extension > Wav
/// default (preserves historical stdout-RIFF behaviour). See #223.
pub(crate) fn resolve_output_format(
    format: Option<&str>,
    bitrate: Option<i32>,
    sample_rate: Option<u32>,
    out: Option<&std::path::Path>,
) -> Result<tts::OutputFormat, String> {
    use std::str::FromStr;

    // #275 D10: source label fed to the dtrace probe at the bottom.
    let (mut chosen, source): (tts::OutputFormat, &'static str) = match (format, out) {
        (Some(f), _) => (tts::OutputFormat::from_str(f)?, "--format"),
        (None, Some(p)) => {
            let ext_fmt = p
                .extension()
                .and_then(|e| e.to_str())
                .and_then(tts::encode::format_from_extension);
            match ext_fmt {
                Some(fmt) => (fmt, "out-ext"),
                None => (tts::OutputFormat::default(), "default"),
            }
        }
        (None, None) => (tts::OutputFormat::default(), "default"),
    };

    if let tts::OutputFormat::OggOpus {
        bitrate: ref mut br,
        sample_rate: ref mut sr,
    } = chosen
    {
        if let Some(b) = bitrate {
            *br = b;
        }
        if let Some(r) = sample_rate {
            *sr = r;
        }
        // The encoder keeps its own check, but reaching it costs a full synthesis first (T1-5).
        if !tts::encode::OPUS_BITRATE_RANGE.contains(br) {
            return Err(format!("--bitrate must be 6000..=510000 bps, got {br}"));
        }
    } else if bitrate.is_some() || sample_rate.is_some() {
        return Err("--bitrate / --sample-rate only apply to --format ogg-opus".to_string());
    }

    crate::dtrace!("format::resolved chosen={chosen:?} source={source}");
    Ok(chosen)
}

fn list_kokoro_voices(_cache: &std::path::Path) -> Vec<String> {
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    {
        return tts::fluid_kokoro::installed_voice_ids();
    }
    #[allow(unreachable_code)]
    {
        let kokoro = crate::models::join_rel(_cache, "models/kokoro-82m");
        if !kokoro.join("model.onnx").exists() {
            return Vec::new();
        }
        let charsiu = crate::models::join_rel(_cache, "models/g2p/byt5-tiny");
        let romance_g2p = tts::g2p::check_charsiu_files(&charsiu).is_ok();
        std::fs::read_dir(kokoro.join("voices"))
            .into_iter()
            .flatten()
            .filter_map(|e| e.ok())
            .filter_map(|e| {
                let p = e.path();
                if p.extension().and_then(|s| s.to_str()) != Some("bin") {
                    return None;
                }
                let stem = p.file_stem()?.to_string_lossy().into_owned();
                // Only prefixes the non-ANE resolve_voice arm accepts may be listed; an id the resolver rejects is #1168 again.
                let lang = match stem.chars().next()? {
                    'a' | 'b' => "en",
                    'e' => "es",
                    'f' => "fr",
                    'i' => "it",
                    'p' => "pt",
                    _ => return None,
                };
                (lang == "en" || romance_g2p).then(|| format!("{lang}-{stem}"))
            })
            .collect()
    }
}

fn list_gigaedge_voices(cache: &std::path::Path) -> Vec<String> {
    let dir = models::model_dir_at(models::ModelKind::GigaEdgeRu, cache);
    if !models::is_cached_in(models::ModelKind::GigaEdgeRu, &dir) {
        return Vec::new();
    }
    vec!["ru-giga-f01".into(), "ru-giga-m01".into()]
}

/// Map a TTS error to the documented exit code for `kesha say`: 1 = operational,
/// 2 = bad input, 4 = uncoded or unservable, 5 = text too long.
/// Keyed on the code, so the same code cannot exit differently per engine (T2-5).
fn exit_code_for_tts_err(e: &tts::TtsError) -> i32 {
    use crate::errors::ErrorCode as C;
    match e.code() {
        C::ModelMissing | C::ModelDownload | C::CacheCorrupt | C::ModelLoad | C::VoiceUnknown => 1,
        C::InvalidArg | C::SsmlInvalid | C::TextEmpty => 2,
        C::TextTooLong => 5,
        _ => 4,
    }
}

/// Read text from stdin, trimming surrounding whitespace.
fn read_stdin() -> Result<String, i32> {
    use std::io::Read;
    // Four bytes per allowed character: a pipe that streams past it is refused without waiting for EOF.
    const MAX_STDIN_BYTES: u64 = tts::MAX_TEXT_CHARS as u64 * 4 + 4;
    let mut bytes = Vec::new();
    if let Err(e) = std::io::stdin()
        .lock()
        .take(MAX_STDIN_BYTES + 1)
        .read_to_end(&mut bytes)
    {
        events::error(
            crate::errors::ErrorCode::Internal,
            format!("failed to read stdin: {e}"),
            crate::errors::hint_for(crate::errors::ErrorCode::Internal),
        );
        return Err(4);
    }
    if bytes.len() as u64 > MAX_STDIN_BYTES {
        let err = tts::TtsError::TextTooLong {
            max: tts::MAX_TEXT_CHARS,
            actual: String::from_utf8_lossy(&bytes).chars().count(),
        };
        events::error(err.code(), format!("{err}"), None);
        return Err(exit_code_for_tts_err(&err));
    }
    Ok(String::from_utf8_lossy(&bytes).trim().to_string())
}

/// Validate text length against TTS limits; returns the validated string or an
/// exit code on failure.
fn validate_text(text: String) -> Result<String, i32> {
    if text.is_empty() {
        let err = tts::TtsError::EmptyText;
        events::error(err.code(), format!("{err}"), None);
        return Err(exit_code_for_tts_err(&err));
    }
    let len = text.chars().count();
    if len > tts::MAX_TEXT_CHARS {
        let err = tts::TtsError::TextTooLong {
            max: tts::MAX_TEXT_CHARS,
            actual: len,
        };
        events::error(err.code(), format!("{err}"), None);
        return Err(exit_code_for_tts_err(&err));
    }
    Ok(text)
}

/// Resolve `--model` + `--voice-file` overrides or look up the voice by id.
/// Returns `(ResolvedVoice, exit_code_on_err)`.
fn resolve_voice(
    model: Option<PathBuf>,
    voice_file: Option<PathBuf>,
    voice_id: Option<&str>,
) -> Result<tts::voices::ResolvedVoice, i32> {
    match (model, voice_file) {
        (Some(model_path), Some(voice_path)) => Ok(tts::voices::ResolvedVoice::Kokoro {
            model_path,
            voice_path,
            espeak_lang: "en-us",
        }),
        (Some(_), None) | (None, Some(_)) => {
            events::error(
                crate::errors::ErrorCode::InvalidArg,
                "pass both --model and --voice-file or neither",
                None,
            );
            Err(2)
        }
        (None, None) => {
            let id = voice_id.unwrap_or(tts::voices::DEFAULT_VOICE_ID);
            let cache = models::cache_dir().map_err(|err| crate::errors::report(&err))?;
            tts::voices::resolve_voice(&cache, id).map_err(|err| crate::errors::report(&err))
        }
    }
}

/// `--voice auto`: the stated `--lang`, else Russian for mostly Cyrillic text, else the detected language, routed by [`tts::voices::route_voice`].
/// The flag says kesha fell back to the English voice for text that may not be English.
fn route_auto_voice(lang: Option<&str>, text: &str, ssml: bool) -> Result<(&'static str, bool)> {
    route_auto_voice_with(lang, text, ssml, crate::text_lang::detect_text_language)
}

fn route_auto_voice_with(
    lang: Option<&str>,
    text: &str,
    ssml: bool,
    detect: impl FnOnce(&str) -> anyhow::Result<crate::text_lang::TextLangResult>,
) -> Result<(&'static str, bool)> {
    if let Some(code) = lang {
        return Ok((
            tts::voices::stated_voice(code, tts::voices::ANE_VOICES)?,
            false,
        ));
    }
    let mut detection_failed = false;
    // Russian is the only Cyrillic voice, and macOS detection calls one-word Russian Bulgarian.
    let (code, confidence) = if crate::util::mostly_cyrillic_words(text) {
        ("ru".to_string(), 1.0)
    } else {
        match detect(text) {
            Ok(detected) => (detected.code, detected.confidence),
            Err(err) => {
                detection_failed = true;
                // Off macOS detection is unsupported by design; on macOS a failure is a broken sidecar (#770).
                if cfg!(target_os = "macos") {
                    events::warn(
                        events::W_GENERIC,
                        format!(
                            "Text language detection failed: {err}\n  Falling back to the default voice. \
                             Fix: run `kesha install` to reinstall the kesha-textlang sidecar."
                        ),
                    );
                }
                (String::new(), 0.0)
            }
        }
    };
    if let Some(voice) = tts::voices::route_voice(&code, confidence, tts::voices::ANE_VOICES) {
        return Ok((voice, false));
    }
    let fell_back =
        !detection_failed || (!cfg!(target_os = "macos") && has_non_ascii_letter(text, ssml));
    Ok((tts::voices::DEFAULT_VOICE_ID, fell_back))
}

fn has_non_ascii_letter(text: &str, ssml: bool) -> bool {
    let spoken = ssml.then(|| tts::ssml::spoken_text(text)).flatten();
    spoken
        .as_deref()
        .unwrap_or(text)
        .nfc()
        .any(|c| c.is_alphabetic() && !c.is_ascii())
}

/// Build the [`tts::EngineChoice`] from the resolved voice and playback rate.
fn engine_choice<'a>(
    resolved: &'a tts::voices::ResolvedVoice,
    voice_id: &'a str,
    rate: f32,
) -> tts::EngineChoice<'a> {
    match resolved {
        tts::voices::ResolvedVoice::Kokoro {
            model_path,
            voice_path,
            ..
        } => tts::EngineChoice::Kokoro {
            voice_id,
            model_path,
            voice_path,
            speed: rate,
        },
        #[cfg(all(system_kokoro, target_arch = "aarch64"))]
        tts::voices::ResolvedVoice::FluidKokoro { voice_id, .. } => {
            tts::EngineChoice::FluidKokoro {
                voice_id,
                speed: rate,
            }
        }
        tts::voices::ResolvedVoice::GigaEdge { model_dir, voice } => tts::EngineChoice::GigaEdge {
            voice_id,
            model_dir,
            voice: *voice,
            speed: rate,
        },
    }
}

/// A fifo destination streams, so it is never opened here: the open would block until a reader attaches.
#[cfg(unix)]
fn out_file_type_refusal(path: &std::path::Path) -> Option<Result<(), String>> {
    use std::os::unix::fs::FileTypeExt;
    let file_type = std::fs::metadata(path).map(|m| m.file_type());
    // `/dev/stdout` is the engine's stdout, which is the CLI's pipe, not the caller's (T1-15).
    let device = path.starts_with("/dev")
        || file_type
            .as_ref()
            .is_ok_and(|ft| ft.is_char_device() || ft.is_block_device());
    if device {
        return Some(Err(format!(
            "--out {} is a character device, where the audio would be discarded; \
             omit --out to write it to stdout",
            path.display()
        )));
    }
    file_type.is_ok_and(|ft| ft.is_fifo()).then_some(Ok(()))
}

#[cfg(not(unix))]
fn out_file_type_refusal(_path: &std::path::Path) -> Option<Result<(), String>> {
    None
}

/// Probe `--out` before synthesis pays for a path the caller mistyped, as `record::WavOutput::open` does (T1-4).
/// The caller's pathname is only ever opened when it already exists, never created or removed, so no
/// swap between two steps can turn the probe against another party's file (#1220 review).
fn probe_out_path(path: &std::path::Path) -> Result<(), String> {
    if let Some(verdict) = out_file_type_refusal(path) {
        return verdict;
    }
    let refusal = |err: std::io::Error| format!("cannot write --out {}: {err}", path.display());
    match std::fs::symlink_metadata(path) {
        Ok(_) => match std::fs::OpenOptions::new().write(true).open(path) {
            Ok(_) => Ok(()),
            // A symlink whose target is not there yet: judge the target instead.
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                match std::fs::read_link(path) {
                    Ok(target) => {
                        probe_out_path(&path.parent().map_or(target.clone(), |d| d.join(&target)))
                    }
                    Err(_) => Err(refusal(err)),
                }
            }
            Err(err) => Err(refusal(err)),
        },
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            probe_parent_writable(path).map_err(refusal)
        }
        Err(err) => Err(refusal(err)),
    }
}

/// A sibling only this probe names, created exclusively and removed, stands in for the file synthesis will create.
fn probe_parent_writable(path: &std::path::Path) -> std::io::Result<()> {
    let dir = match path.parent() {
        Some(d) if !d.as_os_str().is_empty() => d,
        _ => std::path::Path::new("."),
    };
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let sibling = dir.join(format!(".kesha-out-probe-{}-{nanos}", std::process::id()));
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&sibling)?;
    let _ = std::fs::remove_file(&sibling);
    Ok(())
}

/// Write synthesized bytes to `--out` file or stdout.
fn write_output(out: Option<&std::path::Path>, bytes: &[u8]) -> Result<(), i32> {
    use std::io::Write;
    let result = match out {
        Some(p) => std::fs::write(p, bytes).map_err(|e| e.to_string()),
        None => std::io::stdout()
            .write_all(bytes)
            .map_err(|e| e.to_string()),
    };
    result.map_err(|msg| {
        events::error(
            crate::errors::ErrorCode::Internal,
            format!("write failed: {msg}"),
            Some("free disk space, or check the --out path or what stdout is redirected to"),
        );
        4
    })
}

pub fn run(a: SayArgs) -> i32 {
    if a.list_voices {
        let cache = match models::cache_dir() {
            Ok(c) => c,
            Err(err) => return crate::errors::report(&err),
        };
        let mut voice_ids: Vec<String> = list_kokoro_voices(&cache)
            .into_iter()
            .chain(list_gigaedge_voices(&cache))
            .collect();
        voice_ids.sort();
        // Stdout is the list: a sentence there is a voice id to the MCP list_voices tool (#1168).
        if voice_ids.is_empty() {
            events::progress(None, "No voices installed. Run: kesha install --tts");
        }
        for id in voice_ids {
            println!("{id}");
        }
        return 0;
    }

    if a.stdin_loop {
        return say_loop::run();
    }

    let format = match resolve_output_format(
        a.format.as_deref(),
        a.bitrate,
        a.sample_rate,
        a.out.as_deref(),
    ) {
        Ok(f) => f,
        Err(msg) => {
            events::error(crate::errors::ErrorCode::InvalidArg, msg, None);
            return 2;
        }
    };

    if let Some(path) = a.out.as_deref() {
        if let Err(msg) = probe_out_path(path) {
            events::error(crate::errors::ErrorCode::InvalidArg, msg, None);
            return 2;
        }
    }

    if let Err(msg) = tts::say::validate_rate(a.rate) {
        events::error(crate::errors::ErrorCode::InvalidArg, msg, None);
        return 2;
    }

    let raw_text = match a.text {
        Some(s) => s,
        None => match read_stdin() {
            Ok(s) => s,
            Err(code) => return code,
        },
    };

    let text = match validate_text(raw_text) {
        Ok(t) => t,
        Err(code) => return code,
    };

    let overridden = a.model.is_some() || a.voice_file.is_some();
    let routed = if a.voice.as_deref() == Some("auto") && !overridden {
        match route_auto_voice(a.lang.as_deref(), &text, a.ssml) {
            Ok((voice, fell_back)) => {
                if fell_back {
                    events::warn(
                        events::W_GENERIC,
                        format!(
                            "No voice was chosen for this text's language, so the English voice {voice} reads it. \
                             Pick another with --lang <code> or --voice <id>."
                        ),
                    );
                }
                Some(voice)
            }
            Err(err) => return crate::errors::report(&err),
        }
    } else {
        None
    };
    let voice_id = routed.or(a.voice.as_deref());

    let resolved = match resolve_voice(a.model, a.voice_file, voice_id) {
        Ok(r) => r,
        Err(code) => return code,
    };

    let espeak_lang = a
        .lang
        .clone()
        .unwrap_or_else(|| resolved.espeak_lang().to_string());
    let engine = engine_choice(
        &resolved,
        voice_id.unwrap_or(tts::voices::DEFAULT_VOICE_ID),
        a.rate,
    );

    let bytes = match tts::say(tts::SayOptions {
        text: &text,
        lang: &espeak_lang,
        engine,
        ssml: a.ssml,
        format,
        expand_abbrev: !a.no_expand_abbrev,
    }) {
        Ok(w) => w,
        Err(e) => {
            events::error(e.code(), format!("{e}"), crate::errors::hint_for(e.code()));
            return exit_code_for_tts_err(&e);
        }
    };

    crate::parent_watch::exit_if_parent_exited();
    if let Err(code) = write_output(a.out.as_deref(), &bytes) {
        return code;
    }
    // Only for `auto`: an older CLI rejects an event kind it does not know.
    if let Some(voice) = routed {
        events::Event::voice(voice).emit();
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn no_detection(text: &str) -> anyhow::Result<crate::text_lang::TextLangResult> {
        panic!("detection ran for {text:?}")
    }

    #[test]
    fn route_auto_voice_sends_mostly_cyrillic_text_to_russian_without_detection() {
        for text in [
            "Привет",
            "Да",
            "Привіт, як справи у вас сьогодні?",
            "Ссылка на документ: docs.google.com/document/d/abc, пароль в 1Password.",
        ] {
            assert_eq!(
                route_auto_voice_with(None, text, false, no_detection)
                    .unwrap()
                    .0,
                "ru-giga-m01",
                "{text}"
            );
        }
    }

    #[test]
    fn route_auto_voice_keeps_a_stated_language_for_cyrillic_text() {
        let voice = route_auto_voice_with(Some("en-GB"), "Привет", false, no_detection);
        assert_eq!(voice.unwrap().0, "en-am_michael");
    }

    #[test]
    fn route_auto_voice_picks_hindi_only_in_a_build_that_has_its_voice() {
        let stated = route_auto_voice_with(Some("hi"), "namaste", false, no_detection);
        let detected = route_auto_voice_with(None, "namaste", false, |_| {
            Ok(crate::text_lang::TextLangResult {
                code: "hi".into(),
                confidence: 0.9,
            })
        });
        #[cfg(all(system_kokoro, target_arch = "aarch64"))]
        {
            assert_eq!(stated.unwrap().0, "hi-hm_omega");
            assert_eq!(detected.unwrap().0, "hi-hm_omega");
        }
        #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
        {
            let err = stated.unwrap_err();
            assert_eq!(
                crate::errors::code_of(&err),
                crate::errors::ErrorCode::VoiceUnknown
            );
            let hint = crate::errors::hint_of(&err).expect("a hint");
            assert!(hint.contains("Apple Silicon Mac"), "{hint}");
            assert_eq!(detected.unwrap().0, tts::voices::DEFAULT_VOICE_ID);
        }
    }

    #[test]
    fn route_auto_voice_detects_text_that_is_not_mostly_cyrillic() {
        let mut detected = None;
        let voice = route_auto_voice_with(
            None,
            "Say привет to the new release notes",
            false,
            |text| {
                detected = Some(text.to_string());
                anyhow::bail!("no detector in this test")
            },
        )
        .unwrap()
        .0;
        assert_eq!(
            detected.as_deref(),
            Some("Say привет to the new release notes")
        );
        assert_eq!(voice, tts::voices::DEFAULT_VOICE_ID);
    }

    fn detected(code: &str, confidence: f64) -> crate::text_lang::TextLangResult {
        crate::text_lang::TextLangResult {
            code: code.into(),
            confidence,
        }
    }

    #[test]
    fn route_auto_voice_reports_the_english_voice_when_detection_gives_no_voice() {
        for (text, code, confidence) in [("ok", "en", 0.3), ("Guten Tag", "de", 0.9)] {
            let routed =
                route_auto_voice_with(None, text, false, |_| Ok(detected(code, confidence)));
            assert_eq!(
                routed.unwrap(),
                ("en-am_michael", true),
                "{text} {code} {confidence}"
            );
        }
    }

    #[test]
    fn route_auto_voice_reports_nothing_for_a_voice_it_could_choose() {
        let english =
            route_auto_voice_with(None, "Good morning", false, |_| Ok(detected("en", 0.9)));
        assert_eq!(english.unwrap(), ("en-am_michael", false));
        let stated = route_auto_voice_with(Some("en"), "¿Qué tal?", false, no_detection);
        assert_eq!(stated.unwrap(), ("en-am_michael", false));
    }

    #[test]
    fn route_auto_voice_without_detection_reports_only_text_with_non_ascii_letters() {
        let unsupported = |_: &str| anyhow::bail!("unsupported");
        let plain = route_auto_voice_with(
            None,
            "Build passed \u{2014} 3/3 \u{201c}ok\u{201d}",
            false,
            unsupported,
        );
        assert_eq!(plain.unwrap(), ("en-am_michael", false));
        // macOS already warns that detection failed.
        let spanish = route_auto_voice_with(None, "¿Qué tal?", false, unsupported);
        assert_eq!(
            spanish.unwrap(),
            ("en-am_michael", !cfg!(target_os = "macos"))
        );
    }

    #[test]
    fn has_non_ascii_letter_finds_an_accent_in_either_unicode_form() {
        for (text, expected) in [
            ("Qu\u{e9} tal", true),
            ("Que\u{301} tal", true),
            ("\u{bf}Qu\u{e9} tal? > hello", true),
            ("Step 1\u{301} of 3", false),
            ("Build passed \u{2014} \u{201c}ok\u{201d}", false),
        ] {
            assert_eq!(has_non_ascii_letter(text, false), expected, "{text}");
        }
    }

    #[test]
    fn has_non_ascii_letter_reads_markup_only_without_ssml() {
        let ipa = r#"<speak><phoneme ph="həˈloʊ">hello</phoneme></speak>"#;
        for (text, ssml, expected) in [
            (ipa, true, false),
            (ipa, false, true),
            ("<speak>Gr\u{fc}\u{df}e</speak>", true, true),
        ] {
            assert_eq!(has_non_ascii_letter(text, ssml), expected, "{text} {ssml}");
        }
    }

    #[test]
    fn explicit_format_wins_over_out_extension() {
        let fmt = resolve_output_format(Some("wav"), None, None, Some(Path::new("x.flac")))
            .expect("wav with flac out path");
        assert_eq!(fmt, tts::OutputFormat::Wav);
    }

    #[test]
    fn out_extension_selects_format() {
        for (path, expected) in [
            ("a.oga", tts::OutputFormat::ogg_opus_default()),
            ("a.ogg", tts::OutputFormat::ogg_opus_default()),
            ("a.flac", tts::OutputFormat::Flac),
            ("a.wav", tts::OutputFormat::Wav),
            ("a.txt", tts::OutputFormat::Wav),
        ] {
            let fmt = resolve_output_format(None, None, None, Some(Path::new(path)))
                .unwrap_or_else(|e| panic!("{path}: {e}"));
            assert_eq!(fmt, expected, "{path}");
        }
    }

    #[test]
    fn defaults_to_wav_without_hints() {
        assert_eq!(
            resolve_output_format(None, None, None, None).unwrap(),
            tts::OutputFormat::Wav
        );
    }

    #[test]
    fn opus_knobs_apply_to_ogg_opus() {
        let fmt = resolve_output_format(Some("ogg-opus"), Some(64_000), Some(48_000), None)
            .expect("explicit opus with knobs");
        assert_eq!(
            fmt,
            tts::OutputFormat::OggOpus {
                bitrate: 64_000,
                sample_rate: 48_000
            }
        );
    }

    #[test]
    fn opus_knobs_rejected_for_other_formats() {
        for (format, out) in [
            (Some("wav"), None),
            (Some("flac"), None),
            (None, Some(Path::new("a.flac"))),
        ] {
            let err = resolve_output_format(format, Some(32_000), None, out)
                .expect_err("bitrate must be rejected off the opus path");
            assert!(err.contains("only apply to --format ogg-opus"), "{err}");
        }
        let err = resolve_output_format(Some("wav"), None, Some(24_000), None)
            .expect_err("sample-rate must be rejected off the opus path");
        assert!(err.contains("only apply to --format ogg-opus"), "{err}");
    }

    #[test]
    fn opus_bitrate_range_is_enforced_before_synthesis() {
        for bad in [1, 5_999, 510_001] {
            let err = resolve_output_format(Some("ogg-opus"), Some(bad), None, None)
                .expect_err("bitrate outside the documented range must be refused");
            assert!(err.contains("--bitrate must be 6000..=510000 bps"), "{err}");
        }
        for ok in [6_000, 32_000, 510_000] {
            resolve_output_format(Some("ogg-opus"), Some(ok), None, None)
                .unwrap_or_else(|e| panic!("{ok}: {e}"));
        }
    }

    #[test]
    fn unknown_format_lists_supported_values() {
        let err = resolve_output_format(Some("mp3"), None, None, None).unwrap_err();
        assert!(err.contains("supported: wav, ogg-opus, flac"), "{err}");
    }

    #[test]
    fn tts_exit_codes_match_documented_contract() {
        assert_eq!(exit_code_for_tts_err(&tts::TtsError::EmptyText), 2);
        assert_eq!(
            exit_code_for_tts_err(&tts::TtsError::TextTooLong {
                max: 5000,
                actual: 5001
            }),
            5
        );
        assert_eq!(
            exit_code_for_tts_err(&tts::TtsError::SynthesisFailed("boom".into())),
            4
        );
        use crate::errors::ErrorCode as C;
        for (code, expected) in [
            (C::ModelMissing, 1),
            (C::ModelDownload, 1),
            (C::CacheCorrupt, 1),
            (C::ModelLoad, 1),
            (C::VoiceUnknown, 1),
            (C::InvalidArg, 2),
            (C::SsmlInvalid, 2),
            (C::TextEmpty, 2),
            (C::TextTooLong, 5),
            (C::ScriptUnsupported, 4),
            (C::Internal, 4),
        ] {
            assert_eq!(
                exit_code_for_tts_err(&tts::TtsError::Coded {
                    code,
                    message: "boom".into()
                }),
                expected,
                "{}",
                code.as_str()
            );
        }
    }
}
