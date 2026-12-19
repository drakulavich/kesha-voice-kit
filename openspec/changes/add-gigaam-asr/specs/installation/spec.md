## ADDED Requirements

### Requirement: `kesha install --gigaam` installs GigaAM Multilingual v2

`kesha install --gigaam` SHALL download the GigaAM Multilingual v2 model into the Model cache on every supported platform, every file checked against its Pinned hash. No other command downloads it.

#### Scenario: Ira installs GigaAM on Linux

- WHEN Ira runs `kesha install --gigaam`
- THEN every GigaAM file is in the Model cache under `models/gigaam-multilingual-v2/` with its Pinned hash verified
- AND `kesha status` lists GigaAM as installed

#### Scenario: Maks looks at the size first

- WHEN Maks runs `kesha install --plan --gigaam`
- THEN the plan lists GigaAM with its size, about 804 MB, and downloads nothing

#### Scenario: An Engine that does not know GigaAM

- WHEN Ira runs `kesha install --gigaam --engine-version 2.10.0`
- THEN the install fails before any model download and says that this Engine has no GigaAM

#### Scenario: The download is interrupted

- GIVEN the connection drops halfway
- WHEN Maks runs `kesha note.ogg` afterwards
- THEN the Transcription runs on Parakeet, as without GigaAM

> *Technical Note — `GIGAAM_FILES` in `rust/src/models/manifest.rs`, `gigaam` in
> `model-plan.json`; CLI side `src/cli/install.ts`, `src/install-plan.ts`,
> `src/engine-install.ts`.*
