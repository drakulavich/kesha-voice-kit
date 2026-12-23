use anyhow::Result;

use crate::protocol::events;
use crate::{backend, models};

#[derive(clap::Args)]
pub struct InstallArgs {
    /// Re-download even if cached
    #[arg(long)]
    pub no_cache: bool,
    /// Install TTS models for these languages (space-separated, e.g.
    /// `--tts en ru`). Bare `--tts` installs English only. Codes are
    /// validated against this build's supported set.
    #[cfg(feature = "tts")]
    #[arg(long, num_args = 0.., value_name = "LANG", default_missing_value = "en")]
    pub tts: Vec<String>,
    /// Also install Silero VAD (~2.3MB) for long-audio preprocessing.
    #[arg(long)]
    pub vad: bool,
    /// Also install Cohere Transcribe 2.0 Nano (~530MB, darwin-arm64 only):
    /// Arabic, Chinese, Japanese, Korean and Vietnamese speech.
    #[cfg(feature = "coreml")]
    #[arg(long)]
    pub cohere: bool,
    /// Also install GigaAM Multilingual v2 (~804MB, ~786MB on a Mac) and the VAD
    /// model it needs: Russian and eleven more languages.
    #[cfg(any(portable, darwin_native))]
    #[arg(long)]
    pub gigaam: bool,
    /// Skip the ASR-backend warm-up step at the end of install. On macOS
    /// (CoreML) the warm-up triggers the 1-2 min Apple Neural Engine
    /// model-compile so the first `kesha audio.ogg` invocation is fast.
    /// On the ONNX path (Linux/Windows) warm-up is ~500 ms — still worth
    /// running since it surfaces missing-dep crashes at install time.
    /// Use this flag in scripted installs where the cold-start cost
    /// belongs on the first real run, or to debug install-time issues
    /// without the backend in the loop.
    #[arg(long = "no-warmup")]
    pub no_warmup: bool,
}

pub fn run(args: InstallArgs) -> Result<()> {
    let InstallArgs {
        no_cache,
        #[cfg(feature = "tts")]
            tts: tts_langs,
        vad,
        #[cfg(feature = "coreml")]
        cohere,
        #[cfg(any(portable, darwin_native))]
        gigaam,
        no_warmup,
    } = args;
    // Emit once at the top; push-down to each download_* would hide a stderr write behind Ok(()).
    models::init_mirror_logging();
    models::install(no_cache)?;
    #[cfg(feature = "tts")]
    if !tts_langs.is_empty() {
        let refs: Vec<&str> = tts_langs.iter().map(String::as_str).collect();
        models::validate_tts_langs(&refs)?;
        models::download_tts(&refs, no_cache)?;
        events::progress(
            None,
            format!("TTS models installed ({}).", tts_langs.join(", ")),
        );
    }
    if vad {
        models::download_vad(no_cache)?;
        events::progress(None, "VAD model installed.");
    }
    #[cfg(feature = "coreml")]
    if cohere {
        models::download_cohere(no_cache)?;
        events::progress(None, "Cohere Transcribe model installed.");
    }
    #[cfg(any(portable, darwin_native))]
    if gigaam {
        models::download_gigaam(no_cache)?;
        events::progress(None, "GigaAM and VAD models installed.");
    }
    // Pre-pay ANE model-compile (1-2 min CoreML) / ORT session init (~500 ms) here so the
    // first real `kesha audio.ogg` is fast. CoreML cache is keyed by (model bytes, signing
    // identity) and survives process exit; survives re-runs until next `kesha install` re-signs (#295).
    if !no_warmup {
        let asr_dir = models::model_dir(models::ModelKind::Asr)?;
        let cost_hint = if cfg!(feature = "coreml") {
            "one-time, 1-2 min for the ANE compile on first install"
        } else {
            "~500 ms for the ORT session init"
        };
        events::progress(None, format!("Warming up ASR backend ({cost_hint})..."));
        let t = std::time::Instant::now();
        // Non-fatal: install already succeeded; first real run pays cold-start instead (#298).
        match backend::create_backend(&asr_dir) {
            Ok(_) => events::progress(
                None,
                format!("ASR backend warmed up (dt={}ms).", t.elapsed().as_millis()),
            ),
            Err(e) => events::warn(
                events::W_INSTALL,
                format!(
                    "warning: ASR backend warm-up failed ({e:#}); install \
                     still complete but the first `kesha audio.ogg` will \
                     pay the cold-start cost."
                ),
            ),
        }
    }
    #[cfg(darwin_native)]
    prepare_gigaam(no_warmup, models::gigaam_installed(), || {
        backend::gigaam::warm_up(&models::model_dir(models::ModelKind::GigaAm)?)
    });
    events::progress(None, "Install complete.");
    Ok(())
}

#[cfg(any(darwin_native, test))]
fn prepare_gigaam(no_warmup: bool, installed: bool, warm: impl FnOnce() -> Result<()>) {
    if no_warmup || !installed {
        return;
    }
    events::progress(None, "Preparing GigaAM for this engine...");
    let t = std::time::Instant::now();
    match warm() {
        Ok(()) => events::progress(
            None,
            format!("GigaAM prepared (dt={}ms).", t.elapsed().as_millis()),
        ),
        Err(e) => events::warn(
            events::W_INSTALL,
            format!(
                "warning: preparing GigaAM failed ({e:#}); install still complete but \
                 the first transcriptions with GigaAM will be slow."
            ),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::prepare_gigaam;

    #[test]
    fn gigaam_is_prepared_only_when_installed_and_warm_up_is_wanted() {
        for (no_warmup, installed, expected) in
            [(false, true, 1), (true, true, 0), (false, false, 0)]
        {
            let mut runs = 0;
            prepare_gigaam(no_warmup, installed, || {
                runs += 1;
                anyhow::bail!("a failed preparation must not fail the install")
            });
            assert_eq!(
                runs, expected,
                "no_warmup {no_warmup}, installed {installed}"
            );
        }
    }
}
