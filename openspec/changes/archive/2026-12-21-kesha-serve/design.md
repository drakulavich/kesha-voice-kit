## Shape

One core takes a whole recording and returns its Transcription; an adapter turns a protocol into that call. This change has one adapter, OpenAI's `POST /v1/audio/transcriptions` for Orca. Claude Code's `voice_stream` WebSocket is the next adapter (#1818), on the same core: routing, the queue, the limit, the checks and the log are written here once.

```mermaid
sequenceDiagram
  participant O as Orca
  participant S as kesha serve
  participant E as kesha-engine
  O->>S: POST /v1/audio/transcriptions (WAV in file)
  S->>E: transcribe --asr auto --lang-id (one at a time)
  E-->>S: text, asr event
  S-->>O: {"text": ...}
```

## Data

Nothing is stored. Per request the server holds:

| What | Size | Lives |
|---|---|---|
| OpenAI upload | up to 25 MB (OpenAI's own limit), in memory | until written to the temp file |
| Temp file | the upload as sent, in a private directory (`0700`) | until the request ends: removed in `finally`, whether the Engine ran or not |
| Waiting request | the audio above | until its turn |
| Log line | about 150 bytes on stderr | not kept |

Each waiting request holds at most 25 MB. The Engine's own memory is the bound that matters: one at a time means one Engine, at most 1.1 GB on Linux (Parakeet int8 peak, v2.11.0 notes).

## Decisions

**D1. One core, one adapter now.** The core takes audio of at most 25 MB from any adapter. The WebSocket adapter for Claude Code waits for #1818, whose protocol has to be captured first.

**D2. A cold Engine per request, called from the server process (c-2c7dbaa2b187).** The server imports `transcribeWithSegments` and spawns `kesha-engine` itself, so the CLI's own start and the text-language pass (about 90 ms of a 0.39 s run on a Mac) are gone; Language detection (audio) stays, since routing needs it. Measured on an M-series Mac with Parakeet on CoreML, `kesha-engine transcribe --asr auto --lang-id` takes 0.24-0.27 s on 1 s of audio, 0.30 s on 3.35 s, 0.64-0.65 s on 20.1 s: about 0.23 s fixed and 21 ms per second of audio. Linux ONNX and GigaAM are not measured yet; task 3 does it. Windows runs the same ONNX Engine and is not measured.

**D3. The latency budget.** From the end of the upload to the answer, p95 under 500 ms for dictation up to 10 s. Task 3 measures 10 s and 60 s recordings on CoreML, ONNX and GigaAM; the 60 s figure has no budget here and is what #1818 checks against Claude Code's endpoint window. A miss of the 10 s budget files the next change: a warm Engine.

Task 3 measured it with `scripts/serve-latency.ts`, 20 runs per row after one discarded first run:

| Engine | Model | 10 s p50 | 10 s p95 | 60 s p50 | 60 s p95 |
|---|---|---|---|---|---|
| Core ML, Apple Silicon Mac | Parakeet | 443 ms | 448 ms | 650 ms | 657 ms |
| Linux ONNX, CI `ubuntu-latest` ([run](https://github.com/drakulavich/kesha-voice-kit/actions/runs/50785639326)) | Parakeet | 2742 ms | 3282 ms | 6373 ms | 6430 ms |
| Linux ONNX, CI `ubuntu-latest` (same run) | GigaAM | 3306 ms | 3443 ms | 5190 ms | 6788 ms |

Core ML meets the budget. Linux ONNX misses it about sevenfold, so the warm Engine is filed as #1822. GigaAM on a Mac is not measured: it is not installed on the Mac that ran the script.

**D4. Local only, and refusals before work.** The listener binds `127.0.0.1`. A request with an `Origin` header is refused (a web page always sends one; Orca's main process sends none). `Host` must be `127.0.0.1:<port>` or `localhost:<port>`, which stops DNS rebinding. `Authorization` and the query string never reach the log or the Engine.

**D5. One at a time, in order.** Transcriptions run one at a time, so two clients never load two models at once; the others wait in arrival order, with no length limit, since one person dictates on one machine. A client that disconnects loses its place or has its Engine stopped, through the same abort as `kesha` on Ctrl-C. There is no deadline of the server's own: a cold Core ML load takes 6 to 35 s on a Mac, so a deadline short enough to matter would cut valid requests; a hung Engine is not on record, and #1817 brings a deadline back if one happens.

**D6. The client's language and model are ignored.** Orca sends `language` and `model`; passing either on would push Russian speech to Parakeet.

## Examples

| Input | Expected |
|---|---|
| `POST /v1/audio/transcriptions`, `file` = 3 s Russian WAV | 200 `{"text":"…"}`, stderr `serve: http model=gigaam reason=audio lang=ru audio=3.0s wait=0ms run=…ms` |
| same with `response_format=text` | 400, `{"error":{"message":"response_format text is not supported; use json"}}` |
| no `file` field | 400, `{"error":{"message":"POST a form with the audio in \`file\`"}}` |
| `file` of 26 MB | 413, before the Engine starts |
| `file` that is not audio | 400, the Transcription's `E_BAD_AUDIO` message |
| any request with `Origin: https://example.com` | 403, no Engine started |
| `Host: evil.example:9950` | 403 |
| `GET /v1/models` | 404 |
| second upload while one runs | waits, then 200 with its own text |
| client closes while its Engine runs | the Engine is stopped, the next waiting request starts |
| Engine missing when `kesha serve` starts | exits 1 with `E_ENGINE_SPAWN` and the `kesha install` hint, listens on nothing |
| port 9950 already taken | exits 2 with `E_INVALID_ARG`, naming `--port` |
| Ctrl-C during a Transcription | the Engine stops, `kesha serve` exits 130 |

## Open Issues

- Linux ONNX misses the 10 s budget (D3): the warm Engine is #1822. GigaAM on a Mac and Windows are not measured in this change.
