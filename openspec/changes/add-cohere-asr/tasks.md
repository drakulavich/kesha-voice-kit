## 1. Binding

- [x] 1.1 fluidaudio-rs fork: FluidAudio 0.18.6, `init_cohere` / `transcribe_cohere_file` / `transcribe_cohere_samples`
- [x] 1.2 `rust/Cargo.toml` pins the fork's new rev

## 2. Install

- [x] 2.1 `COHERE_FILES`, `download_cohere`, `cohere_model_dir`, Engine `install --cohere`
- [x] 2.2 `kesha install --cohere`, `--plan`, darwin-arm64 refusal

## 3. Engine

- [x] 3.1 `--asr` / `--lang` on `transcribe`, published in `describe`
- [x] 3.2 `CohereBackend` behind `TranscribeBackend`, plain, chunked and VAD paths

## 4. CLI

- [x] 4.1 `resolveAsrModel` and the pre-detection in `transcribeWithSegments`
- [x] 4.2 `--asr` flag, usage errors, completions and man page
- [x] 4.3 unsupported-language warning knows Cohere's languages and names `kesha install --cohere`
- [x] 4.4 README and `docs/languages.md`

## 5. Definition of Done

- [x] 5.1 `openspec validate add-cohere-asr --strict` passes
- [x] 5.2 `bun test tests/unit/asr-routing.test.ts` passes: every row of the routing table in design.md, including the usage errors
- [ ] 5.3 CI `coreml-regression` passes `cohere_transcribes_japanese_after_install_cohere` (rust/tests/cohere_e2e.rs): `install --cohere`, then a Japanese clip transcribed with and without `--lang ja`
- [x] 5.4 `bun test ./tests/unit/cli.test.ts -t asr` passes: `--asr cohere --lang ru` is a usage error before the Engine runs
- [ ] 5.5 `bun run lint` and CI green

## 6. Routing in the Engine

- [ ] 6.1 `kesha-engine transcribe --asr auto` (the default) routes by `--lang` or its own lang-id and writes the `asr` event; table tests for `route`
- [ ] 6.2 The CLI drops its pre-detection and reads the `asr` event; `src/asr-routing.ts` keeps only `asrFlagError` and the warning
