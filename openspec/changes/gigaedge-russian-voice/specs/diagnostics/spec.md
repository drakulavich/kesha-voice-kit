## MODIFIED Requirements

### Requirement: The `kesha doctor` report covers every part of an install

The `kesha doctor` report SHALL cover: CLI package name and version; Bun version,
platform and architecture; Engine binary path, install status, version marker and
describe document; Model cache path, existence, total size and per-component
breakdown; install status of VAD, TTS Kokoro, TTS GigaEdge, the FluidAudio Kokoro cache,
Diarization and Sidecars; staged TTS languages and installed Voice ids; Stats DB and Diagnostic log status; and the known `KESHA_*`
environment variables.

#### Scenario: Maks reads every section of a healthy report

- GIVEN the Engine, ASR models and TTS English are installed
- WHEN Maks runs `kesha doctor`
- THEN the report shows the package, runtime, Engine with its version marker and
  describe document, Model cache with per-component sizes, optional components, TTS
  languages and Voice ids, Stats DB, Diagnostic log and environment sections
- AND the process exits 0

#### Scenario: Ira's fresh image has no optional component

- GIVEN only the Engine and ASR models are installed
- WHEN Ira runs `kesha doctor`
- THEN VAD, TTS Kokoro, TTS GigaEdge, Diarization and each Sidecar are still listed, each
  shown as `missing`
- AND the process exits 0

> *Technical Note — the describe document is obtained by probing the Engine.
> Sources: `src/doctor.ts::collectDoctorReport` assembles the sections; optional components come from `src/doctor.ts::collectOptionalComponents`,
> which always returns every entry and lets `formatComponentState` print `missing`.*

### Requirement: `kesha status` shows engine and voice install state

`kesha status` SHALL print a concise install summary: Engine binary path and install
status; Backend, protocol version, and features (from the describe document); Bun runtime
version and platform; active Model mirror (when `KESHA_MODEL_MIRROR` is set); and the
list of installed TTS Voice ids. When the Engine is not installed, it SHALL print an
actionable setup hint (`kesha init` when stdin, stdout and stderr are terminals, `kesha install`
otherwise) and exit 0.

#### Scenario: Ira checks install state in a script

- GIVEN the Engine and ASR models are installed with TTS English
- WHEN Ira runs `kesha status`
- THEN the output shows a green check for the Engine binary and its backend
- AND lists `en-am_michael` (and other installed Kokoro voices) under TTS voices
- AND the process exits 0

#### Scenario: Maks sees disk usage

- WHEN Maks runs `kesha status --disk`
- THEN a disk-usage table appears with per-component sizes and a bold Total
- AND if FluidAudio Kokoro cache exists it is listed under "External caches"

#### Scenario: Ira's engine lives under /usr/local

- GIVEN `KESHA_ENGINE_BIN=/usr/local/bin/kesha-engine`
- WHEN she runs `kesha status --disk` or `kesha doctor`
- THEN the Engine row reports that binary plus any Sidecar next to it
- AND nothing else under `/usr/local` is walked or counted in the cache total

#### Scenario: Engine missing

- GIVEN no Engine is installed
- WHEN Ira runs `kesha status`
- THEN the output shows a red cross for the Engine binary
- AND an actionable setup hint is printed — `kesha init` when stdin, stdout and stderr are terminals,
  `kesha install` otherwise (`installHint()`, `src/status.ts::engineHint`)
- AND the process exits 0

#### Scenario: Ira asks for disk usage with no Engine installed

- GIVEN no Engine is installed
- WHEN Ira runs `kesha status --json --disk`
- THEN the disk breakdown is reported as null and the Model cache is not walked
- AND the process exits 0

#### Scenario: Ira branches on install state without parsing prose

- GIVEN the Engine is installed
- WHEN Ira runs `kesha status --json`
- THEN stdout parses as a single JSON object and contains nothing else
- AND the object reports Engine presence as `true`, the binary path, the Backend,
  the protocol version `4`, the features, and the installed TTS Voice ids
- AND the process exits 0

#### Scenario: Maks sees where a second profile writes

- GIVEN `KESHA_HOME=/Volumes/work/kesha` and `KESHA_LOG_DIR=/var/log/kesha` are set
- WHEN Maks runs `kesha status --json`
- THEN `paths.cache.source` is `"KESHA_HOME"` and `paths.logs.source` is `"KESHA_LOG_DIR"`
- AND `paths.logs.path` is `/var/log/kesha`
- AND with neither variable set every `source` reads `"default"` and no key is omitted

#### Scenario: Engine missing under `--json`

- GIVEN no Engine is installed
- WHEN Ira runs `kesha status --json`
- THEN the object reports Engine presence as `false` and carries the same
  actionable setup hint the human path writes to stderr
- AND stderr does not repeat that hint
- AND the process exits 0

#### Scenario: The describe probe fails under `--json`

- GIVEN the Engine binary exists but `kesha-engine describe` cannot be read
  (corrupt or incompatible binary)
- WHEN Ira runs `kesha status --json`
- THEN Engine presence is reported as `true` while the capabilities value is null
  rather than omitted or guessed
- AND a consumer reading presence together with the null capabilities can tell
  this apart from both a healthy Engine and a missing one
- AND the process exits 0, matching the human path's "probe failed" line

#### Scenario: Status agrees with --list-voices

- GIVEN an installed Engine on darwin-arm64
- WHEN Maks compares `kesha status --json | jq '.voices | length'` with `kesha say --list-voices | wc -l`
- THEN the two numbers are equal

#### Scenario: Status without an Engine still lists what is on disk

- GIVEN no Engine binary but GigaEdge files in the Model cache
- WHEN Ira runs `kesha status`
- THEN `ru-giga-f01` and `ru-giga-m01` are listed from the cache and the setup hint is printed

> *Technical Note — sources: `src/status.ts::collectStatus` and `renderStatus`, `src/status.ts::showDiskUsage`,
> `src/cli/status.ts::statusCommand`. TTS voice enumeration is
> `src/voice-inventory.ts::installedVoiceIds`: `kesha-engine say --list-voices` when the
> Engine is installed, otherwise (or when that probe fails) `cachedVoiceIds`, which reads
> `kokoro-82m/voices/*.bin` (prefixed `en-`) and checks the GigaEdge files' presence
> (voices `ru-giga-f01`, `ru-giga-m01`).
> `activeModelMirror()` trims and strips trailing slashes from `KESHA_MODEL_MIRROR`;
> returns null when unset or empty. Capabilities are `engineFunctionalHealth()`'s
> (`src/engine-health.ts`) `capabilities` when its status is `ok` and null otherwise, so a
> failed or unparseable probe is what the payload reports as null. The `paths` object is
> `src/state-paths.ts::resolveStatePaths` rendered as-is. The `--json`
> flag follows the `doctor` precedent at `src/cli/doctor.ts::doctorCommand`. The
> Raycast extension reads the nested value at
> `raycast/src/lib/kesha-bin.ts::readStructuredStatus`.*

### Requirement: `kesha status --disk` reports disk usage per component

`kesha status --disk` SHALL additionally print a per-component disk-usage table
(Engine, ASR, Language ID, VAD, TTS Kokoro, TTS GigaEdge) and the grand total, and SHALL
report the FluidAudio Kokoro external cache separately when it exists.

#### Scenario: Maks checks usage after a full install

- GIVEN the Engine, ASR, Language ID, VAD and TTS models are installed
- WHEN Maks runs `kesha status --disk`
- THEN each component has its own row with a size, followed by the grand total
- AND the process exits 0

#### Scenario: No FluidAudio Kokoro cache exists

- GIVEN a linux-x64 install, where no FluidAudio Kokoro cache is ever created
- WHEN Maks runs `kesha status --disk`
- THEN no "External caches" section is printed
- AND the grand total equals the component total

> *Technical Note — the FluidAudio Kokoro cache is reported apart because it lives
> outside Kesha's Model cache. Sources: `src/status.ts::showDiskUsage` and
> `collectDiskUsage`; rows come from `src/cache-layout.ts::cacheComponents`, external
> roots from `fluidExternalRoots`.*
