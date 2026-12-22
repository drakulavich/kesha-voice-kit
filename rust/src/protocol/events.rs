//! One NDJSON event per stderr line. Protocol 4 has no prose form.

use crate::errors::ErrorCode;
use serde::Serialize;
use std::io::Write;

pub const W_VAD_NOT_INSTALLED: &str = "W_VAD_NOT_INSTALLED";
pub const W_VAD_NO_SPEECH: &str = "W_VAD_NO_SPEECH";
pub const W_RECOVERY_AUDIO: &str = "W_RECOVERY_AUDIO";
pub const W_MIC_DROPPED: &str = "W_MIC_DROPPED";
pub const W_INSTALL: &str = "W_INSTALL";
pub const W_DOWNLOAD: &str = "W_DOWNLOAD";
pub const W_GENERIC: &str = "W_GENERIC";

/// The published warning taxonomy `describe` serves; the `W_*` constants above are its call-site names.
pub const WARN_CODES: &[(&str, &str)] = &[
    (
        W_VAD_NOT_INSTALLED,
        "Voice activity detection not installed",
    ),
    (
        W_VAD_NO_SPEECH,
        "No speech found by voice activity detection",
    ),
    (W_RECOVERY_AUDIO, "Interrupted recording was recovered"),
    (W_MIC_DROPPED, "Microphone input was dropped"),
    (W_INSTALL, "Install step reported a problem"),
    (W_DOWNLOAD, "A model download failed"),
    (W_GENERIC, "Unclassified engine warning"),
];

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Event<'a> {
    Progress {
        #[serde(skip_serializing_if = "Option::is_none")]
        phase: Option<&'a str>,
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        pct: Option<u8>,
    },
    Warn {
        code: &'a str,
        message: String,
    },
    Error {
        code: &'static str,
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        hint: Option<&'a str>,
    },
    Asr {
        model: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        language: Option<&'a crate::lang_id::LangDetectResult>,
        cohere: &'a str,
        reason: &'a str,
    },
    /// The voice `say --voice auto` spoke with, written once after a successful synthesis.
    Voice {
        voice: &'a str,
    },
    Debug {
        t_ms: u128,
        #[serde(skip_serializing_if = "Option::is_none")]
        event: Option<&'a str>,
        message: String,
        #[serde(skip_serializing_if = "serde_json::Value::is_null")]
        fields: serde_json::Value,
    },
}

impl<'a> Event<'a> {
    pub fn progress(phase: Option<&'a str>, message: impl Into<String>) -> Self {
        Event::Progress {
            phase,
            message: message.into(),
            pct: None,
        }
    }

    pub fn progress_pct(phase: Option<&'a str>, message: impl Into<String>, pct: u8) -> Self {
        Event::Progress {
            phase,
            message: message.into(),
            pct: Some(pct),
        }
    }

    pub fn warn(code: &'a str, message: impl Into<String>) -> Self {
        Event::Warn {
            code,
            message: message.into(),
        }
    }

    pub fn error(code: ErrorCode, message: impl Into<String>, hint: Option<&'a str>) -> Self {
        Event::Error {
            code: code.as_str(),
            message: message.into(),
            hint,
        }
    }

    pub fn asr(
        model: &'a str,
        language: Option<&'a crate::lang_id::LangDetectResult>,
        cohere: &'a str,
        reason: &'a str,
    ) -> Self {
        Event::Asr {
            model,
            language,
            cohere,
            reason,
        }
    }

    pub fn voice(voice: &'a str) -> Self {
        Event::Voice { voice }
    }

    pub fn render(&self) -> String {
        serde_json::to_string(self).expect("event serialize")
    }

    pub fn emit(&self) {
        if let Event::Warn { code, message } = self {
            let mut captured = CAPTURED_WARNINGS.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(warnings) = captured.as_mut() {
                warnings.push(((*code).to_owned(), message.clone()));
                return;
            }
        }
        let _ = write_line(&mut std::io::stderr().lock(), &self.render());
    }
}

/// While set, `warn` events from any thread go here instead of stderr: `transcribe --stdin-loop` answers them on stdout.
static CAPTURED_WARNINGS: std::sync::Mutex<Option<Vec<(String, String)>>> =
    std::sync::Mutex::new(None);

pub fn capture_warnings() {
    *CAPTURED_WARNINGS.lock().unwrap_or_else(|e| e.into_inner()) = Some(Vec::new());
}

/// The warnings since `capture_warnings`; later ones go to stderr again.
pub fn take_warnings() -> Vec<(String, String)> {
    CAPTURED_WARNINGS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
        .unwrap_or_default()
}

pub fn progress(phase: Option<&str>, message: impl Into<String>) {
    Event::progress(phase, message).emit()
}

pub fn warn(code: &str, message: impl Into<String>) {
    Event::warn(code, message).emit()
}

pub fn error(code: ErrorCode, message: impl Into<String>, hint: Option<&str>) {
    Event::error(code, message, hint).emit()
}

/// Put back a line that is already a rendered event, captured from a descriptor this process redirected.
pub fn emit_rendered(line: &str) {
    let _ = emit_rendered_to(&mut std::io::stderr().lock(), line);
}

/// [`emit_rendered`] onto `out`: a `warn` line goes to the capture instead while one is on.
pub fn emit_rendered_to(out: &mut impl Write, line: &str) -> std::io::Result<()> {
    if let Ok(serde_json::Value::Object(event)) = serde_json::from_str(line) {
        let text = |key: &str| event.get(key).and_then(serde_json::Value::as_str);
        if let (Some("warn"), Some(code), Some(message)) =
            (text("kind"), text("code"), text("message"))
        {
            let mut captured = CAPTURED_WARNINGS.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(warnings) = captured.as_mut() {
                warnings.push((code.to_owned(), message.to_owned()));
                return Ok(());
            }
        }
    }
    write_line(out, line)
}

/// One `write` per event: a library writing to the same pipe cannot land between the line and its newline.
pub fn write_line(out: &mut impl Write, line: &str) -> std::io::Result<()> {
    let mut buf = String::with_capacity(line.len() + 1);
    buf.push_str(line);
    buf.push('\n');
    out.write_all(buf.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_relayed_warning_is_captured_like_an_emitted_one() {
        capture_warnings();
        emit_rendered(r#"{"kind":"warn","code":"W_LIBRARY","message":"fluidaudio said so"}"#);
        emit_rendered(r#"{"kind":"progress","message":"loading"}"#);
        assert_eq!(
            take_warnings(),
            vec![("W_LIBRARY".to_owned(), "fluidaudio said so".to_owned())]
        );
    }

    #[test]
    fn a_progress_line_is_one_json_object() {
        let s = Event::progress(Some("diarize"), "loading the CoreML model").render();
        let v: serde_json::Value = serde_json::from_str(&s).unwrap();
        assert_eq!(v["kind"], "progress");
        assert_eq!(v["phase"], "diarize");
        assert_eq!(v["message"], "loading the CoreML model");
        assert!(!s.contains('\n'));
    }

    #[test]
    fn progress_serialises_pct_only_when_it_has_one() {
        let with = Event::progress_pct(Some("download"), "GET model.onnx", 12).render();
        let v: serde_json::Value = serde_json::from_str(&with).unwrap();
        assert_eq!(v["kind"], "progress");
        assert_eq!(v["phase"], "download");
        assert_eq!(v["pct"], 12);
        let without = Event::progress(Some("download"), "GET model.onnx").render();
        let v: serde_json::Value = serde_json::from_str(&without).unwrap();
        assert!(v.get("pct").is_none(), "{without}");
    }

    #[test]
    fn an_error_carries_its_code_and_hint() {
        let e = Event::error(
            crate::errors::ErrorCode::ModelMissing,
            "voice 'x' not installed",
            Some("kesha install --tts"),
        );
        let v: serde_json::Value = serde_json::from_str(&e.render()).unwrap();
        assert_eq!(v["code"], "E_MODEL_MISSING");
        assert_eq!(v["hint"], "kesha install --tts");
        assert_eq!(v["kind"], "error");
    }

    #[test]
    fn a_warning_carries_its_code() {
        let w = Event::warn(
            W_VAD_NOT_INSTALLED,
            "hint: audio is 400s; `kesha install --vad` would improve accuracy",
        );
        let v: serde_json::Value = serde_json::from_str(&w.render()).unwrap();
        assert_eq!(v["code"], "W_VAD_NOT_INSTALLED");
        assert_eq!(
            v["message"],
            "hint: audio is 400s; `kesha install --vad` would improve accuracy"
        );
    }

    #[test]
    fn an_asr_line_has_a_language_only_when_detection_found_one() {
        let ja = crate::lang_id::LangDetectResult {
            code: "ja".into(),
            confidence: 0.93,
        };
        assert_eq!(
            Event::asr("cohere", Some(&ja), "installed", "audio").render(),
            r#"{"kind":"asr","model":"cohere","language":{"code":"ja","confidence":0.93},"cohere":"installed","reason":"audio"}"#
        );
        assert_eq!(
            Event::asr("parakeet", None, "missing", "default").render(),
            r#"{"kind":"asr","model":"parakeet","cohere":"missing","reason":"default"}"#
        );
    }

    #[test]
    fn a_voice_line_names_only_the_voice() {
        assert_eq!(
            Event::voice("ja-jm_kumo").render(),
            r#"{"kind":"voice","voice":"ja-jm_kumo"}"#
        );
    }

    #[test]
    fn messages_with_newlines_stay_one_line() {
        let s = Event::warn(W_GENERIC, "a\nb").render();
        assert_eq!(s.lines().count(), 1);
    }
}
