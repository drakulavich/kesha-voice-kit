## Why

`kesha status --check`, `kesha doctor` and `kesha install --plan` decide whether a model is installed from file lists in TypeScript, while the Engine runs its own checks (`is_cached_in`, `has_manifest_layout` in `rust/src/models/paths.rs`). Two of those lists have no test that ties them to the Engine: `FLUID_ASR_REQUIRED` in `src/fluid-asr-cache.ts` ("keep in step" with the Rust list) and the ANE lists in `src/kokoro-ane.ts`. When FluidAudio renames a model file, `status` says ready and `transcribe` starts a download. `filesCached` in `src/install-plan.ts` also compares the sizes in `model-plan.json`, and the Rust manifests carry no sizes for any test to compare against.

## What Changes

- New Engine command `kesha-engine models --json` prints each model's install state from the Engine's own checks: `{"models":[{"kind":"asr","installed":true},{"kind":"kokoroAne","installed":false,"missingLanguages":["es"]},…]}`. It is advertised as the `models` feature.
- `kesha status`, `kesha doctor` and `kesha install --plan` read that command whenever an Engine answers. Their file-list checks remain only for the case where no Engine is installed.
- `src/fluid-asr-cache.ts` and `src/kokoro-ane.ts` lose their required-file lists. The no-Engine fallback asks only whether the model's directory exists and is non-empty, which is all `status` can know without an Engine.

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
