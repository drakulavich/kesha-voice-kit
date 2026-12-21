Tracking issue: #1811
Consult: c-2c7dbaa2b187, c-ecbdb5905fa4

## Why

Two dictation clients can reach a speech engine only over a socket. Orca dictates through an OpenAI-compatible HTTP server. Claude Code's `/voice` streams the microphone over a WebSocket to Anthropic ("Audio is not processed locally", [docs](https://code.claude.com/docs/en/voice-dictation)), and `VOICE_STREAM_BASE_URL` points it elsewhere. Kesha has a CLI and an MCP server over stdio, so neither client can use it. [#1812](https://github.com/drakulavich/kesha-voice-kit/pull/1812) showed the HTTP half working: a 45-line bridge that runs `kesha --json` on Orca's upload returned the Russian text. Each client that speaks one of these two protocols should get Kesha's routing without its own bridge.

## What Changes

- `kesha serve [--port <n>]` listens on `127.0.0.1` (default port 9950) until stopped.
- `POST /v1/audio/transcriptions` takes OpenAI's multipart upload and answers `{"text": …}`, or the bare text with `response_format=text`.
- `GET /api/ws/speech_to_text/voice_stream` speaks the WebSocket protocol Claude Code's `/voice` uses: it buffers 16 kHz `linear16` PCM until `CloseStream`, then sends the transcript and `TranscriptEndpoint`.
- Both run the usual Transcription with Audio language detection, so the model is picked as for `kesha <file>`. A line on stderr per request names the model, the reason, the language and the times.
- One Transcription runs at a time; up to four more wait. Requests from web pages, unknown `Host` names and over-long audio are refused, and a client that disconnects stops its Engine.

## Non-goals

- Interim transcripts and transcription while the user speaks: the first task measures whether final-only is fast enough, and a later change adds a warm Engine or streaming only if it is not.
- A resident Engine: each request starts its own Engine subprocess, as the CLI and MCP do.
- Other OpenAI endpoints (`/v1/audio/speech`, `/v1/models`, translations) and `response_format` values other than `json` and `text`.
- Listening on another interface than `127.0.0.1`, API keys and TLS.
- Running as a service at login: Maks starts it himself, or from his own launch agent.
- The `language` and `model` a client sends: Kesha detects the language, as the bridge did.

## Capabilities

### New Capabilities

- `local-server`: `kesha serve`, its two protocols, its limits and its log.

## Impact

- CLI: `src/serve/` (new: the server, the queue, the two adapters), `src/cli/dispatch.ts` and the command table, completions.
- Reused: `transcribeWithSegments` in `src/transcribe.ts:155`, the Engine spawn and its abort in `src/engine.ts`.
- `scripts/orca-bridge.ts` and its test, if #1812 merged, give way to `kesha serve`; `docs/orca.md` points at it.
- Docs: `docs/serve.md` (new: Orca and Claude Code setup), README, CHANGELOG.
- No Engine change and no new Error code.
