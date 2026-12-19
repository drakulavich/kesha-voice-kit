## ADDED Requirements

### Requirement: `kesha install --gigaam` installs GigaAM Multilingual v2

`kesha install --gigaam` SHALL download the GigaAM Multilingual v2 model and the VAD model into the Model cache on Linux and Windows, every file checked against its Pinned hash. On macOS it SHALL fail before any download. No other command downloads the model.

#### Scenario: Ira installs GigaAM on Linux

- WHEN Ira runs `kesha install --gigaam`
- THEN every GigaAM file is in the Model cache under `models/gigaam-multilingual-v2/` with its Pinned hash verified
- AND the VAD model is installed, as by `kesha install --vad`
- AND `kesha status` lists GigaAM as installed

#### Scenario: Maks looks at the size first

- WHEN Maks runs `kesha install --plan --gigaam`
- THEN the plan lists GigaAM, about 804 MB, and VAD, about 2.3 MB, and downloads nothing

#### Scenario: Maks tries it on a Mac

- WHEN Maks runs `kesha install --gigaam` on macOS
- THEN the error code is `E_UNSUPPORTED_PLATFORM` and the message says GigaAM is for Linux and Windows
- AND nothing is downloaded and the process exits 1

#### Scenario: An Engine that does not know GigaAM

- WHEN Ira runs `kesha install --gigaam --engine-version 2.10.0`
- THEN the install fails before any model download and says that this Engine has no GigaAM

#### Scenario: The download is interrupted

- GIVEN the connection drops before every file of GigaAM and VAD is in place
- WHEN Maks runs `kesha note.ogg` afterwards
- THEN the Transcription runs on Parakeet, as without GigaAM

> *Technical Note — `GIGAAM_FILES` in `rust/src/models/manifest.rs`, `gigaam` in
> `model-plan.json`; CLI side `src/cli/install.ts`, `src/install-plan.ts`,
> `src/engine-install.ts`.*
