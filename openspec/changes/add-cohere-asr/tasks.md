## 1. Binding

- [ ] 1.1 fluidaudio-rs fork: FluidAudio 0.18.6, `init_cohere` / `transcribe_cohere_file` / `transcribe_cohere_samples`
- [ ] 1.2 `rust/Cargo.toml` pins the fork's new rev

## 2. Install

- [ ] 2.1 `COHERE_FILES`, `download_cohere`, `cohere_model_dir`, Engine `install --cohere`
- [ ] 2.2 `kesha install --cohere`, `--plan`, darwin-arm64 refusal

## 3. Engine

- [ ] 3.1 `--asr` / `--lang` on `transcribe`, published in `describe`
- [ ] 3.2 `CohereBackend` behind `TranscribeBackend`, plain, chunked and VAD paths

## 4. CLI

- [ ] 4.1 `resolveAsrModel` and the pre-detection in `transcribeWithSegments`
- [ ] 4.2 `--asr` flag, usage errors, completions and man page
- [ ] 4.3 unsupported-language warning knows Cohere's languages and names `kesha install --cohere`
- [ ] 4.4 README and `docs/languages.md`

## 5. Definition of Done

- [ ] 5.1 `openspec validate add-cohere-asr --strict` passes
- [ ] 5.2 `bun test tests/unit/asr-routing.test.ts` passes: every row of the routing table in design.md, including the usage errors
- [ ] 5.3 `cd rust && cargo test --features coreml cohere` passes
- [ ] 5.4 On an Apple Silicon Mac with `kesha install --cohere`: `kesha ja.wav` prints Japanese script, `kesha ru.ogg` prints Russian, `kesha --asr cohere --lang ru ru.ogg` exits 2
- [ ] 5.5 `bun run lint` and CI green
