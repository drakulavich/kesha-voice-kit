Tracking issue: #1772
Consult: c-dab927797ebb

## Why

GigaAM Multilingual v2 makes a third fewer word errors on Russian than Parakeet and transcribes eleven languages Parakeet lacks, but `kesha install --gigaam` refuses a Mac: #1771 shipped it for Linux and Windows only, because the maintainer wants Core ML on a Mac, not ONNX Runtime on its CPU.

A prototype on a real Mac (Apple M5 Max, macOS 27.3, 2026-12-20) settled how. With the encoder of [ilsvls/gigaam-multilingual-v2-int8-coreml](https://huggingface.co/ilsvls/gigaam-multilingual-v2-int8-coreml) on the CPU and GPU, and the preprocessor, decoder and joint from our ONNX files, recognition is 2.4 to 2.8 times faster than all-ONNX and makes the same number of word errors: 51 of 1,883 words on 97 Russian FLEURS clips, both ways. One short clip, process start and model load included, takes 0.47 s against 1.53 s. On the whole FLEURS test splits in CI the word error rates are 3.07% against 3.11% (Russian), 4.29% against 4.26% (Belarusian) and 4.54% against 4.51% (Kazakh). The measurements: [CI](https://github.com/drakulavich/kesha-voice-kit/issues/1772#issuecomment-7874372620), [a real Mac](https://github.com/drakulavich/kesha-voice-kit/issues/1772#issuecomment-7875235585).

## What Changes

- `kesha install --gigaam` works on an Apple Silicon Mac: it installs the Core ML encoder, the four small files the other platforms already use, and the VAD model, about 790 MB in all. The ONNX encoder is never downloaded there.
- With it installed, a Mac sends Russian and the eleven other GigaAM languages to GigaAM, as Linux and Windows do. Cohere keeps its five languages; the two groups do not overlap.
- **BREAKING** The Mac Engine needs macOS 15. `kesha install` on macOS 14 refuses before any download and names macOS 15; an Engine already installed there keeps working.
- A CLI older than 2.11 that drives the new Mac Engine with GigaAM installed fails on those languages with `E_INTERNAL`; updating the CLI ends it. On Linux and Windows an older CLI stays on Parakeet, as today.
- A stretch of speech with no pause longer than 30 s is cut into equal parts of at most 30 s, on every platform. Today it goes to the model whole, which the Core ML encoder cannot take and where the ONNX one loses words.
- With `--speakers`, a file stays on the model it would get without GigaAM.

## Non-goals

- The Neural Engine. On it the text differs from ONNX's on a quarter of the clips, and long clips are slower than on the GPU.
- The decoder, the joint or the preprocessor on Core ML. They take 4 to 25 ms of a clip.
- Our own conversion of the model.
- Speaker labels on GigaAM (`--speakers`).
- Live dictation (`kesha record --live`) on GigaAM, `--asr gigaam`, GigaAM v4: non-goals of #1771, unchanged.
- An Intel Mac. No Engine is published for it.

## Capabilities

### Modified Capabilities

- `transcription`: GigaAM routing covers darwin-arm64; the piece of speech longer than 30 s; `--speakers`.
- `installation`: `kesha install --gigaam` on a Mac; the macOS 15 floor.

## Impact

- Engine: `rust/src/backend/gigaam.rs` (the encoder behind the two builds), a new `rust/src/backend/coreml.rs` (the Core ML calls), `rust/src/backend/{mod,onnx}.rs`, `rust/src/transcribe/mod.rs`, `rust/src/cli/{args,transcribe,install}.rs`, `rust/src/models/{manifest,download,paths}.rs`, `rust/src/capabilities.rs`, `rust/src/protocol/describe.rs`, `rust/Cargo.toml` (`objc2-core-ml`), `rust/build.rs`.
- CLI: `src/transcribe.ts`, `src/engine-install.ts`, `src/install-plan.ts`, `src/cli/install.ts`, `src/cache-layout.ts`, `src/doctor.ts`, `src/status.ts`, `model-plan.json`.
- Build: `MACOSX_DEPLOYMENT_TARGET` 14.0 to 15.0 in `release.yml`, `ci.yml`, `main.yml`, `cache-seed.yml` and `flake.nix`; the comments in `rust/Cargo.toml`, `rust/build.rs` and `justfile`.
- Docs: README, `docs/languages.md`, `docs/stt.md`, `docs/api.md`, `docs/errors.md`, NOTICES, CHANGELOG, the glossary's Backend entry.
- Hugging Face: a new repository `drakulavich/gigaam-multilingual-v2-coreml` with the compiled encoder, the language table and both MIT license texts. It is published only on the maintainer's word.
