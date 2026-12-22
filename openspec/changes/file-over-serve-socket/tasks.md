## 1. Preparation

- [ ] 1.1 `refactor:` one function in `src/engine.ts` runs `transcribe` for `transcribeEngine` and `transcribeEngineWithSegments`; `ResidentEngine.transcribe` takes the argv and returns the warnings instead of their count, and only the test of that count changes; the fake Engine of `tests/helpers/loop-engine.ts` answers `--json`, warnings and its flags alike in the loop and cold

## 2. The change

- [ ] 2.1 `POST /api/transcribe` on the socket: 409 when busy or not the same, the shared upload path, the `serve: file` log line
- [ ] 2.2 `kesha <file>` tries the server and else runs its own Engine; `--no-server`
- [ ] 2.3 `kesha install` stops the Resident Engine
- [ ] 2.4 Completions, the man page, `docs/serve.md`, README, CHANGELOG

## 3. Definition of Done

What each prints today is in brackets, measured on Work Mac New with 2.13.0-beta.1.

- [ ] 3.1 `kesha --no-server benchmark-en/01-check-email.ogg` prints the text (`unknown option --no-server`, exit 2)
- [ ] 3.2 With a warm `kesha serve` on Work Mac New, the median of five `kesha <file>` runs is at most 300 ms for `en` (403 ms) and 450 ms for `ru` (558 ms), with the text of `--no-server`
- [ ] 3.3 The rows of design Examples pass in `tests/integration/` on the fake Engine of `tests/helpers/loop-engine.ts`
- [ ] 3.4 Those tests go red under `just mutate` of each: the busy check, the identity check, the fall back after a failed answer
- [ ] 3.5 `bunx openspec validate file-over-serve-socket --strict` passes, and the spec is synced and archived
