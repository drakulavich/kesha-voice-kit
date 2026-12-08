## ADDED Requirements

### Requirement: Model install state comes from the Engine's own checks

When an installed Engine advertises `models`, `kesha status`, `kesha doctor` and `kesha install --plan` SHALL report each model as installed exactly when the Engine's own check before loading it would pass, and the CLI SHALL keep no list of a model's required files.

#### Scenario: Maks checks status after FluidAudio renamed a file

- GIVEN Maks's Mac where the FluidAudio ASR bundle lacks a file the Engine now requires
- WHEN Maks runs `kesha status --check`
- THEN the ASR row reads not installed and the check exits non-zero
- AND `kesha install` is the remedy it names

#### Scenario: Sona's doctor report names a missing voice pack

- GIVEN darwin-arm64 with the English ANE chain staged and no Spanish pack
- WHEN Sona runs `kesha doctor`
- THEN the FluidAudio Kokoro component names `es` as missing, as the Engine's `models --json` reported it

#### Scenario: Ira runs status with no Engine installed

- GIVEN Ira's runner with no Engine binary
- WHEN Ira runs `kesha status`
- THEN the Engine row reads missing and each model row says only whether its directory holds files
- AND the process exits as it does today for a missing Engine

> *Technical Note — Engine: `rust/src/cli/models.rs` over
> `rust/src/models/paths.rs::is_cached_in`; CLI readers: `src/status.ts`,
> `src/doctor.ts::collectOptionalComponents`, `src/install-plan.ts`. The command
> is separate from `describe` because `getDescribe` (`src/engine.ts`) caches by
> binary mtime.*
