Tracking issue: #1811
Consult: c-ecbdb5905fa4

## Why

Orca dictates through an OpenAI-compatible HTTP server, and Kesha has only a CLI and an MCP server over stdio, so Orca cannot use it. [#1812](https://github.com/drakulavich/kesha-voice-kit/pull/1812) showed it working: a 45-line bridge that runs `kesha --json` on Orca's upload returned the Russian text. `kesha serve` gives any client of OpenAI's transcription endpoint Kesha's routing without its own bridge, and is the core Claude Code's `/voice` adapter (#1818) builds on.

## What Changes

- `kesha serve [--port <n>]` listens on `127.0.0.1` (default port 9950) until stopped.
- `POST /v1/audio/transcriptions` takes OpenAI's multipart upload and answers `{"text": …}`.
- It runs the usual Transcription with Language detection (audio), so the model is picked as for `kesha <file>`. A line on stderr per request names the model, the reason, the language and the times.
- One Transcription runs at a time; the others wait in order. Requests from web pages, unknown `Host` names and uploads over 25 MB are refused, and a client that disconnects stops its Engine.

## Non-goals

- Claude Code's `voice_stream` WebSocket: #1818, once its protocol is captured.
- A resident Engine: each request starts its own Engine subprocess, as the CLI and MCP do.
- Other OpenAI endpoints (`/v1/audio/speech`, `/v1/models`, translations) and `response_format` values other than `json`.
- Listening on another interface than `127.0.0.1`, API keys and TLS.
- Running as a service at login: Maks starts it himself, or from his own launch agent.
- The `language` and `model` a client sends: Kesha detects the language, as the bridge did.

## Capabilities

### New Capabilities

- `local-server`: `kesha serve`, its OpenAI endpoint, its limits and its log.

## Impact

- CLI: `src/serve/` (new: the server, the queue, the OpenAI adapter), `src/cli/dispatch.ts` and the command table, completions.
- Reused: `transcribeWithSegments` in `src/transcribe.ts:155`, the Engine spawn and its abort in `src/engine.ts`.
- `scripts/orca-bridge.ts` and its test, if #1812 merged, give way to `kesha serve`; `docs/orca.md` points at it.
- Docs: `docs/serve.md` (new: Orca setup), README, CHANGELOG.
- No Engine change and no new Error code.
