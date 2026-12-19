Tracking issue: #1762
Consult: c-4e49f0e60428

## Why

Parakeet makes 4.59% word errors on Russian FLEURS; GigaAM Multilingual v2 makes 3.07%, a third fewer. It also transcribes 11 languages Parakeet lacks, from Belarusian to Kazakh, which Kesha today can only warn about. On Russian tech podcasts it makes 8 to 23% fewer errors without a language hint, and finds English terms about as often. It ships as int8 ONNX (804 MB), so on Linux and Windows it runs on the runtime the Engine already has ([measurements](https://github.com/drakulavich/kesha-voice-kit/issues/1762#issuecomment-7867669014)).

It cannot replace Parakeet: it lacks 15 of Parakeet's languages, Ukrainian among them, and is 9% worse on English. The maintainer decided on 2026-12-19 to add it next to Parakeet for Russian and the new languages, on Linux and Windows first. The Mac follows as its own change, on Core ML.

## What Changes

- `kesha install --gigaam` installs GigaAM Multilingual v2 (int8, ~804 MB, pinned hashes) and the VAD model on Linux and Windows. Nothing downloads it implicitly.
- With it installed, speech in Russian and in Belarusian, Kazakh, Kyrgyz, Uzbek, Tajik, Azerbaijani, Georgian, Armenian, Bashkir, Tatar and Turkmen goes to GigaAM. Everything else stays where it was.
- Audio over 30 s on GigaAM always goes through VAD, because the model loses words on long passes.
- `--asr parakeet` keeps a file on Parakeet.
- The unsupported-language warning names `kesha install --gigaam` for a language only GigaAM has.
- On a Mac nothing changes: `kesha install --gigaam` says that GigaAM is for Linux and Windows.
- `install({ gigaam: true })` in the Core API.

## Non-goals

- `--asr gigaam`: the language picks the model.
- Replacing Parakeet, or sending English to GigaAM by default.
- GigaAM on a Mac. It is the next change and runs on Core ML, not on ONNX Runtime.
- Telling Russian from Belarusian better (#1769).
- GigaAM v4, the fp32 files, CUDA.
- Live dictation (`kesha record --live`) on GigaAM.
- A persistent choice of model in a config file or an environment variable.

## Capabilities

### Modified Capabilities

- `transcription`: routing by language, long audio on GigaAM, the warning's hint.
- `installation`: `kesha install --gigaam`.

## Impact

- Engine: `rust/src/backend/gigaam.rs` (new), `rust/src/backend/mod.rs`, `rust/src/transcribe/mod.rs`, `rust/src/cli/{args,transcribe,install}.rs`, `rust/src/models/{manifest,download,paths}.rs`, `rust/src/capabilities.rs`, `rust/src/protocol/{describe,events}.rs`.
- CLI: `src/asr-routing.ts`, `src/transcribe.ts`, `src/engine/events.ts`, `src/cli/{main,install}.ts`, `src/install-plan.ts`, `src/cache-layout.ts`, `src/doctor.ts`, `src/lib.ts`, `model-plan.json`.
- Docs: README, `docs/languages.md`, `docs/stt.md`, `docs/api.md`, NOTICES, the Backend entry of the glossary and of the decision log.
- Hugging Face: a copy of the pinned files in `drakulavich/gigaam-multilingual-v2-onnx`, with GigaAM's MIT license.
