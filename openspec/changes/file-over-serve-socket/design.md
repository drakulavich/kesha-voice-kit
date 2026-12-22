## Shape

```mermaid
flowchart TD
  F["kesha &lt;file&gt;"] --> Q{"--no-server, --speakers, debug,<br/>over 2 MB, or no serve.sock?"}
  Q -- yes --> O["an Engine of its own, as today"]
  Q -- no --> I{"GET /api/ps: the same CLI,<br/>Engine and models, within 1 s?"}
  I -- no --> O
  I -- yes --> S["POST /api/transcribe"]
  S -- "busy: 409" --> O
  S -- free --> R["Resident Engine"]
  R -- success --> P["print the answer"]
  R -- anything else --> O
```

## Data

First `GET /api/ps`, whose answer gains `identity`: one string of the CLI version, the `fileIdentity` of the Engine binary, the resolved Model cache and the home directory, under 500 bytes. Then one request, a multipart form on the socket:

| Field | Value | Size |
|---|---|---|
| `file` | the audio, with its file name for the extension | up to 2 MB |
| `args` | a JSON array: the argv `buildTranscribeArgs` builds, without `transcribe`, `--` and the path | under 100 bytes |
| `identity` | the string the CLI compared | under 500 bytes |

A success is 200 with `{"text", "asr", "warnings": [{"code", "message"}]}`: the fields of the loop's answer. A refusal has the error shape every other refusal of the server has: 413 over 2 MB, checked first, then 409 when the `identity` is not the server's own or a request runs or waits. The CLI treats them alike and runs its own Engine. Nothing new is stored: the server writes the audio to the temp file every upload already gets and deletes it with the answer.

## Decisions

**D1. The CLI sends the bytes, not the path (c-d3b539e42bce).** A `kesha serve --install` agent cannot count on the access to Documents, Desktop and Downloads that the user's terminal has, because macOS grants it per responsible program ([Apple DTS](https://developer.apple.com/forums/thread/678819); not reproduced here). The server already turns an upload into a temp file for the Engine, and the socket request uses the same function. The cost is one copy of at most 2 MB.

**D2. Only a success is taken from the server (c-0ef1f4f3cc53).** The loop's answer has the Error code of a failure but not its exit code, and its messages name the temp file. A run of its own prints the right error already, so the CLI runs one instead of translating. A failure then costs one extra attempt. `E_INTERRUPTED` is the exception: Ctrl-C ends the run.

**D3. A busy server refuses at once (c-d3b539e42bce).** A file that waited behind another request could take longer than it does today, and it would hold a place in the queue the dictation app uses. A request counts from its arrival until its answer, also while its temp file is written, so a file cannot slip in front of a dictation. The check and the count happen in one synchronous step, so two files cannot both find the server free.

**D4. Files over 2 MB stay off the server.** A dictation that arrives while a file runs waits for it, so the file has to be short. The CLI checks the size before it asks, and the server refuses a larger file before the queue, so no client can put one there. Both read one constant; uploads to the OpenAI endpoint keep their 25 MB. Loading the models costs the same for any length, so a long file gains little. 2 MB is 65 s of 16 kHz mono WAV or about 11 minutes of 24 kbit/s Opus. At the measured speeds of 60 s of audio, those 11 minutes take 3 to 7 s on Work Mac New and about 51 s on Linux CI. Codex preferred a limit in seconds. The CLI knows the length of WAV files only, so every OGG or M4A voice note would stay off the server.

**D5. The CLI asks who answers before it sends the file.** The CLI and the server can run with a different `KESHA_ENGINE_BIN`, `KESHA_CACHE_DIR`, home directory or CLI version. The home directory counts because Parakeet's Core ML bundle may still sit in `~/Library/Application Support/FluidAudio` (`rust/src/models/paths.rs::fluidaudio_asr_location`). Both sides build the identity with one function, the server at each `/api/ps`, so a replaced Engine binary counts. The CLI sends the file only when the two are equal. An older server, another program on the socket and a server that does not answer within 1 s all fail this check. A server whose Engine lacks `transcribe.stdin_loop` gives no `identity`, since a cold Engine there saves nothing. The file carries the identity too, and the server compares it with its own when it takes the file, since another server may have started in between.

**D6. `kesha install` stops the Resident Engine through `POST /api/stop`.** It closes the Open Issue of serve-keep-alive's D7: an Engine that keeps running weights `kesha install` has replaced. Codex preferred a snapshot of every model file at spawn. The Engine binary pins the weights by SHA-256, except Parakeet's Core ML build, so weights change with the binary, which is already checked, or through `kesha install`.

**D7. One place decides.** `transcribeEngine` and `transcribeEngineWithSegments` share one function that takes the validated argv, tries the server when the caller allows it, and else calls `runEngine`. It returns the same `EngineRun` either way, so parsing, warnings and the `asr` event have one path. Only the CLI allows the server. `kesha serve`'s own cold path does not, so it cannot call itself.

**D8. Debug runs stay off the server.** The Engine's traces go to the server's stderr, so `--debug` and `KESHA_DEBUG` would show none.

**D9. Every question to the socket has a deadline of 1 s.** `askServer` gets it once, for `/api/ps` and `/api/stop`, so `kesha ps`, `kesha stop`, `kesha install` and the check of D5 cannot hang on a socket that accepts and never answers; no answer counts as no server. The Transcription itself has no deadline, as a run of its own has none, and Ctrl-C ends it.

**D10. The installation is taken to stay as it is while a file runs.** The identity shows that both sides use the same installation when the file is taken. It does not follow changes under a running request, or model files deleted or edited by hand while the Resident Engine holds them. A run of its own makes the same assumption: it reads `describe`, then starts the binary and opens the models. `kesha install` is covered by D6, and `kesha stop` drops what an Engine holds after a change by hand.

## Examples

`en` is `benchmark-en/01-check-email.ogg`, `ru` is `benchmark/01-poverkhnost-luny.ogg`. "Own Engine" means the server's log has no `serve: file` line for the run.

| Input | Expected |
|---|---|
| no `kesha serve`, `kesha en` | own Engine; stdout and stderr as today |
| `kesha serve`, `kesha en` twice | the same text as with `--no-server`; both answered by one Engine pid |
| `kesha --json --timestamps ru` | the JSON of a `--no-server` run except `sttTimeMs`, segments and `asr` included |
| `kesha --itn`, `--vad`, `--asr parakeet`, `--lang ru`, each on `ru` | each equals its `--no-server` run |
| an answer that carries a warning | the warning on stderr and in `warnings` of `--json`, as in a run without the server |
| `kesha --no-server en` | own Engine |
| `kesha --json --speakers ru`; `kesha --debug en`; `KESHA_DEBUG=1 kesha en` | own Engine |
| a file of 2,097,152 bytes / of 2,097,153 bytes | the server / own Engine |
| `kesha en` while an upload runs | own Engine; the upload gets its text |
| an upload posted while `kesha en` runs in the server | it waits and gets its text from the same Engine pid |
| `kesha en` while an upload has arrived and its temp file is still being written | 409; own Engine, and the upload runs first |
| two `kesha en` at the same moment | one on the server, one on its own Engine; both print the text |
| `KESHA_CACHE_DIR`, `KESHA_ENGINE_BIN` or `HOME` other than the server's | own Engine |
| `/api/ps` without `identity` (an older `kesha serve`, or another program), or no answer to it within 1 s | own Engine; no file is sent |
| 2,097,153 bytes posted to `/api/transcribe` on the socket | 413, and nothing enters the queue |
| `kesha README.md` | the error and exit code of `--no-server`: `E_BAD_AUDIO`, exit 1 |
| the Resident Engine is killed with SIGKILL while `kesha en` runs | own Engine; the text, exit 0 |
| `kesha serve` is killed with SIGKILL while `kesha en` runs | own Engine; the text, exit 0 |
| Ctrl-C while `kesha en` runs in the server | exit 130, no Engine of its own is started; the server keeps listening |
| `kesha en ru` | each file asks the server on its own; output in the order given |
| `/api/transcribe` with the identity of another server | 409; the CLI runs its own Engine |
| `kesha install`, `kesha stop` or `kesha ps` with a program on `serve.sock` that never answers | as without a server, after at most 1 s |
| `kesha install` with an idle Resident Engine | that Engine exits; the next request starts a new one |
| `POST /api/transcribe` over TCP | 404 |

## Open Issues

- The Engine's progress lines, such as `loading the speech model` and `transcribing segment 1 of …`, are not shown for a file the server transcribes: the server does not relay them. The CLI's own progress bar still runs.
- The hint that an old Parakeet bundle can be deleted is given once per Engine process, so with a Resident Engine it comes with the first file only.
- FluidAudio's log lines, which a run of its own shows as warnings, stay in the server (serve-keep-alive D5).
