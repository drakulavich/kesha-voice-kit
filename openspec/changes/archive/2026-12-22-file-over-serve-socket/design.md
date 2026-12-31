## Shape

```mermaid
flowchart LR
  F["kesha &lt;file&gt;"] --> S["POST /api/transcribe<br/>on serve.sock"]
  S -- "200" --> P["print the answer"]
  S -- "anything else" --> O["an Engine of its own,<br/>as today"]
```

## Data

One request, a multipart form on the socket:

| Field | Value | Size |
|---|---|---|
| `file` | the audio, with its file name for the extension | up to 2 MB |
| `args` | a JSON array: the argv `buildTranscribeArgs` builds, without `transcribe`, `--` and the path | under 100 bytes |
| `identity` | the CLI version, the `fileIdentity` of the Engine binary, the Model cache and the home directory in one string | under 500 bytes |

The answer is 200 with `{"text", "asr", "warnings": [{"code", "message"}]}`, the fields of the loop's answer, or 409 in the server's usual error shape. The audio goes into the temp file every upload already gets and is deleted with the answer.

## Decisions

**D1. Anything but a 200, `kesha` does itself (c-0ef1f4f3cc53).** No server, an older one, a busy one, a failed request and a broken connection all end the same way: a run as today, which prints its own error, hint and exit code. Nothing is translated, and a failure costs one extra attempt. Ctrl-C ends the run and starts nothing.

**D2. The server refuses at once when it is busy or not the same (c-d3b539e42bce).** Busy means another request has arrived and has no answer yet: a file never waits, so it is never slower than today. Not the same means another `identity`: another Engine, Model cache or CLI version could give another text. The home directory is in it because Parakeet's Core ML bundle may still sit there (`rust/src/models/paths.rs::fluidaudio_asr_location`).

**D3. Some runs do not ask the server:** `--no-server`; `--speakers`, which the loop refuses; `--debug` and `KESHA_DEBUG`, whose traces go to the server's stderr; and files over 2 MB, since a dictation that arrives while a file runs waits for it. 2 MB is 65 s of 16 kHz mono WAV or about 11 minutes of 24 kbit/s Opus, which takes up to 7 s on the workstation and up to 51 s on Linux CI.

**D4. The CLI sends the bytes, not the path (c-d3b539e42bce).** A login service cannot count on the terminal's access to Documents and Downloads on macOS ([Apple DTS](https://developer.apple.com/forums/thread/678819); not reproduced here), and the server already turns an upload into a temp file.

**D5. One place decides.** `transcribeEngine` and `transcribeEngineWithSegments` share one function that tries the server when its caller allows it and else calls `runEngine`. Both ways return the same `EngineRun`, so parsing, warnings and the `asr` event have one path. Only `kesha <file>` allows the server.

**D6. `kesha install` calls the `/api/stop` of `kesha stop`.** Otherwise the Resident Engine keeps weights that `kesha install` has replaced.

## Examples

`en` is `benchmark-en/01-check-email.ogg`, `ru` is `benchmark/01-poverkhnost-luny.ogg`. "Own Engine" means `kesha` started one: the fake Engine logs a cold `transcribe`.

| Input | Expected |
|---|---|
| no `kesha serve`, `kesha en` | own Engine; output as today |
| `kesha serve`, `kesha en` twice | the text of a `--no-server` run; both answered by one Engine pid |
| `kesha --json --timestamps ru`, also with `--itn`, `--vad`, `--asr parakeet`, `--lang ru` | the JSON of a `--no-server` run except `sttTimeMs` |
| an answer that carries a warning | the warning on stderr and in `warnings` of `--json` |
| `--no-server`, `--speakers`, `--debug`, a file of 2,097,153 bytes | own Engine |
| `kesha en` while an upload runs | own Engine; the upload gets its text |
| another `KESHA_CACHE_DIR` than the server's | own Engine |
| `kesha README.md` | the error and exit code of a `--no-server` run |
| the Resident Engine is killed with SIGKILL while `kesha en` runs | own Engine; the text, exit 0 |
| Ctrl-C while `kesha en` runs in the server | exit 130, no Engine of its own; the server keeps listening |
| `kesha install` with an idle Resident Engine | that Engine exits; the next request starts a new one |
| `POST /api/transcribe` over TCP | 404 |

## Open Issues

- For a file the server transcribes, the Engine's progress lines and FluidAudio's log lines are not shown, and a hint given once per Engine process comes with the first file only.
