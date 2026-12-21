## Shape

One core takes a whole recording and returns its Transcription; two thin adapters turn a protocol into that call. A third client later (OpenAI's `/v1/audio/speech`, another WebSocket dialect) adds an adapter, not a second path to the Engine.

```mermaid
sequenceDiagram
  participant O as Orca
  participant C as Claude Code /voice
  participant S as kesha serve
  participant E as kesha-engine
  O->>S: POST /v1/audio/transcriptions (WAV in file)
  S->>E: transcribe --asr auto --lang-id (one slot)
  E-->>S: text, asr event
  S-->>O: {"text": ...}
  C->>S: WS upgrade ?encoding=linear16&sample_rate=16000
  C->>S: KeepAlive, PCM frames ...
  C->>S: CloseStream
  S->>E: transcribe the buffered audio (one slot)
  E-->>S: text, asr event
  S-->>C: TranscriptText, TranscriptEndpoint
```

## Data

Nothing is stored. Per request the server holds:

| What | Size | Lives |
|---|---|---|
| OpenAI upload | up to 25 MB (OpenAI's own limit), in memory | until written to the temp file |
| WebSocket PCM | 32,000 bytes per second (16 kHz × 2 bytes × 1 channel); capped at 10 minutes, 19.2 MB | until `CloseStream` |
| Temp file | the upload as sent, or the PCM behind a 44-byte WAV header, in a private directory (`0700`) | until the Engine exits |
| Queue entry | the audio above plus a deadline | until its turn |
| Log line | about 150 bytes on stderr | not kept |

Worst case in memory: one running and four waiting requests of 25 MB, 125 MB. The Engine's own memory is the bound that matters: one slot means one Engine, at most 1.1 GB on Linux (Parakeet int8 peak, v2.11.0 notes).

## Claude Code's protocol

Read from the Claude Code 2.1.353 binary and from [stt-switch](https://github.com/gitjfmd/stt-switch/blob/main/docs/PROTOCOL.md), an independent server for the same client; not yet captured from a live session.

- Upgrade: `GET /api/ws/speech_to_text/voice_stream?encoding=linear16&sample_rate=16000&channels=1&endpointing_ms=300&utterance_end_ms=1000&language=en`, with `Authorization: Bearer <Claude.ai OAuth token>`. `keyterms` may repeat.
- Client to server: binary frames of 16-bit little-endian PCM, `{"type":"KeepAlive"}` at open and about every 8 s, `{"type":"CloseStream"}` when the key is released.
- Server to client: `{"type":"TranscriptText","data":"…"}`, `{"type":"TranscriptEndpoint"}`, `{"type":"TranscriptError","error_code":"…","description":"…"}`. The client commits the last `TranscriptText` when `TranscriptEndpoint` arrives; with none, it shows "no speech detected".
- After `CloseStream`, by stt-switch's notes and not yet confirmed, the client waits about 1.5 s for the endpoint, then up to 5 s before it gives up; the binary names `post_closestream_endpoint` and `safety_timeout` but not the durations. Task 1.1 measures both, and its values replace these.
- `busy`, `deadline` and `audio_too_long` in `TranscriptError.error_code` are protocol strings for this client, not Kesha Error codes.

## Decisions

**D1. One core, two adapters, both in this change.** Routing, the log and the limits are written once. The WebSocket half ships second and can be cut if the capture (D6) shows the protocol is not what is described above.

**D2. A cold Engine per request, called from the server process (c-2c7dbaa2b187).** The server imports `transcribeWithSegments` and spawns `kesha-engine` itself, so the CLI's own start and the text-language pass (about 90 ms of a 0.39 s run on a Mac) are gone; Audio language detection stays, since routing needs it. Measured on an M-series Mac with Parakeet on CoreML, `kesha-engine transcribe --asr auto --lang-id` takes 0.24-0.27 s on 1 s of audio, 0.30 s on 3.35 s, 0.64-0.65 s on 20.1 s: about 0.23 s fixed and 21 ms per second of audio. Linux, Windows and GigaAM are not measured yet; task 4 does it.

**D3. Final only.** The server transcribes the whole buffer after `CloseStream`. Cutting the stream at pauses was rejected (c-ecbdb5905fa4): Audio language detection reads 10 s from the first speech (`rust/src/transcribe/mod.rs:562`), a window without left context garbles its first words (`mod.rs:105`), and VAD packing keeps a speech span longer than the window whole (`pack_vad_windows`, pinned by the test at `mod.rs:1783`), so continuous speech would gain little.

**D4. The latency budget.** From `CloseStream` to `TranscriptEndpoint`, p95 under 500 ms for dictation up to 10 s, and under the client's endpoint window up to 60 s: about 1.5 s by stt-switch's notes, replaced by the value task 1.1 captures. Task 4 measures cold final-only on CoreML, ONNX and GigaAM at 5, 10, 20, 40 and 60 s, with continuous speech and an unclear opening. A miss files the next change: a warm Engine first, streaming only if that misses too.

**D5. Local only, and refusals before work.** The listener binds `127.0.0.1`. A request with an `Origin` header is refused (a web page always sends one; Orca's main process and Claude Code send none, to be confirmed by D6). `Host` must be `127.0.0.1:<port>` or `localhost:<port>`, which stops DNS rebinding. `Authorization` and the query string never reach the log or the Engine.

**D6. Capture first.** Before the WebSocket adapter, one real `/voice` session is recorded through a logging proxy with the token cut out, the speech in it replaced by a FLEURS clip, and the recording kept as a fixture named with the Claude Code version. Tests replay it; a newer Claude Code that breaks the replay shows up as a red test, not as silent dictation failures.

**D7. One slot, four waiting.** Transcriptions run one at a time, so two clients never load two models at once. A fifth waiting request is refused at once. Each request has a deadline of 30 s plus twice its audio length, the length taken from the PCM byte count or a WAV header, and counted as the 10-minute cap for another format, whose length only the Engine can read; a client that disconnects or passes the deadline loses its place or has its Engine stopped, through the same abort as `kesha` on Ctrl-C.

**D8. The client's language and model are ignored.** Orca sends `language` and `model`; Claude Code sends `language=en` whatever is spoken (to confirm in D6). Passing either on would push Russian speech to Parakeet.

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
| WS: KeepAlive, 2 s of PCM, CloseStream | `TranscriptText` with the text, then `TranscriptEndpoint` |
| WS: KeepAlive, CloseStream, no audio | `TranscriptEndpoint` only |
| WS: 2 s of silence, CloseStream | `TranscriptEndpoint` only |
| WS upgrade with `encoding=opus` or `sample_rate=48000` | 400 on the upgrade |
| WS: more than 10 minutes of PCM | `TranscriptError` `audio_too_long`, then close |
| WS: client closes before CloseStream | buffer dropped, no Engine started |
| WS: client closes while its Engine runs | the Engine is stopped |
| sixth concurrent request | 503 / `TranscriptError` `busy`, at once |
| 60 s `.ogg` upload whose Engine is still running after 35 s | keeps running: its deadline is 1230 s |
| 2 s upload whose Engine has not finished after 34 s | Engine stopped, 504 naming the audio length and the deadline / `TranscriptError` `deadline` |
| Engine missing when `kesha serve` starts | exits 1 with `E_ENGINE_SPAWN` and the `kesha install` hint, listens on nothing |
| port 9950 already taken | exits 2 with `E_INVALID_ARG`, naming `--port` |
| Ctrl-C during a Transcription | the Engine stops, `kesha serve` exits 130 |

## Open Issues

- The 1.5 s and 5 s windows, the `language=en` default and the absence of `Origin` in Claude Code come from stt-switch's notes and the binary's strings, not from a captured session; D6 settles them.
- What a newer Claude Code changes is unknown until it ships; the version pin in the fixture makes it visible, not avoidable.
- Linux, Windows and GigaAM latencies are not measured (D4).
