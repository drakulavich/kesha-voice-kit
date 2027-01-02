## 1. The change

- [x] 1.1 The CLI sends files up to 128 MB, and the request has no time limit
- [x] 1.2 An upload whose turn comes while a file runs uses the second Engine; it stops when no upload is left; `/api/stop` stops both
- [x] 1.3 `docs/serve.md`, `docs/product-positioning.md`, CHANGELOG

## 2. Definition of Done

What each gives today, before the change, is in brackets.

- [x] 2.1 The rows of design Examples pass in `tests/integration/serve-file.test.ts` on the fake Engine (today an own Engine answers the 2,097,153-byte WAV, and the suite asserts that)
- [x] 2.2 Those tests go red under `just mutate` of each: the choice of the second Engine, that choice made only once the file's body has arrived, its stop when no upload is left, its stop by `/api/stop`, the size check
- [x] 2.3 A probe with an answer after 330 s: `askServer` returns it
- [x] 2.4 With a warm `kesha serve` on the workstation, `kesha` on a 60 s 48 kHz WAV leaves a `serve: file` line, and its median of five runs is within 0.1 s of the same audio at 16 kHz (1.31 s against 0.70 s, no line)
- [x] 2.5 `grep -rn "2 MB" docs/serve.md docs/product-positioning.md openspec/specs/local-server/spec.md` finds nothing (three lines)
- [x] 2.6 `bunx openspec validate serve-any-length --strict` passes, and the spec is synced and archived
