## 1. Engine

- [ ] 1.1 `backend/resident.rs` names its filled slots in the order of design Data; `transcribe_loop.rs` puts them on every answer as `loaded`
- [ ] 1.2 The five Engine rows of design Examples in `rust/tests/transcribe_stdin_loop.rs`

## 2. CLI

- [ ] 2.1 `src/serve/resident.ts` takes the models from `loaded`, on a failed answer too, and from `asr` when the field is absent
- [ ] 2.2 The three CLI rows of design Examples in `tests/integration/serve-keep-alive.test.ts`, with `loaded` added to the fake Engine of `tests/helpers/loop-engine.ts`

## 3. Definition of Done

What happens today is in brackets. The commands that need an Engine with the loop were not run for this spec: none was built at hand, so their brackets are read from the code.

- [ ] 3.1 On Work Mac New, `printf '%s\n' 'not json' | kesha-engine transcribe --stdin-loop` prints a line with `"loaded":[]` (no such field)
- [ ] 3.2 The five Engine rows pass on Work Mac New (Core ML) and in Linux CI (ONNX), through `cargo nextest run`
- [ ] 3.3 With `kesha serve` running on the new Engine, after an upload of the first 1.2 s of `benchmark/01-poverkhnost-luny.ogg`, `kesha ps` prints `parakeet, gigaam, lang-id` (`gigaam, lang-id`)
- [ ] 3.4 The three CLI rows pass, and the table test goes red under `just mutate` of each: `loaded` ignored on a failed answer, the fallback to `asr` removed
- [ ] 3.5 The Engine rows go red under `just mutate` of each: Parakeet's slot left out, the lang-id slot left out
- [ ] 3.6 `bunx openspec validate loop-held-models --strict` passes, and the spec is synced and archived
