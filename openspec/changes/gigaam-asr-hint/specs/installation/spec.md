## ADDED Requirements

### Requirement: Installing GigaAM ends with how to skip language detection

A successful `kesha install --gigaam` SHALL end with one line on stderr: `If you only speak GigaAM's languages (Russian and 11 more), set KESHA_ASR=gigaam to skip language detection; speech in other languages then comes out unreliable.` An install without `--gigaam`, a failed one and `--plan` SHALL not print it, nor one with `--quiet`. Kesha never sets the variable itself.

#### Scenario: Maks installs GigaAM

- WHEN Maks runs `kesha install --gigaam` and it succeeds
- THEN the last line on stderr is `If you only speak GigaAM's languages (Russian and 11 more), set KESHA_ASR=gigaam to skip language detection; speech in other languages then comes out unreliable.`
- AND `KESHA_ASR` is set nowhere: the next Transcription is routed by language

#### Scenario: Ira installs without GigaAM

- WHEN Ira runs `kesha install`
- THEN nothing in the output names `KESHA_ASR`

#### Scenario: Ira installs GigaAM quietly

- WHEN Ira runs `kesha --quiet install --gigaam` and it succeeds
- THEN nothing in the output names `KESHA_ASR`

#### Scenario: The GigaAM download fails

- WHEN `kesha install --gigaam` fails
- THEN the output has the error and does not name `KESHA_ASR`

> *Technical Note — `src/cli/install.ts::performInstall`, which `kesha init` installs through.*

## MODIFIED Requirements

### Requirement: `kesha init` is the interactive guided setup

`kesha init` SHALL present an interactive guided setup: a description of optional
features, a multi-select TTS language picker (English pre-checked), yes/no prompts for
VAD, diarization on darwin-arm64, and GigaAM (No by default), then the Install plan and a
confirmation before installing. `--yes` SHALL install the current defaults without prompting, and `--plan`
SHALL print the overview and plan without prompting or downloading. `--diarize` off
darwin-arm64 is dropped with a warning; the install proceeds.

#### Scenario: Maks runs guided setup on Apple Silicon

- GIVEN the machine is darwin-arm64 with a TTY
- WHEN Maks runs `kesha init`
- THEN the CLI displays available optional features, prompts for TTS language
  selection (English pre-checked), prompts for VAD, diarization and GigaAM
- AND shows the Install plan for the selected components
- AND asks for confirmation before starting the download

#### Scenario: Maks chooses GigaAM in the guided setup

- GIVEN a TTY
- WHEN Maks runs `kesha init`, answers Yes to `Install GigaAM for speech in Russian and 11 more languages? (~804MB, ~786MB on a Mac; installs VAD as well)` and confirms the plan
- THEN the Install plan lists GigaAM and `kesha install … --gigaam`
- AND the install ends with the line that names `KESHA_ASR=gigaam`, as after `kesha install --gigaam`

#### Scenario: Maks leaves GigaAM out

- GIVEN a TTY
- WHEN Maks runs `kesha init` and answers No to the GigaAM question
- THEN neither the plan nor the install includes GigaAM, and nothing names `KESHA_ASR`

#### Scenario: Ira runs init in a CI pipeline (no TTY)

- GIVEN stdin is not a TTY
- WHEN Ira runs `kesha init`
- THEN the CLI prints `error [E_INVALID_ARG]: kesha init is interactive and needs a terminal`
  on stderr, with a hint naming `kesha init --yes` and `kesha init --plan`
- AND exits 2 without blocking on a prompt, printing nothing on stdout or downloading anything

#### Scenario: `--yes` for scripted install with defaults

- WHEN Ira runs `kesha init --yes --tts`
- THEN the CLI runs `kesha install --tts` immediately with no interactive prompts
- AND exits 0 on success

#### Scenario: `--diarize` dropped on non-darwin-arm64

- GIVEN the machine is linux-x64
- WHEN Ira runs `kesha init --yes --diarize`
- THEN a warning is printed: `--diarize is currently darwin-arm64 only; omitting it`
- AND the install proceeds without the diarize model

#### Scenario: Maks presses Ctrl-C at a prompt

- GIVEN Maks runs `kesha init && kesha meeting.ogg` in a TTY
- WHEN Maks presses Ctrl-C at the TTS language picker
- THEN the CLI prints `Init cancelled.` and exits 130
- AND nothing is downloaded
- AND `kesha meeting.ogg` does not run

> *Technical Note — sources: `src/cli/init.ts::initCommand`,
> `src/cli/init.ts::promptInitSelection`, `src/cli/init.ts::canInstallDiarizeOnPlatform`. The TTS language picker uses
> `@clack/prompts::multiselect` with `required: false` (no-selection = skip TTS).
> TTY check: `process.stdin.isTTY === true && process.stdout.isTTY === true`.
> A cancelled clack prompt returns `isCancel`'s sentinel rather than throwing;
> `src/cli/init.ts::exitIfCancelled` turns it into `process.exit(130)`. Pinned by
> `tests/unit/init.test.ts` (S4-F1).*

### Requirement: `kesha install --gigaam` installs GigaAM Multilingual v2

`kesha install --gigaam` SHALL download the GigaAM Multilingual v2 model and the VAD model into the Model cache on Linux, Windows and darwin-arm64, every file checked against its Pinned hash. Each platform gets only the files its Engine loads. `kesha init` SHALL download it the same way once chosen and confirmed; no other command downloads the model.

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
