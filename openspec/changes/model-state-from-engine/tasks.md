## 1. Engine

- [x] 1.1 `kesha-engine models --json`: every `model-plan.json` key the build uses, each from the manifest the Engine loads it from, voice packs per language; `models` feature in `describe`; a Rust test that its keys equal the build's keys in `model-plan.json`

## 2. CLI

- [x] 2.1 `status --check`, `doctor` (`collectOptionalComponents` and `collectTts`) and `install --plan` read `models --json` when the Engine has `models`
- [x] 2.2 `FLUID_ASR_REQUIRED`, `KOKORO_ANE_EN_REQUIRED`, `KOKORO_G2P_REQUIRED` and `filesCached` are reached only when no Engine advertises `models`

## 3. Definition of Done

- [x] 3.1 `openspec validate model-state-from-engine --strict` passes
- [x] 3.2 `bun test tests/unit/install-plan.test.ts -t "Engine model state"` passes: with a fake `models --json`, a component the Engine calls installed is `cached` though a file's size differs from `model-plan.json`, and one it calls missing is a download though every file exists
- [x] 3.3 `cd rust && cargo nextest run models_json` passes in CI: an empty cache reports every kind not installed, a staged one installed
- [x] 3.4 `bun test tests/unit/status.test.ts -t "Engine model state"` passes both ways: a fake Engine whose `models --json` says ASR is missing makes `status --check` fail though every file `FLUID_ASR_REQUIRED` lists exists, and one that says installed makes it pass though those files are absent
- [ ] 3.5 `bun run check:fast` and CI green
