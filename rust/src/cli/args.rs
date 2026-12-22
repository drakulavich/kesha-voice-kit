use clap::{Parser, Subcommand, ValueEnum};

#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
pub enum AsrArg {
    Auto,
    Parakeet,
    Cohere,
    Gigaam,
}

#[derive(Parser)]
#[command(name = "kesha-engine", version)]
pub struct Cli {
    #[command(subcommand)]
    pub command: Option<Commands>,
}

#[derive(Subcommand)]
pub enum Commands {
    /// Transcribe an audio file
    Transcribe {
        /// Path to audio file
        #[arg(required_unless_present = "stdin_loop")]
        audio_path: Option<String>,
        /// Output structured JSON with text and timestamped segments.
        #[arg(long)]
        json: bool,
        /// Force Silero VAD preprocessing. Requires the VAD model to be
        /// installed (`kesha install --vad`). Mutually exclusive with
        /// `--no-vad`. Without either flag, VAD auto-engages on audio
        /// ≥ 120 s when the model is installed (#187).
        #[arg(long, conflicts_with = "no_vad")]
        vad: bool,
        /// Disable VAD preprocessing regardless of duration or install state.
        #[arg(long = "no-vad")]
        no_vad: bool,
        /// Include speaker labels in transcript segments. Requires --json.
        /// Engages VAD windowing automatically at any duration (labels attach
        /// to speech segments), so it cannot be combined with `--no-vad`.
        /// Currently darwin-arm64 only (#199).
        #[arg(long)]
        speakers: bool,
        /// Rewrite spoken-form numbers, money, dates and times to written form
        /// ("two hundred thirty two" → "232"). English-only in practice; other
        /// languages pass through unchanged (#710).
        #[arg(long)]
        itn: bool,
        /// Speech model: auto (the default when absent) picks Cohere for ar, ja, ko, vi
        /// and zh when it is installed (`kesha install --cohere`, darwin-arm64) and
        /// Parakeet otherwise; parakeet, cohere or gigaam force one. An explicit auto also picks
        /// an installed GigaAM for Russian and eleven more languages.
        /// Given, the engine reports its pick as an `asr` event.
        #[arg(long, value_enum)]
        asr: Option<AsrArg>,
        /// ISO 639-1 language of the audio. Cohere is told it, and `--asr auto` routes
        /// by it and tells GigaAM; omitted, the engine detects the language. `--asr parakeet`
        /// and `--asr gigaam` ignore it.
        #[arg(long)]
        lang: Option<String>,
        /// Detect the audio language and report it in the `asr` event, which this
        /// flag writes even without `--asr`. Reuses the detection `--asr auto` ran.
        #[arg(long = "lang-id")]
        lang_id: bool,
        /// Serve requests from stdin, one JSON line each, with the models kept loaded; for `kesha serve`.
        #[arg(long = "stdin-loop", hide = true, conflicts_with = "audio_path")]
        stdin_loop: bool,
    },
    /// Detect spoken language from audio
    DetectLang {
        /// Path to audio file
        audio_path: String,
    },
    /// Detect language of text (macOS only)
    DetectTextLang {
        /// Text to analyze; read from stdin when omitted
        text: Option<String>,
    },
    /// Record microphone audio to a WAV file
    Record {
        /// Output WAV file. Required unless --live is passed.
        #[arg(long, conflicts_with = "live")]
        out: Option<std::path::PathBuf>,
        /// Transcribe the microphone live and print the transcript to stdout
        /// instead of writing a WAV. CoreML builds on macOS only.
        #[arg(long)]
        live: bool,
        /// Maximum recording duration in seconds
        #[arg(long = "max-seconds", default_value_t = 120)]
        max_seconds: u64,
        /// Stop a live transcription after trailing silence. Requires the
        /// explicitly installed Silero VAD model (`kesha install --vad`).
        #[arg(long, requires = "live")]
        auto_stop: bool,
        /// Trailing silence before --auto-stop ends the recording.
        #[arg(long = "auto-stop-silence-ms", requires = "auto_stop")]
        auto_stop_silence_ms: Option<u32>,
        /// Silero speech-probability threshold for --auto-stop.
        #[arg(long = "auto-stop-threshold", requires = "auto_stop")]
        auto_stop_threshold: Option<f32>,
        /// Minimum detected speech before --auto-stop may end a recording.
        #[arg(long = "auto-stop-min-speech-ms", requires = "auto_stop")]
        auto_stop_min_speech_ms: Option<u32>,
    },
    /// Print the protocol schema as JSON
    Describe,
    /// Print whether each model component is installed, as JSON
    Models {
        /// The only output form.
        #[arg(long, required = true)]
        json: bool,
    },
    /// Download models
    Install(crate::cli::install::InstallArgs),
    /// Synthesize speech from text (TTS)
    #[cfg(feature = "tts")]
    Say(crate::cli::say::SayArgs),
}
