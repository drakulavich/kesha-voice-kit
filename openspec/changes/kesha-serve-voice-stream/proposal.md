Tracking issue: #1818
Consult: c-ecbdb5905fa4

## Why

Claude Code's `/voice` sends the microphone to Anthropic ("Audio is not processed locally", [docs](https://code.claude.com/docs/en/voice-dictation)). `VOICE_STREAM_BASE_URL` points it at another server, so `kesha serve` can take that stream and transcribe it locally with Kesha's routing. The protocol, `voice_stream` over a WebSocket, is undocumented: what is known comes from the Claude Code 2.1.353 binary and [stt-switch](https://github.com/gitjfmd/stt-switch/blob/main/docs/PROTOCOL.md), and none of it is captured live yet.

## What Changes

- A capture tool, `scripts/voice-stream-proxy.ts`, relays one `/voice` session to Anthropic and logs the upgrade and every frame, with no token and no audio bytes. Its log of one session, renamed after the Claude Code version, becomes the protocol fixture.
- `kesha serve` accepts the WebSocket upgrade at `/api/ws/speech_to_text/voice_stream`, buffers the `linear16` PCM until `CloseStream`, runs one Transcription on the same core as the HTTP endpoint, and answers `TranscriptText` then `TranscriptEndpoint`.
- The same refusals, queue, 25 MB limit and log line as `POST /v1/audio/transcriptions`; the log line names `ws`.
- `docs/serve.md` gains the Claude Code setup.

## Non-goals

- Interim results while speaking: final only (c-ecbdb5905fa4: language detection needs 10 s from the first speech, and VAD packing keeps long spans whole).
- Checking the OAuth token: the server is local and refuses web pages and unknown hosts instead.
- `language`, `keyterms` and the endpointing parameters of the query: Kesha detects the language.
- A warm Engine: #1822.

## Capabilities

### Modified Capabilities

- `local-server`: a second protocol, `voice_stream`, on the same core.

## Impact

- CLI: `src/serve/` (the WebSocket adapter beside the HTTP one), `scripts/voice-stream-proxy.ts`.
- Tests: a replay of the captured session against `kesha serve` with a fake Engine.
- Fixture: `tests/fixtures/voice-stream/claude-code-<version>.jsonl`, frame sizes and timings only.
- Docs: `docs/serve.md`, CHANGELOG.
- No Engine change and no new Error code.
