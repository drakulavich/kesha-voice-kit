//! `kesha-engine transcribe --stdin-loop`: one request per stdin line, one answer per stdout line.
//!
//! Request: `{"id": 7, "args": ["--asr", "auto", "--lang-id", "/path/upload.ogg"]}`, `args` parsed as
//! `transcribe` parses its own. Answer: `{"id":7,"ok":true,"text":…,"asr":{…},"warnings":[…],"loaded":[…]}` or
//! `{"id":7,"ok":false,"error":{"code","message","hint"},"loaded":[…]}`. Everything the CLI needs is on that line:
//! stdout and stderr have no order between them, so stderr carries only progress and debug events,
//! and a library's log lines as warn events, which no answer waits for.
//! Models stay loaded between requests (`backend::resident`); nothing of a request does.

use std::io::{BufRead, Read, Write};

use clap::Parser;
use serde_json::{json, Value};

use crate::cli::args::{Cli, Commands};
use crate::cli::transcribe::{self, Failed, Request, Transcribed};
use crate::debug::stage;
use crate::errors::{self, ErrorCode};
use crate::protocol::events;

/// A request is a few flags and a path; this bounds what a client that never sends `\n` can make us hold.
const MAX_REQUEST_LINE: u64 = 64 * 1024;

#[derive(serde::Deserialize)]
struct LoopRequest {
    #[serde(default)]
    id: u32,
    args: Vec<String>,
}

/// Returns 0 when stdin closes.
pub fn run() -> i32 {
    crate::parent_watch::exit_when_parent_exits();
    crate::backend::resident::enable();
    let mut stdin = std::io::stdin().lock();
    let mut stdout = std::io::stdout().lock();
    let mut buf = Vec::new();
    loop {
        buf.clear();
        let read = (&mut stdin)
            .take(MAX_REQUEST_LINE + 1)
            .read_until(b'\n', &mut buf);
        let answer = match read {
            Ok(0) => return 0,
            Ok(_) if buf.last() != Some(&b'\n') && buf.len() as u64 > MAX_REQUEST_LINE => {
                let _ = stdin.skip_until(b'\n');
                refused(0, "the request line is over 64 KB")
            }
            Ok(_) => match std::str::from_utf8(&buf) {
                Ok(line) => stage("request", || answer(line)),
                Err(_) => refused(0, "the request is not UTF-8"),
            },
            Err(err) => {
                let _ = write_answer(&mut stdout, refused(0, &format!("read: {err}")));
                return 1;
            }
        };
        if write_answer(&mut stdout, answer).is_err() {
            return 0;
        }
    }
}

fn write_answer(out: &mut impl Write, mut answer: Value) -> std::io::Result<()> {
    answer["loaded"] = crate::backend::resident::loaded().into();
    events::write_line(out, &answer.to_string())?;
    out.flush()
}

fn refused(id: u32, message: &str) -> Value {
    failed(id, ErrorCode::InvalidArg, message.to_owned(), None)
}

fn failed(id: u32, code: ErrorCode, message: String, hint: Option<&str>) -> Value {
    let mut error = json!({ "code": code.as_str(), "message": message });
    if let Some(hint) = hint {
        error["hint"] = hint.into();
    }
    json!({ "id": id, "ok": false, "error": error })
}

fn answer(line: &str) -> Value {
    let req: LoopRequest = match serde_json::from_str(line) {
        Ok(req) => req,
        Err(err) => return refused(0, &format!("the request is not {{\"id\",\"args\"}}: {err}")),
    };
    let request = match parse(&req.args) {
        Ok(request) => request,
        Err(message) => return refused(req.id, &message),
    };
    answer_with(req.id, || transcribe::execute(request))
}

fn answer_with(id: u32, run: impl FnOnce() -> Result<Transcribed, Failed>) -> Value {
    events::capture_warnings();
    let done = errors::catch_panic(run);
    let warnings = events::take_warnings();
    match done {
        Ok(Ok(done)) => {
            let mut ok = json!({
                "id": id,
                "ok": true,
                "text": done.stdout.unwrap_or_default().trim_end_matches('\n'),
                "warnings": warnings
                    .into_iter()
                    .map(|(code, message)| json!({ "code": code, "message": message }))
                    .collect::<Vec<_>>(),
            });
            if let Some(asr) = done
                .asr
                .and_then(|line| serde_json::from_str::<Value>(&line).ok())
            {
                ok["asr"] = asr;
            }
            ok
        }
        Ok(Err(Failed::Route(err) | Failed::Run(err))) => failed(
            id,
            errors::code_of(&err),
            format!("{err:#}"),
            errors::hint_of(&err),
        ),
        Err(message) => failed(
            id,
            ErrorCode::Internal,
            format!("engine panicked: {message}"),
            Some(errors::FILE_A_BUG_HINT),
        ),
    }
}

/// The request's flags, as `kesha-engine transcribe` would take them.
fn parse(args: &[String]) -> Result<Request, String> {
    let argv = ["kesha-engine", "transcribe"]
        .into_iter()
        .map(String::from)
        .chain(args.iter().cloned());
    let cli = Cli::try_parse_from(argv).map_err(|err| err.to_string().trim_end().to_owned())?;
    let Some(Commands::Transcribe {
        audio_path: Some(audio_path),
        json,
        vad,
        no_vad,
        speakers,
        itn,
        asr,
        lang,
        lang_id,
        stdin_loop: false,
    }) = cli.command
    else {
        return Err("a request names one audio file and no --stdin-loop".into());
    };
    // Diarization shields fd 1 for the rest of the process, which would end the loop's answers.
    if speakers {
        return Err("--speakers is not served by --stdin-loop".into());
    }
    Ok(Request {
        audio_path,
        json,
        vad,
        no_vad,
        speakers,
        itn,
        asr,
        lang,
        lang_id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_engine_warning_lands_in_its_answer_and_not_in_the_next() {
        let run = |warning: Option<&'static str>| {
            answer_with(7, || {
                if let Some(message) = warning {
                    events::warn(events::W_GENERIC, message);
                }
                Ok(Transcribed {
                    stdout: Some("hello\n".into()),
                    asr: None,
                })
            })
        };
        assert_eq!(
            run(Some("segment 2 skipped"))["warnings"],
            json!([{ "code": "W_GENERIC", "message": "segment 2 skipped" }])
        );
        assert_eq!(run(None)["warnings"], json!([]));
    }

    #[test]
    fn a_request_that_panics_answers_with_the_panic_message() {
        let mut line = Vec::new();
        write_answer(&mut line, answer_with(7, || panic!("bad tensor"))).unwrap();
        let answer: Value = serde_json::from_slice(&line).unwrap();
        assert_eq!(answer["id"], 7);
        assert_eq!(answer["ok"], false);
        assert_eq!(answer["error"]["code"], "E_INTERNAL");
        assert_eq!(answer["error"]["message"], "engine panicked: bad tensor");
        assert_eq!(answer["loaded"], json!([]));
    }
}
