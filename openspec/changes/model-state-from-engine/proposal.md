## Why

`kesha status --check`, `kesha doctor` and `kesha install --plan` decide whether a model is installed from file lists in TypeScript, while the Engine runs its own checks (`is_cached_in`, `has_manifest_layout` in `rust/src/models/paths.rs`). Two of those lists have no test that ties them to the Engine: `FLUID_ASR_REQUIRED` in `src/fluid-asr-cache.ts` ("keep in step" with the Rust list) and the ANE lists in `src/kokoro-ane.ts`. When FluidAudio renames a model file, `status` says ready and `transcribe` starts a download. `filesCached` in `src/install-plan.ts` also compares the sizes in `model-plan.json`, and the Rust manifests carry no sizes for any test to compare against.

## What Changes

- New Engine command `kesha-engine models --json` prints the install state of every component `model-plan.json` names that this build uses, keyed the same way, from the Engine's own file manifests (`ASR_FILES`, `ANE_EN_FILES`, `KOKORO_G2P_FILES`, …): `{"components":{"asr":true,"aneEn":true,"kokoroG2p":true,"aneVoices":{"en":true,"es":false},…}}`. Per-language parts (`aneVoices`, `kokoroVoices`) report each language on its own. It is advertised as the `models` feature.
- `kesha status --check`, `kesha doctor` and `kesha install --plan` read that command whenever the Engine advertises `models`.
- With no Engine, or one without `models`, they behave exactly as today: the required-file lists in `src/fluid-asr-cache.ts` and `src/kokoro-ane.ts`, and `filesCached`, are used only on that path.

## Non-goals

- Putting install state into `describe`. The CLI caches `describe` by the binary's mtime (Requirement "Capabilities JSON cache invalidates on Engine binary change"), and `kesha install --tts` changes install state without touching the binary.
- Pinning file sizes in the Rust manifests. Once the Engine decides whether a model is installed, `model-plan.json`'s sizes are used only to quote download size.
- Changing what `status` and `doctor` print, their JSON keys or exit codes.

## Capabilities

### Modified Capabilities

- `diagnostics`: model install state comes from the Engine.

## Impact

- Engine: `rust/src/cli/models.rs` (new), `rust/src/cli/mod.rs`, `rust/src/models/paths.rs` (a public state per kind, ANE per language), `rust/src/capabilities.rs`.
- CLI: `src/status.ts`, `src/doctor.ts`, `src/install-plan.ts`, `src/fluid-asr-cache.ts`, `src/kokoro-ane.ts`, `src/engine.ts`.
