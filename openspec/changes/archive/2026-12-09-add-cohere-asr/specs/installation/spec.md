## ADDED Requirements

### Requirement: `kesha install --cohere` installs Cohere Transcribe 2.0 Nano on darwin-arm64

`kesha install --cohere` SHALL download the Cohere Transcribe 2.0 Nano Core ML model (INT8 encoder, FP16 decoder, vocabulary) into the Model cache, every file checked against its Pinned hash, and SHALL refuse on any platform other than darwin-arm64 before downloading anything. No other command downloads it.

#### Scenario: Maks installs Cohere

- GIVEN Maks has the darwin Engine installed on an Apple Silicon Mac
- WHEN Maks runs `kesha install --cohere`
- THEN every Cohere model file is in the Model cache under `models/cohere-transcribe-2.0-nano/` with its Pinned hash verified
- AND `kesha install --plan --cohere` lists the Cohere bundle with its size

#### Scenario: Ira asks for Cohere on Linux

- GIVEN Ira runs on Linux x64
- WHEN Ira runs `kesha install --cohere`
- THEN the error code is `E_UNSUPPORTED_PLATFORM` and nothing is downloaded
- AND the process exits 1

> *Technical Note — `COHERE_FILES` in `rust/src/models/manifest.rs`,
> `download_cohere` in `rust/src/models/download.rs`, `cohere_model_dir` in
> `rust/src/models/paths.rs`; CLI side `src/cli/install.ts`,
> `src/install-plan.ts`, `src/engine-install.ts`.*
