## ADDED Requirements

### Requirement: VAD install is an opt-in flag

The CLI SHALL install the Silero VAD model only when `--vad` or
`--gigaam` is passed (~2.3 MB).

#### Scenario: Ira installs VAD for long-audio CI jobs

- WHEN Ira runs `kesha install --vad`
- THEN the Silero VAD model (~2.3 MB) is downloaded to the Model cache
- AND the process exits 0

> *Technical Note — sources: `src/cli/install.ts::performInstall`,
> `rust/src/cli/install.rs::run`, `src/install-plan.ts` (VAD_FILES ~2.3 MB).*

### Requirement: `kesha init` is the guided setup

`kesha init` SHALL present a guided setup: a description of optional
features, a multi-select TTS language picker (English pre-checked), yes/no prompts for
VAD and GigaAM (No by default), then the Install plan and a
confirmation. `--yes` SHALL install the current defaults without prompting, and `--plan`
SHALL print the overview and plan without prompting or downloading.

#### Scenario: Maks runs guided setup on Apple Silicon

- GIVEN the machine is darwin-arm64 with a TTY
- WHEN Maks runs `kesha init`
- THEN the CLI displays available optional features, prompts for TTS language
  selection (English pre-checked), prompts for VAD and GigaAM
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

#### Scenario: Maks presses Ctrl-C at a prompt

- GIVEN Maks runs `kesha init && kesha meeting.ogg` in a TTY
- WHEN Maks presses Ctrl-C at the TTS language picker
- THEN the CLI prints `Init cancelled.` and exits 130
- AND nothing is downloaded
- AND `kesha meeting.ogg` does not run

> *Technical Note — sources: `src/cli/init.ts::initCommand`,
> `src/cli/init.ts::promptInitSelection`. The TTS language picker uses
> `@clack/prompts::multiselect` with `required: false` (no-selection = skip TTS).
> TTY check: `process.stdin.isTTY === true && process.stdout.isTTY === true`.
> A cancelled clack prompt returns `isCancel`'s sentinel rather than throwing;
> `src/cli/init.ts::exitIfCancelled` turns it into `process.exit(130)`. Pinned by
> `tests/unit/init.test.ts` (S4-F1).*

### Requirement: Any install removes the model of the removed speaker labels

A `kesha install` that runs an Engine of 2.13.0 or newer SHALL delete the speaker-label model an earlier version left in the Model cache and its compiled copy there, once the required models are in place, and SHALL print the freed size. A failed deletion SHALL warn and let the install go on.

#### Scenario: Maks upgrades a Mac that labelled speakers

- GIVEN 2.12.0 left `models/diarize` (~245 MB) and its compiled copy in the Model cache
- WHEN Maks runs `kesha install` of 2.13.0
- THEN both directories are gone, and stderr has a line `Removed the unused speaker-label model, freed <n> MB.` for each
- AND the process exits 0

#### Scenario: Nothing to remove

- GIVEN the Model cache never held the speaker-label model
- WHEN Ira runs `kesha install`
- THEN no line about speaker labels is printed

#### Scenario: The directory cannot be deleted

- GIVEN `models/diarize` is not writable
- WHEN Maks runs `kesha install`
- THEN stderr has a warning `could not remove the unused <path>: <reason>`
- AND the install goes on and exits 0

> *Technical Note — `rust/src/models/download.rs::remove_speaker_model`, called by
> `rust/src/models/mod.rs::install`. The compiled copy a version before
> #688 left outside the Model cache stays until `kesha uninstall`; `kesha status --disk` names it
> (`src/fluid-roots.ts`).*

## MODIFIED Requirements

### Requirement: Windows x64 installs the released ONNX Engine

`kesha install` on win32-x64 SHALL download the published Windows Engine asset, install
it at a path the CLI can spawn, and complete the same install flow as linux-x64, with no
platform-specific refusal. The Install plan SHALL describe that platform in the same
terms it uses for the platforms it installs on. Windows receives the ONNX capability set;
CoreML, `macos-*` Voice ids and Language detection (text) SHALL keep
failing there with their existing platform errors.

#### Scenario: Installing on a Windows build agent

- GIVEN the machine is win32-x64 with no Engine in the Model cache
- AND `KESHA_ENGINE_BIN` is not set, so the download path is the one under test
- WHEN Ira runs `kesha install --tts en`
- THEN the Windows Engine binary and the requested TTS models are downloaded
- AND the installed binary is spawnable at the path the CLI resolves
- AND `kesha say "hello"` writes a playable WAV

#### Scenario: Requesting a macOS-only capability on Windows

- GIVEN the machine is win32-x64 with the Engine installed
- WHEN Ira runs `kesha install --cohere`
- THEN the CLI prints an error stating `--cohere` requires darwin-arm64
- AND the process exits 1

#### Scenario: Previewing the install before downloading

- GIVEN the machine is win32-x64
- WHEN Ira runs `kesha install --plan`
- THEN the plan lists the Windows Engine asset with its size and cache status
- AND the plan contains no statement that the platform is blocked

> *Technical Note — sources: `src/engine-install.ts::getEngineBinaryName`,
> `src/engine-install.ts::fetchEngineBinary` (its only caller — reached from
> `installEngine` only when the cached-version check fails), `src/paths.ts::defaultEngineBinPath`
> (`.exe` on win32), `src/install-plan.ts::buildEngineComponent`. Built by
> the `build` job of `.github/workflows/release.yml` from the `portable` profile; issue #216's MSVC link
> failure came from the previous Russian runtime; the current one is C++20 compiled with MSVC.
> The ONNX capability set is Transcription, Language detection (audio), VAD, and TTS
> through the Kokoro, GigaEdge, and CharsiuG2P TTS engines. The plan's wording matters
> because a reader must never be told a platform is blocked while the same output lists
> its Engine asset and size. The release asset is a PE, so the installed binary keeps its
> `.exe` suffix rather than the extensionless name used on POSIX platforms.*

### Requirement: `--plan` shows the download plan without changing local state

The CLI SHALL print a human-readable Install plan when `--plan` is passed, listing all
components with their sizes, cache status (cached / needed / refresh), source, and the
expected network bytes for the current run, then warm-up steps and the equivalent
`kesha install …` command. No files SHALL be downloaded or modified. On darwin-arm64 the
FluidAudio Kokoro ANE chain, the shared G2P bundle and each requested language's voice
pack SHALL appear as components sized from the pinned manifest.

#### Scenario: Ira previews a fresh install

- GIVEN no Engine or models are installed
- WHEN Ira runs `kesha install --plan`
- THEN the plan lists Engine, ASR, and lang-id components with sizes, all marked
  `needed`
- AND states `Expected Kesha-managed network for this run` in bytes
- AND ends with `Run: kesha install`
- AND the process exits 0 with no downloads having occurred

#### Scenario: Plan for an Engine release the CLI does not pin

- WHEN Ira runs `kesha install --plan --engine-version 9.9.9-alpha.1`
- THEN the Engine component reads `size unknown`
- AND the totals name it under `Not counted (size unknown)`

#### Scenario: Plan with TTS and VAD

- WHEN Maks runs `kesha install --plan --tts en ru --vad`
- THEN the plan additionally lists TTS Kokoro, TTS GigaEdge RU, and VAD Silero components
- AND already-cached components are marked `cached`

#### Scenario: Plan for a FluidAudio language that is not staged

- GIVEN darwin-arm64 with English staged and Spanish not
- WHEN Ira runs `kesha install --plan --tts es`
- THEN the plan lists the Spanish voice pack as `needed` with its size
- AND `Expected Kesha-managed network for this run` is that size, not `0 B`

#### Scenario: Plan for a FluidAudio language already staged

- WHEN Ira runs `kesha install --plan --tts en` on the same machine
- THEN the ANE chain and the English pack are marked `cached`
- AND the expected network total is `0 B`

> *Technical Note — sources: `src/install-plan.ts::renderInstallPlan`. The plan is
> rendered entirely client-side from pinned sizes; no network access is required.
> Engine and Sidecar sizes: `src/install-plan.ts::releaseAssetSize`, from the pin
> `.github/scripts/engine-pin.ts::buildEnginePin` injects (openspec unified-release D1).
> Key totals: cold-cache ASR + lang-id ~0.8 GB; VAD ~2.3 MB;
> TTS English only ~326 MB; TTS English + Russian ~606 MB. Sizing FluidAudio components
> from the manifest is what makes `--tts <lang>` for an unstaged pack state the bytes it
> will fetch while a staged one counts as cached.*

### Requirement: Warm-up runs after download; `--no-warmup` skips it; failures are non-fatal

After installing models, the Engine SHALL warm up the ASR Backend once, so its
cold-start cost is paid during install rather than on the first Transcription. Warm-up failures SHALL be non-fatal: the install succeeds and a warning is
printed. `--no-warmup` SHALL skip all warm-up. On darwin-arm64 the CLI SHALL also warm
up Kokoro TTS, except when only Russian TTS (`--tts ru`) is requested.

#### Scenario: First install on Apple Silicon

- GIVEN a fresh darwin-arm64 install with no CoreML cache
- WHEN Maks runs `kesha install`
- THEN the ASR warm-up runs and the Engine prints `ASR backend warmed up (dt=<n>ms).`
- AND subsequent `kesha audio.ogg` invocations start without the ANE compile delay

#### Scenario: Warm-up failure does not block install

- GIVEN the CoreML ANE is temporarily unavailable
- WHEN the warm-up step fails
- THEN a warning is printed to stderr explaining the first real invocation will pay
  the cold-start cost
- AND the process still exits 0

#### Scenario: CI install skips warm-up

- WHEN Ira runs `kesha install --no-warmup` in a headless CI image
- THEN no warm-up step runs
- AND the install completes faster

> *Technical Note — cold-start costs: CoreML ANE compile ~20–30 s on darwin-arm64, ORT
> session init ~500 ms on ONNX. The ASR
> warm-up instantiates the Backend once. `--no-warmup` is an Engine-level flag the CLI
> forwards. The Kokoro warm-up calls `kesha-engine say` to prime the FluidAudio CoreML
> cache; Russian-only installs skip it because the GigaEdge voice does not need it.
> Sources: `rust/src/cli/install.rs::run` (`no_warmup` flag,
> `backend::create_backend` warm-up); `src/engine-install.ts::warmDarwinKokoro`
> (TTS Kokoro warm-up on darwin-arm64, timeout 180 s).*

### Requirement: `kesha uninstall` removes the entries Kesha created, wherever they landed

`kesha uninstall` SHALL remove every entry Kesha creates under its name in the four state locations the state-directories precedence resolves, and every FluidAudio subsystem directory Kesha reads or used to read, inside or outside the Model cache. It SHALL remove a directory itself only when nothing is left in it, and keep stdout empty.

#### Scenario: Maks removes a default macOS install

- GIVEN Maks installed Kesha with `--tts --vad`, set no state variable, and has a recovery recording from an interrupted `kesha record`
- WHEN Maks runs `kesha uninstall` in a terminal and answers yes
- THEN `~/.cache/kesha`, `~/Library/Logs/kesha`, `~/Library/Application Support/kesha` and `<tmpdir>/kesha-mcp` are gone
- AND the Silero VAD and Kokoro G2P directories under the shared FluidAudio roots are gone, and so is every subsystem directory a pre-#688 install left there
- AND stdout is empty and the process exits 0
- AND `kesha status --disk` lists no Kesha component and no Kesha subsystem under an external root

#### Scenario: Ira removes a relocated install with a live Stats journal

- GIVEN `KESHA_HOME=/tmp/kesha-ci`, `KESHA_LOG_DIR=/var/log/kesha`, and `/tmp/kesha-ci/stats.sqlite-wal` holds bytes
- WHEN Ira runs `kesha uninstall --yes`
- THEN `/tmp/kesha-ci/cache`, `/tmp/kesha-ci/stats.sqlite`, its `-wal` and `-shm` files, `/tmp/kesha-ci/mcp-audio` and the `kesha*.ndjson` logs in `/var/log/kesha` are gone
- AND `/tmp/kesha-ci` and `/var/log/kesha` are removed only if nothing else is left in them

#### Scenario: Nothing is installed

- GIVEN none of the locations exists
- WHEN Ira runs `kesha uninstall --yes`
- THEN stderr says there is nothing to remove, stdout is empty
- AND the process exits 0

> *Technical Note — locations come from `src/state-paths.ts::resolveStatePaths`,
> `src/mcp/audio-output.ts::audioDir` and `src/fluid-roots.ts` (both the legacy and the
> in-cache candidate of each subsystem, not only the one `fluidSubsystemDirs` resolves).
> Kesha's names: logs `kesha.ndjson`, `kesha.<n>.ndjson` and `diagnostic-logs.json`
> (`src/diagnostic-log.ts::ACTIVE_LOG_FILE`, `STATE_FILE`, `listRotatedLogFiles`), MCP audio `<uuid>.<ext>`
> (`src/mcp/audio-output.ts::allocAudioPath`). The ownership table in
> [design.md](../../changes/archive/2026-11-02-add-uninstall/design.md) is the one list of what is removed.*

## REMOVED Requirements

### Requirement: VAD and Diarize install are separate opt-in flags

**Reason**: replaced by "VAD install is an opt-in flag", without the scenarios about speaker labels (#1862).

**Migration**: none.

### Requirement: `kesha init` is the interactive guided setup

**Reason**: replaced by "`kesha init` is the guided setup", without the scenarios about speaker labels (#1862).

**Migration**: none.
