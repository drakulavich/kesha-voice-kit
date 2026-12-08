## 1. Engine

- [ ] 1.1 `kesha-engine models --json`: every `ModelKind` the build has, from `is_cached_in`; FluidAudio Kokoro missing languages; `models` feature in `describe`

## 2. CLI

- [ ] 2.1 `status --check`, `status`, `doctor` and `install --plan` read `models --json` when the Engine has `models`
- [ ] 2.2 `FLUID_ASR_REQUIRED`, `KOKORO_ANE_EN_REQUIRED`, `KOKORO_G2P_REQUIRED` and `filesCached` are reached only when no Engine answers

## 3. Definition of Done

- [ ] 3.1 `openspec validate model-state-from-engine --strict` passes
- [ ] 3.2 `bun test tests/unit/install-plan.test.ts -t "Engine model state"` passes: with a fake `models --json`, a component the Engine calls installed is `cached` though a file's size differs from `model-plan.json`, and one it calls missing is a download though every file exists
- [ ] 3.3 `cd rust && cargo nextest run models_json` passes in CI: an empty cache reports every kind not installed, a staged one installed
- [ ] 3.4 `bun test tests/unit/status.test.ts -t "Engine model state"` passes both ways: a fake Engine whose `models --json` says ASR is missing makes `status --check` fail though every file `FLUID_ASR_REQUIRED` lists exists, and one that says installed makes it pass though those files are absent
- [ ] 3.5 `bun run check:fast` and CI green
