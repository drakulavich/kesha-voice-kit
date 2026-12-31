## 1. Engine

- [x] 1.1 `backend/resident.rs` names its filled slots in the order of design Data; `transcribe_loop.rs` puts them on every answer as `loaded`
- [x] 1.2 The Engine rows of design Examples in `rust/tests/transcribe_stdin_loop.rs`, the refusals in the existing malformed-line test and the panic in the existing unit test of `transcribe_loop.rs`

## 2. CLI

- [x] 2.1 `src/serve/resident.ts` takes the models from `loaded`, on a failed answer too, and from `asr` when the field is absent
- [x] 2.2 The three CLI rows of design Examples in `tests/integration/serve-keep-alive.test.ts`, with `loaded` added to the fake Engine of `tests/helpers/loop-engine.ts`

## 3. Definition of Done

What each prints today is in brackets, measured on the workstation with an Engine built from b2d6bdcd.

- [x] 3.1 On the workstation, `printf '%s\n' 'not json' | kesha-engine transcribe --stdin-loop` prints a line with `"loaded":[]` (no such field)
- [x] 3.2 Loops A and B pass on the workstation (Core ML) and in Linux CI (ONNX), through `cargo nextest run`
- [x] 3.3 With `kesha serve` running on the new Engine, after an upload of the first 1.2 s of `benchmark/01-poverkhnost-luny.ogg`, `kesha ps` prints `parakeet, gigaam, lang-id` (`gigaam, lang-id`)
- [x] 3.4 The three CLI rows pass, and the table test goes red under `just mutate` of each: `loaded` added to the old list instead of replacing it, `loaded` ignored on a failed answer, the fallback to `asr` removed
- [x] 3.5 Loops A and B go red under `just mutate` of each: Parakeet's slot left out, the lang-id slot left out
- [x] 3.6 `bunx openspec validate loop-held-models --strict` passes, and the spec is synced and archived
