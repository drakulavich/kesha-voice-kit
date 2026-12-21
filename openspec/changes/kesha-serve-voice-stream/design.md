## Shape

A second adapter on `kesha serve`'s core (kesha-serve D1): the WebSocket turns a `voice_stream` session into one whole recording, and the core runs it as it runs an HTTP upload, through the same queue, refusals and log.

```mermaid
sequenceDiagram
  participant C as Claude Code /voice
  participant S as kesha serve
  participant E as kesha-engine
  C->>S: GET /api/ws/speech_to_text/voice_stream (upgrade)
  C->>S: KeepAlive, binary PCM frames
  C->>S: CloseStream
  S->>E: transcribe --asr auto --lang-id (one at a time)
  E-->>S: text, asr event
  S-->>C: TranscriptText, TranscriptEndpoint
```

## Data

Nothing is stored by the server. Per session it holds:

| What | Size | Lives |
|---|---|---|
| PCM buffer | 32,000 bytes a second of 16 kHz mono `linear16`; at most 25 MiB, which is 819 s (13.7 min) | from the first frame until the temp file is written |
| Temp WAV | the buffer plus a 44-byte RIFF header, in the `0700` directory of the HTTP path | until the Engine exits |
| Log line | about 150 bytes on stderr | not kept |

The repo gains one fixture: the captured session as JSONL, one event per line (the upgrade, each frame's direction, kind, byte length and millisecond offset, each text frame verbatim). Its size depends on the frame rate the capture shows; at 10 frames a second and about 80 bytes an event a 10 s session is about 8 KB (estimate). It holds no audio: the replay test sends generated PCM in the captured frame sizes and timings, so no voice is committed.

## Decisions

**D1. Capture first.** The protocol details below are read from the binary, not observed. Task 1 records one real `/voice` session through `scripts/voice-stream-proxy.ts`, which relays to Anthropic and logs neither the `Authorization` value nor audio bytes. The fixture names the Claude Code version it came from, and each detail marked *unconfirmed* is settled from it before the adapter is written.

**D2. Buffer, then transcribe once (c-ecbdb5905fa4).** Frames go into one buffer; `CloseStream` closes it, writes a WAV and queues one Transcription. No interim `TranscriptText`: cutting at pauses would give language detection less than the 10 s it needs and split spans VAD packing keeps whole.

**D3. The same core as HTTP.** The queue, the 25 MiB limit, the Origin and Host checks and the log line are kesha-serve's (D4, D5); the log names the protocol `ws`. Over 25 MiB the server answers `TranscriptError` with `audio_too_long` and closes, before any Engine starts.

**D4. The token is carried, not checked.** Claude Code sends `Authorization: Bearer <Claude.ai OAuth token>` on the upgrade. The server never logs it, never forwards it and never compares it: who may connect is settled by the loopback bind and the Origin and Host checks.

**D5. The endpoint window.** After `CloseStream` the client waits about 1.5 s for `TranscriptEndpoint`, then up to 5 s (*unconfirmed*; `post_closestream_endpoint` and `safety_timeout` in the binary). The capture measures it, and task 4 checks the 10 s and 60 s points against it. kesha-serve D3 measured p95 657 ms at 60 s on Core ML, inside it, and 6430 ms on Linux ONNX, outside it until #1822.

**D6. The client's query is ignored.** `language=en` is sent whatever is spoken; `keyterms`, `endpointing_ms` and `utterance_end_ms` have no use when the whole recording is transcribed once.

## Examples

| Input | Expected |
|---|---|
| upgrade, `KeepAlive`, 3 s of Russian PCM in frames, `CloseStream` | `TranscriptText` with the text, then `TranscriptEndpoint`; stderr `serve: ws model=gigaam reason=audio lang=ru audio=3.0s wait=0ms run=…ms` |
| `KeepAlive` frames only, then `CloseStream` | `TranscriptEndpoint` alone, no Engine started |
| PCM past 25 MiB | `TranscriptError` with `error_code` `audio_too_long`, the socket closed, no Engine started |
| upgrade with `Origin: https://example.com` | 403, no upgrade |
| upgrade with `Host: evil.example:9950` | 403, no upgrade |
| upgrade with `Authorization: Bearer <token>` | the token appears nowhere in the server's output |
| a text frame that is not JSON, or an unknown `type` | ignored, the session goes on |
| a second session closes its stream while one transcribes | waits, then its own text |
| client closes before `CloseStream` | no Engine started, the buffer dropped |
| client closes while its Engine runs | the Engine is stopped, the next waiting request starts |
| the Engine fails | `TranscriptError` with `error_code` `transcription_failed` (*unconfirmed*) and the Kesha Error code and message in `description` |
| `GET /api/ws/speech_to_text/voice_stream` without an upgrade | 426 |

## Open Issues

- Every *unconfirmed* item until task 1: the exact upgrade query, the frame size and rate, the `TranscriptError` codes Claude Code reacts to, the endpoint window.
- Whether Claude Code's WebSocket client sends an `Origin` header. If it does, the Origin check (kesha-serve D4) would refuse it, and the capture decides how to tell it from a web page.
- Linux ONNX misses the endpoint window at 60 s until a warm Engine (#1822).
