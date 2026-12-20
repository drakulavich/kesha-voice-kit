## MODIFIED Requirements

### Requirement: `kesha install --gigaam` installs GigaAM Multilingual v2

`kesha install --gigaam` SHALL download the GigaAM Multilingual v2 model and the VAD model into the Model cache on Linux, Windows and darwin-arm64, every file checked against its Pinned hash. Each platform gets only the files its Engine loads. No other command downloads the model.

#### Scenario: Ira installs GigaAM on Linux

- WHEN Ira runs `kesha install --gigaam`
- THEN every GigaAM file is in the Model cache under `models/gigaam-multilingual-v2/` with its Pinned hash verified
- AND the VAD model is installed, as by `kesha install --vad`
- AND `kesha status` lists GigaAM as installed

#### Scenario: Maks looks at the size first

- WHEN Maks runs `kesha install --plan --gigaam` on Linux
- THEN the plan lists GigaAM, about 804 MB, and VAD, about 2.3 MB, and downloads nothing

#### Scenario: Maks tries it on a Mac

- WHEN Maks runs `kesha install --gigaam` on an Apple Silicon Mac
- THEN the Core ML encoder, its language table, the preprocessor, the decoder, the joint and the vocabulary are in the Model cache under `models/gigaam-multilingual-v2/`, each with its Pinned hash verified
- AND the ONNX encoder is not downloaded
- AND the VAD model is installed and `kesha status` lists GigaAM as installed

#### Scenario: Maks looks at the size on a Mac

- WHEN Maks runs `kesha install --plan --gigaam` on an Apple Silicon Mac
- THEN the plan lists GigaAM, about 786 MB, and VAD, about 2.3 MB, and downloads nothing

#### Scenario: An Intel Mac

- WHEN Maks runs `kesha install --gigaam` on an Intel Mac
- THEN the error code is `E_UNSUPPORTED_PLATFORM`, as for every install there, and nothing is downloaded

#### Scenario: An Engine that does not know GigaAM

- WHEN Ira runs `kesha install --gigaam --engine-version 2.10.0`
- THEN the install fails before any model download and says that this Engine has no GigaAM

#### Scenario: The download is interrupted

- GIVEN the connection drops before every file of GigaAM and VAD is in place
- WHEN Maks runs `kesha note.ogg` afterwards
- THEN the Transcription runs on Parakeet, as without GigaAM

> *Technical Note — `GIGAAM_FILES` in `rust/src/models/manifest.rs`, one list per build; `gigaam`
> and `gigaamCoreml` in `model-plan.json`; CLI side `src/cli/install.ts`, `src/install-plan.ts`,
> `src/engine-install.ts`. The files and where they come from: design.md D4 of gigaam-on-coreml.*

## ADDED Requirements

### Requirement: The darwin-arm64 Engine needs macOS 15

`kesha install` SHALL refuse a Mac whose macOS is older than 15 with `E_UNSUPPORTED_PLATFORM`, before anything is downloaded, and name macOS 15 in the message. An Engine that is already installed there is left in place.

#### Scenario: Maks installs on macOS 15

- GIVEN an Apple Silicon Mac on macOS 15
- WHEN Maks runs `kesha install`
- THEN the Engine is downloaded and `kesha status` reports it

#### Scenario: Maks installs on macOS 14

- GIVEN an Apple Silicon Mac on macOS 14 with Engine 2.10.0 installed
- WHEN Maks runs `kesha install`
- THEN the error code is `E_UNSUPPORTED_PLATFORM` and the message says the Engine needs macOS 15
- AND nothing is downloaded, the process exits 1, and `kesha note.ogg` still runs on the installed Engine
- AND `kesha install --plan` still prints its plan, since it downloads nothing

> *Technical Note — `assertPlatformCanInstall` in `src/engine-install.ts`; the build's floor is
> `MACOSX_DEPLOYMENT_TARGET` in `release.yml`. Why 15: design.md D5 of gigaam-on-coreml.*
