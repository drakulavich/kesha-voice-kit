## ADDED Requirements

### Requirement: Model install state comes from the Engine's own checks

When an installed Engine advertises `models`, `kesha status --check`, `kesha doctor` and `kesha install --plan` SHALL treat each model component as installed exactly when the Engine's own check before loading it would pass.

#### Scenario: Maks checks status on a working install

- GIVEN Maks's Mac where the Engine's `models --json` reports every installed model ready
- WHEN Maks runs `kesha status --check`
- THEN the check prints nothing and exits 0

#### Scenario: Maks checks status after FluidAudio renamed a file

- GIVEN Maks's Mac where the FluidAudio ASR bundle lacks a file the Engine now requires
- WHEN Maks runs `kesha status --check`
- THEN stderr carries `E_MODEL_MISSING` naming the ASR model and the check exits 1
- AND `kesha install` is the remedy it names

#### Scenario: Sona's doctor report names a missing voice pack

- GIVEN darwin-arm64 with the English ANE chain staged and no Spanish pack
- WHEN Sona runs `kesha doctor`
- THEN the FluidAudio Kokoro component names `es` as missing, as the Engine's `models --json` reported it

#### Scenario: Ira runs status with no Engine installed

- GIVEN Ira's runner with no Engine binary
- WHEN Ira runs `kesha status`
- THEN the output and exit code are the same as today's for a missing Engine

#### Scenario: Maks plans an install over a staged model

- GIVEN an Engine whose `models --json` reports the English ANE chain installed
- WHEN Maks runs `kesha install --plan --tts en`
- THEN that component is marked `cached` and adds nothing to the download total

> *Technical Note — Engine: `rust/src/cli/models.rs` over
> `rust/src/models/paths.rs::is_cached_in`; CLI readers: `src/status.ts`,
> `src/doctor.ts::collectOptionalComponents` and `src/doctor.ts::collectTts`, `src/install-plan.ts`. The command
> is separate from `describe` because `getDescribe` (`src/engine.ts`) caches by
> binary mtime.*
