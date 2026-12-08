## Why

Parakeet TDT 0.6B v3 transcribes 25 European languages. Speech in Arabic, Chinese, Japanese, Korean or Vietnamese comes out as unreliable text, and since #1463 Kesha only warns about it (`unsupportedAudioLanguageWarning`, `src/language-routing.ts`).

FluidAudio 0.18.6 (2026-12-08, FluidInference/FluidAudio#1234) ships Cohere Transcribe 2.0 Nano for Core ML: 456 M parameters, 14 languages, about 505 MB on disk in its INT8 build, 80 MB peak memory on the Neural Engine. Five of its languages are exactly the ones Parakeet lacks (ar, ja, ko, vi, zh). Nine more it shares with Parakeet (de, el, en, es, fr, it, nl, pl, pt); on LibriSpeech test-clean it scores 1.77% WER against Parakeet's 1.69% (NVIDIA's own figure), so neither is the obvious default there.

## What Changes

- A second ASR model on darwin-arm64: Cohere Transcribe 2.0 Nano, through FluidAudio 0.18.6 (fork `drakulavich/fluidaudio-rs`, bumped from FluidAudio 0.18.0, with a new Cohere binding).
- `kesha install --cohere` installs it (~530 MB, pinned hashes, darwin-arm64 only). Nothing downloads it implicitly.
- Each Transcription picks its model by language, when Cohere is installed:
  - Arabic, Chinese, Japanese, Korean and Vietnamese go to Cohere.
  - The nine shared languages stay on Parakeet unless the user passes `--asr cohere`.
  - Every other language, and audio whose language is unknown, stays on Parakeet.
- The language comes from `--lang` when given, otherwise from Audio language detection run before the Transcription (VoxLingua107, first 10 s; already installed by default), and only when it is at least 0.8 confident.
- New CLI flag `--asr <parakeet|cohere>` forces the model and skips the pre-detection. New Engine flags on `transcribe`: `--asr <parakeet|cohere>` and `--lang <code>` (passed to Cohere; omitted, Cohere detects the language itself).
- The unsupported-language warning no longer fires for a Cohere language when Cohere ran.

## Non-goals

- Cohere on Linux or Windows. Only a Core ML build exists, so the portable Profile keeps Parakeet only.
- Word timings from Cohere. The model has an alignment head but FluidAudio does not expose it yet (FluidInference/FluidAudio#1237); `--timestamps` gives Segment timings from VAD windows, as Parakeet's VAD path does.
- A persistent per-language model choice (a config file or environment variable). `--asr` is per call.
- The full Cohere Transcribe 2.0 model (2.15 B parameters, 4.2 GB memory) and the f16 Nano build.
- Russian or Ukrainian on Cohere: the model does not support them.
- Streaming (`kesha record`) on Cohere.

## Capabilities

### Modified Capabilities

- `transcription`: model routing by language, `--asr`, Cohere's languages.
- `installation`: `kesha install --cohere`.

## Impact

- Engine: `rust/src/backend/cohere.rs` (new), `rust/src/backend/mod.rs`, `rust/src/transcribe/{mod,options}.rs`, `rust/src/cli/{args,transcribe,install}.rs`, `rust/src/models/{manifest,download,paths}.rs`, `rust/src/protocol/describe.rs`; `fluidaudio-rs` rev bump in `rust/Cargo.toml`.
- CLI: `src/asr-routing.ts` (new), `src/transcribe.ts`, `src/engine.ts`, `src/cli/main.ts`, `src/cli/install.ts`, `src/install-plan.ts`, `src/engine-install.ts`, `src/language-routing.ts`; shell completions and man page.
- Docs: README, `docs/languages.md`.
