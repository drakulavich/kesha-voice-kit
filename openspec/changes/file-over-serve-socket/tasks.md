## 1. Preparation

- [ ] 1.1 `refactor:` one function in `src/engine.ts` runs `transcribe` for both `transcribeEngine` and `transcribeEngineWithSegments`; `ResidentEngine.transcribe` takes the argv and returns the warnings themselves instead of their count. Only the test that asserts the count changes, to the warnings of an answer without any and of one with one

## 2. Server

- [ ] 2.1 `identity` in `/api/ps`; `POST /api/transcribe` on the socket: busy check, 2 MB limit, the shared upload path, the `serve: file` log line
- [ ] 2.2 `askServer` gives up after 1 s; `kesha install` posts `/api/stop` through it when it is done

## 3. CLI

- [ ] 3.1 `kesha <file>` tries the server and else runs its own Engine; `--no-server`, `--speakers`, debug and the 2 MB limit
- [ ] 3.2 `--no-server` in the completions, the man page, `docs/serve.md`, README and CHANGELOG

## 4. Definition of Done

What each prints today is in brackets, measured on Work Mac New with 2.13.0-beta.1.

- [ ] 4.1 `kesha --no-server benchmark-en/01-check-email.ogg` prints the text (`unknown option --no-server`, exit 2)
- [ ] 4.2 With a warm `kesha serve` on Work Mac New, the median of five `kesha <file>` runs is at most 300 ms for `en` (403 ms) and 450 ms for `ru` (558 ms)
- [ ] 4.3 On Work Mac New, stdout and the exit code of the real-Engine rows of design Examples equal their `--no-server` runs, `sttTimeMs` aside
- [ ] 4.4 The other rows of design Examples pass in `tests/integration/` on the fake Engine of `tests/helpers/loop-engine.ts`
- [ ] 4.5 Those tests go red under `just mutate` of each: the busy check, the identity check on each side, the 1 s deadline of `askServer`, the size limit on each side, the fall back after a failed answer, the stop in `kesha install`
- [ ] 4.6 `bunx openspec validate file-over-serve-socket --strict` passes, and the spec is synced and archived
