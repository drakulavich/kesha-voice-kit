## 1. The capture

- [ ] 1.1 `scripts/voice-stream-proxy.ts` relays one session to Anthropic and logs the upgrade and each frame with no token and no audio bytes; tests prove both by mutation
- [ ] 1.2 One `/voice` session recorded through it, its `TranscriptText` replaced by the text of a FLEURS sentence, saved as `tests/fixtures/voice-stream/claude-code-<version>.jsonl`; each *unconfirmed* item of design.md settled from it

## 2. The adapter

- [ ] 2.1 The WebSocket upgrade, the buffer, `CloseStream`, `TranscriptText`, `TranscriptEndpoint` and `TranscriptError` on kesha serve's core

## 3. Docs

- [ ] 3.1 `docs/serve.md` with the Claude Code setup, CHANGELOG

## 4. Latency

- [ ] 4.1 `scripts/serve-latency.ts` prints `ws` rows: from `CloseStream` to `TranscriptEndpoint` for 10 s and 60 s on Core ML, set against the endpoint window the capture measured, in design.md D5

## 5. Definition of Done

What each command prints today is in brackets.

- [ ] 5.1 `ls tests/fixtures/voice-stream/claude-code-*.jsonl` names one file, and `grep -ciE 'bearer|sk-ant' tests/fixtures/voice-stream/*.jsonl` prints `0` (`No such file or directory`)
- [ ] 5.2 `bun test ./tests/integration/serve-voice-stream.test.ts` replays the fixture: every row of design.md's Examples passes, and it goes red when the Origin check, the 25 MiB limit, the queue or the buffer-until-`CloseStream` is changed (`Test filter "./tests/integration/serve-voice-stream.test.ts" had no matches`)
- [ ] 5.3 `bun scripts/serve-latency.ts tests/fixtures/benchmark-en --runs 1` prints rows whose first column ends in `ws` (only `10 s` and `60 s` rows for HTTP)
- [ ] 5.4 Claude Code started with `VOICE_STREAM_BASE_URL` at `kesha serve` puts dictated text into its prompt
- [ ] 5.5 `bunx openspec validate kesha-serve-voice-stream --strict` passes, and the change is synced and archived
