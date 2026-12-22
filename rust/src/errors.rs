//! Stable, user-visible error codes for every user-facing failure path.
//!
//! A leaf failure attaches a code via [`coded_bail!`] or [`CodedContext::coded`].
//! The code rides in the `anyhow` chain inside a [`CodedError`]; the top-level
//! [`report`] walks the chain, emits one `error` event on stderr, and returns
//! the process exit code. An uncoded error falls back to `E_INTERNAL`, so every
//! failure carries a code even on paths not individually coded.
//! User-facing registry: `docs/errors.md`.

use serde::Serialize;

/// Declare the `ErrorCode` enum, its `ALL` slice, and `as_str` from one
/// variant→code-string list so a new variant cannot silently vanish from
/// `ALL` (and thus from `describe`, `kesha doctor`, and the docs-drift check). `title`/`category`/`retryable` stay ordinary exhaustive
/// matches below — the compiler already forces those updated.
macro_rules! error_codes {
    ($($variant:ident => $code:literal),+ $(,)?) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum ErrorCode {
            $($variant),+
        }

        impl ErrorCode {
            pub const ALL: &'static [ErrorCode] = &[$(ErrorCode::$variant),+];

            pub fn as_str(self) -> &'static str {
                match self {
                    $(ErrorCode::$variant => $code),+
                }
            }
        }
    };
}

error_codes! {
    InputNotFound => "E_INPUT_NOT_FOUND",
    BadAudio => "E_BAD_AUDIO",
    ModelMissing => "E_MODEL_MISSING",
    ModelDownload => "E_MODEL_DOWNLOAD",
    CacheCorrupt => "E_CACHE_CORRUPT",
    ModelLoad => "E_MODEL_LOAD",
    UnsupportedPlatform => "E_UNSUPPORTED_PLATFORM",
    SidecarMissing => "E_SIDECAR_MISSING",
    NoBackend => "E_NO_BACKEND",
    MicUnavailable => "E_MIC_UNAVAILABLE",
    TextEmpty => "E_TEXT_EMPTY",
    TextTooLong => "E_TEXT_TOO_LONG",
    VoiceUnknown => "E_VOICE_UNKNOWN",
    SsmlInvalid => "E_SSML_INVALID",
    SsmlUnsupported => "E_SSML_UNSUPPORTED",
    ScriptUnsupported => "E_SCRIPT_UNSUPPORTED",
    TranscribeFailed => "E_TRANSCRIBE_FAILED",
    DiarizeTimeout => "E_DIARIZE_TIMEOUT",
    InvalidArg => "E_INVALID_ARG",
    Internal => "E_INTERNAL",
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    Input,
    Model,
    Platform,
    Tts,
    Transcribe,
    Internal,
}

impl ErrorCode {
    pub fn title(self) -> &'static str {
        match self {
            ErrorCode::InputNotFound => "Input file not found",
            ErrorCode::BadAudio => "Unreadable or unsupported audio",
            ErrorCode::ModelMissing => "Model or voice not installed",
            ErrorCode::ModelDownload => "Model download failed",
            ErrorCode::CacheCorrupt => "Cached model failed verification",
            ErrorCode::ModelLoad => "Model failed to load",
            ErrorCode::UnsupportedPlatform => "Feature unsupported on this platform",
            ErrorCode::SidecarMissing => "Helper sidecar missing or failed",
            ErrorCode::NoBackend => "No ASR backend compiled in",
            ErrorCode::MicUnavailable => "Microphone unavailable",
            ErrorCode::TextEmpty => "Empty synthesis text",
            ErrorCode::TextTooLong => "Synthesis text too long",
            ErrorCode::VoiceUnknown => "Unknown voice id",
            ErrorCode::SsmlInvalid => "Malformed SSML",
            ErrorCode::SsmlUnsupported => "SSML not supported for this engine",
            ErrorCode::ScriptUnsupported => "Text script not supported for this voice",
            ErrorCode::TranscribeFailed => "Transcription failed",
            ErrorCode::DiarizeTimeout => "Speaker diarization timed out",
            ErrorCode::InvalidArg => "Invalid command-line argument",
            ErrorCode::Internal => "Unexpected internal error",
        }
    }

    pub fn category(self) -> Category {
        match self {
            ErrorCode::InputNotFound | ErrorCode::BadAudio | ErrorCode::InvalidArg => {
                Category::Input
            }
            ErrorCode::ModelMissing
            | ErrorCode::ModelDownload
            | ErrorCode::CacheCorrupt
            | ErrorCode::ModelLoad => Category::Model,
            ErrorCode::UnsupportedPlatform
            | ErrorCode::SidecarMissing
            | ErrorCode::NoBackend
            | ErrorCode::MicUnavailable => Category::Platform,
            ErrorCode::TextEmpty
            | ErrorCode::TextTooLong
            | ErrorCode::VoiceUnknown
            | ErrorCode::SsmlInvalid
            | ErrorCode::SsmlUnsupported
            | ErrorCode::ScriptUnsupported => Category::Tts,
            ErrorCode::TranscribeFailed | ErrorCode::DiarizeTimeout => Category::Transcribe,
            ErrorCode::Internal => Category::Internal,
        }
    }

    pub fn retryable(self) -> bool {
        matches!(self, ErrorCode::ModelDownload | ErrorCode::DiarizeTimeout)
    }
}

/// An error carrying a stable [`ErrorCode`] plus a human message. Sits as a
/// leaf in the `anyhow` chain so [`code_of`] can recover the code.
#[derive(Debug)]
pub struct CodedError {
    pub code: ErrorCode,
    pub message: String,
}

impl std::fmt::Display for CodedError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for CodedError {}

/// A [`CodedError`] that knows its own next step; [`report`] sends `hint` in place of [`hint_for`].
#[derive(Debug)]
pub struct HintedError {
    pub code: ErrorCode,
    pub message: String,
    pub hint: String,
}

impl std::fmt::Display for HintedError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for HintedError {}

/// Construct and return a coded error. Drop-in for `anyhow::bail!`.
#[macro_export]
macro_rules! coded_bail {
    ($code:expr, $($arg:tt)*) => {
        return ::core::result::Result::Err(::anyhow::Error::new($crate::errors::CodedError {
            code: $code,
            message: ::std::format!($($arg)*),
        }))
    };
}

/// Attach a code to a `Result`, snapshotting the existing chain message.
pub trait CodedContext<T> {
    fn coded(self, code: ErrorCode) -> anyhow::Result<T>;
    fn coded_with_hint(self, code: ErrorCode, hint: impl Into<String>) -> anyhow::Result<T>;
}

impl<T, E> CodedContext<T> for Result<T, E>
where
    E: Into<anyhow::Error>,
{
    fn coded(self, code: ErrorCode) -> anyhow::Result<T> {
        self.map_err(|e| {
            let e: anyhow::Error = e.into();
            anyhow::Error::new(CodedError {
                code,
                message: format!("{e:#}"),
            })
        })
    }

    fn coded_with_hint(self, code: ErrorCode, hint: impl Into<String>) -> anyhow::Result<T> {
        self.map_err(|e| {
            let e: anyhow::Error = e.into();
            anyhow::Error::new(HintedError {
                code,
                message: format!("{e:#}"),
                hint: hint.into(),
            })
        })
    }
}

/// Recover the code from anywhere in the chain; `Internal` if none.
pub fn code_of(err: &anyhow::Error) -> ErrorCode {
    err.chain()
        .find_map(|e| {
            e.downcast_ref::<CodedError>()
                .map(|c| c.code)
                .or_else(|| e.downcast_ref::<HintedError>().map(|h| h.code))
        })
        .unwrap_or(ErrorCode::Internal)
}

/// The next step for a failure only a bug report can resolve.
pub const FILE_A_BUG_HINT: &str =
    "re-run with KESHA_DEBUG=1, then file a bug with the `kesha support-bundle` archive";

thread_local! {
    static EXPECTING_PANIC: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    payload
        .downcast_ref::<&str>()
        .map(|s| s.to_string())
        .or_else(|| payload.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "unknown panic".to_string())
}

/// Routes an uncaught panic through the event stream as `E_INTERNAL`, so the runtime never
/// writes prose to stderr; a panic inside [`catch_panic`] stays silent because it is reported.
pub fn install_panic_hook() {
    std::panic::set_hook(Box::new(|info| {
        if EXPECTING_PANIC.with(std::cell::Cell::get) {
            return;
        }
        let location = info
            .location()
            .map(|l| format!(" at {}:{}", l.file(), l.line()))
            .unwrap_or_default();
        crate::protocol::events::error(
            ErrorCode::Internal,
            format!(
                "engine panicked: {}{location}",
                panic_message(info.payload())
            ),
            Some(FILE_A_BUG_HINT),
        );
    }));
}

/// Runs `f`, returning a panic as its message instead of unwinding past the caller.
pub fn catch_panic<T>(f: impl FnOnce() -> T) -> Result<T, String> {
    let outer = EXPECTING_PANIC.with(|c| c.replace(true));
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f));
    EXPECTING_PANIC.with(|c| c.set(outer));
    result.map_err(|payload| panic_message(&*payload))
}

/// The hint an error event carries when its message has no next step of its own.
pub fn hint_for(code: ErrorCode) -> Option<&'static str> {
    matches!(code, ErrorCode::Internal | ErrorCode::TranscribeFailed).then_some(FILE_A_BUG_HINT)
}

pub fn hint_of(err: &anyhow::Error) -> Option<&str> {
    err.chain()
        .find_map(|e| e.downcast_ref::<HintedError>().map(|h| h.hint.as_str()))
        .or(hint_for(code_of(err)))
}

/// Emit the fatal error as an `error` event; always returns 1.
pub fn report(err: &anyhow::Error) -> i32 {
    crate::protocol::events::error(code_of(err), format!("{err:#}"), hint_of(err));
    1
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::Context as _;

    #[test]
    fn code_strings_are_stable_unique_and_prefixed() {
        let all = ErrorCode::ALL;
        let mut seen = std::collections::HashSet::new();
        for c in all {
            let s = c.as_str();
            assert!(s.starts_with("E_"), "{s} must start with E_");
            assert!(seen.insert(s), "duplicate code string {s}");
            assert!(!c.title().is_empty(), "{s} missing title");
        }
    }

    #[test]
    fn category_and_retryable_are_total_and_consistent() {
        for c in ErrorCode::ALL {
            // category() totality is compile-time; assert serde rename round-trips to a non-empty lowercase tag.
            let tag = serde_json::to_string(&c.category()).expect("category serializes");
            assert!(tag.len() > 2, "{} category serialized empty", c.as_str());
            let expected_retryable =
                matches!(c, ErrorCode::ModelDownload | ErrorCode::DiarizeTimeout);
            assert_eq!(
                c.retryable(),
                expected_retryable,
                "{} retryable mismatch",
                c.as_str()
            );
        }
    }

    // Spot-check that each variant lands in the right category bucket.
    #[test]
    fn category_mapping_spot_checks() {
        assert_eq!(ErrorCode::InputNotFound.category(), Category::Input);
        assert_eq!(ErrorCode::BadAudio.category(), Category::Input);
        assert_eq!(ErrorCode::InvalidArg.category(), Category::Input);
        assert_eq!(ErrorCode::ModelMissing.category(), Category::Model);
        assert_eq!(ErrorCode::ModelDownload.category(), Category::Model);
        assert_eq!(ErrorCode::CacheCorrupt.category(), Category::Model);
        assert_eq!(ErrorCode::ModelLoad.category(), Category::Model);
        assert_eq!(
            ErrorCode::UnsupportedPlatform.category(),
            Category::Platform
        );
        assert_eq!(ErrorCode::SidecarMissing.category(), Category::Platform);
        assert_eq!(ErrorCode::NoBackend.category(), Category::Platform);
        assert_eq!(ErrorCode::MicUnavailable.category(), Category::Platform);
        assert_eq!(ErrorCode::TextEmpty.category(), Category::Tts);
        assert_eq!(ErrorCode::TextTooLong.category(), Category::Tts);
        assert_eq!(ErrorCode::VoiceUnknown.category(), Category::Tts);
        assert_eq!(ErrorCode::SsmlInvalid.category(), Category::Tts);
        assert_eq!(ErrorCode::SsmlUnsupported.category(), Category::Tts);
        assert_eq!(ErrorCode::ScriptUnsupported.category(), Category::Tts);
        assert_eq!(ErrorCode::TranscribeFailed.category(), Category::Transcribe);
        assert_eq!(ErrorCode::DiarizeTimeout.category(), Category::Transcribe);
        assert_eq!(ErrorCode::Internal.category(), Category::Internal);
    }

    // Display delegates to the message field, not the code string.
    #[test]
    fn coded_error_display_uses_message_not_code() {
        let e = CodedError {
            code: ErrorCode::VoiceUnknown,
            message: "voice 'xx_yy' not recognised".into(),
        };
        let rendered = format!("{e}");
        assert_eq!(rendered, "voice 'xx_yy' not recognised");
        assert!(!rendered.contains("E_VOICE_UNKNOWN"));
    }

    #[test]
    fn coded_bail_attaches_code_findable_in_chain() {
        fn leaf() -> anyhow::Result<()> {
            coded_bail!(
                ErrorCode::ModelMissing,
                "voice '{}' not installed",
                "ru-giga-m01"
            );
        }
        let err = leaf().unwrap_err().context("while loading voice");
        assert_eq!(code_of(&err), ErrorCode::ModelMissing);
    }

    // code_of must find the code even when buried under multiple context layers.
    #[test]
    fn code_of_finds_code_through_deep_chain() {
        fn leaf() -> anyhow::Result<()> {
            coded_bail!(ErrorCode::CacheCorrupt, "hash mismatch");
        }
        let err = leaf()
            .unwrap_err()
            .context("while verifying model")
            .context("while initialising backend")
            .context("during startup");
        assert_eq!(code_of(&err), ErrorCode::CacheCorrupt);
    }

    #[test]
    fn coded_extension_snapshots_message_and_code() {
        let res: anyhow::Result<()> = Err(anyhow::anyhow!("boom"))
            .context("decode error in: /Users/alice/secret.wav")
            .coded(ErrorCode::BadAudio);
        let err = res.unwrap_err();
        assert_eq!(code_of(&err), ErrorCode::BadAudio);
        let coded = err.downcast_ref::<CodedError>().expect("is CodedError");
        assert!(coded.message.contains("decode error"));
    }

    // coded() must include the original cause text in its snapshot.
    #[test]
    fn coded_extension_preserves_original_cause_in_message() {
        let res: anyhow::Result<()> =
            Err(anyhow::anyhow!("underlying io error")).coded(ErrorCode::ModelLoad);
        let err = res.unwrap_err();
        let coded = err.downcast_ref::<CodedError>().expect("is CodedError");
        assert!(
            coded.message.contains("underlying io error"),
            "message was: {}",
            coded.message
        );
    }

    #[test]
    fn catch_panic_returns_the_message_and_a_value_otherwise() {
        assert_eq!(catch_panic(|| 7), Ok(7));
        let err = catch_panic(|| -> u8 { panic!("rate {} is invalid", 0) }).unwrap_err();
        assert_eq!(err, "rate 0 is invalid");
        assert!(!EXPECTING_PANIC.with(std::cell::Cell::get));
    }

    #[test]
    fn a_nested_catch_panic_leaves_the_outer_one_silent() {
        let expecting = catch_panic(|| {
            let _ = catch_panic(|| 7);
            EXPECTING_PANIC.with(std::cell::Cell::get)
        });
        assert_eq!(expecting, Ok(true));
    }

    #[test]
    fn code_of_falls_back_to_internal_for_uncoded() {
        let err = anyhow::anyhow!("plain error");
        assert_eq!(code_of(&err), ErrorCode::Internal);
    }

    #[test]
    fn an_explicit_hint_survives_context_and_replaces_the_default() {
        let err: anyhow::Error = Err::<(), _>(anyhow::anyhow!("No space left on device"))
            .coded_with_hint(ErrorCode::Internal, "free space on /cache")
            .unwrap_err()
            .context("while installing");
        assert_eq!(code_of(&err), ErrorCode::Internal);
        assert_eq!(hint_of(&err), Some("free space on /cache"));
        assert_eq!(hint_of(&anyhow::anyhow!("plain")), Some(FILE_A_BUG_HINT));
        let bad_arg: anyhow::Error = Err::<(), _>(anyhow::anyhow!("bad"))
            .coded(ErrorCode::InvalidArg)
            .unwrap_err();
        assert_eq!(hint_of(&bad_arg), None);
    }

    #[test]
    fn report_returns_runtime_exit_code() {
        let coded: anyhow::Result<()> =
            Err(anyhow::anyhow!("boom")).coded(ErrorCode::TranscribeFailed);
        assert_eq!(report(&coded.unwrap_err()), 1);
        let plain = anyhow::anyhow!("plain");
        assert_eq!(report(&plain), 1);
    }
}
