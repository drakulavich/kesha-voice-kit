## MODIFIED Requirements

### Requirement: `kesha doctor` produces a read-only diagnostic report

`kesha doctor` SHALL collect and print a structured diagnostic report, SHALL always
exit 0, even when components are missing or the Engine probe fails, and SHALL never
download or modify any file. `--json` outputs the same data as 2-space-indented JSON
to stdout.

#### Scenario: Ira probes a broken CI image

- GIVEN the Engine binary is missing
- WHEN Ira runs `kesha doctor`
- THEN the report shows `Binary: <path> (missing)` and `not available` for
  the describe document
- AND all other sections are still present
- AND the process exits 0

#### Scenario: Maks checks a healthy install in JSON

- GIVEN the Engine and ASR models are installed
- WHEN Maks runs `kesha doctor --json`
- THEN stdout is a JSON object with `package`, `runtime`, `engine`, `cache`,
  `optionalComponents`, `stats`, `diagnosticLogs`, `env`, and `paths` keys
- AND the process exits 0

#### Scenario: Maks checks an install an interrupted download left behind

- GIVEN the `kesha-textlang` sidecar file exists but is truncated
- WHEN Maks runs `kesha doctor`
- THEN the report shows it as installed but not executable, with a `kesha install` hint
- AND a sidecar that is simply absent is still shown as missing
- AND the process exits 0

#### Scenario: Ira verifies that an isolated run touched nothing of hers

- GIVEN `KESHA_HOME=/tmp/kesha-ci` is set
- WHEN Ira runs `kesha doctor --json`
- THEN `paths.cache`, `paths.logs`, `paths.stats` and `paths.mcpAudio` all point under
  `/tmp/kesha-ci` with `source: "KESHA_HOME"`
- AND `env` lists `KESHA_HOME` with its value
- AND the process exits 0

#### Scenario: Sona redacts before sharing

- GIVEN `KESHA_MODEL_MIRROR=https://user:pass@mirror.example.com/models` is set
- WHEN Sona runs `kesha doctor --redact`
- THEN the mirror value in the env snapshot is printed as
  `https://mirror.example.com/models` (credentials stripped)
- AND home-directory paths appear as `~/…`
- AND the process exits 0

#### Scenario: The env snapshot no longer offers a descriptor variable

- GIVEN `KESHA_DEBUG_FD=7` is exported from an old script
- WHEN Maks runs `kesha doctor`
- THEN the env snapshot does not list `KESHA_DEBUG_FD`, because the variable no longer exists
- AND the process exits 0

#### Scenario: Doctor names the languages a Kokoro cache cannot serve

- GIVEN darwin-arm64 with the English ANE chain staged and no Spanish pack
- WHEN Sona runs `kesha doctor --json`
- THEN the FluidAudio Kokoro component lists `en` as staged and `es` among the missing languages
- AND the report carries the installed Voice ids

> *Technical Note — sources: `src/doctor.ts::collectDoctorReport`,
> `src/doctor.ts::formatDoctorReport`, `src/cli/doctor.ts::doctorCommand`.
> Executability comes from `src/engine-health.ts::probeExecutable` and surfaces as
> `engine.runnable` and per-component `runnable` in the JSON report; any exit code counts
> as healthy, since the sidecars legitimately exit non-zero when given no work.
> Known env keys snapshot: the eleven entries of `src/doctor.ts::KNOWN_ENV_KEYS`
> (`KESHA_HOME`, `KESHA_ENGINE_BIN`, `KESHA_CACHE_DIR`, `KESHA_MODEL_MIRROR`, `KESHA_STATS_DB`,
> `KESHA_DEBUG`, the two `*_COMPUTE_UNITS`, the two diarize timeouts and
> `KESHA_INSTALL_LOCK_WAIT_SECS`); `KESHA_DEBUG_FD` is no longer among them. Secret-pattern
> detection splits the key on non-alphanumeric characters and checks each part against
> `["TOKEN","KEY","SECRET","PASSWORD","CREDENTIAL","AUTH"]`. URL redaction strips
> `username`, `password`, `search`, and `hash`. Home-path redaction rewrites the
> exact home prefix to `~`; case-insensitive on Windows. The `paths` object comes from
> `src/state-paths.ts::resolveStatePaths`; its path values and the `KESHA_HOME` value in the
> env snapshot pass through that same home-prefix redaction.*

### Requirement: `kesha status` lists the Engine's own Voice inventory

When an Engine is installed and answers, the Voice ids `kesha status` lists SHALL be
the Engine's own inventory (the same list `kesha say --list-voices` prints, including
FluidAudio Kokoro voices); when no Engine is installed or
its inventory probe fails, the list SHALL fall back to what the Model cache holds on
disk.

#### Scenario: Maks lists voices on Linux with Kokoro installed

- GIVEN an installed Engine on linux-x64 with TTS English staged
- WHEN Maks runs `kesha status --json`
- THEN `voices` is exactly the list `kesha say --list-voices` prints
- AND the process exits 0

#### Scenario: The inventory probe fails

- GIVEN the Engine binary exists but `kesha-engine say --list-voices` fails
- WHEN Ira runs `kesha status`
- THEN the Voice ids are read from the Model cache instead
- AND the process exits 0

> *Technical Note — sources: `src/voice-inventory.ts::installedVoiceIds`, falling back
> to `cachedVoiceIds`; called from `src/status.ts::collectStatus`.*

### Requirement: The Engine row sizes only what Kesha owns

The Engine row SHALL size only what Kesha owns, in `kesha status --disk` and in
`kesha doctor`'s cache components: the whole `<Model cache>/engine` directory for a
managed install (the binary at `<Model cache>/engine/bin/`), and otherwise the binary
itself plus the Sidecar beside it (`kesha-textlang`). Neither command
SHALL walk the binary's parent or grandparent directory, nor any directory reached
through those names.

#### Scenario: A managed install is counted once

- GIVEN the Engine binary lives at `<Model cache>/engine/bin/kesha-engine`
- WHEN Maks runs `kesha status --disk`
- THEN the Engine row's path is `<Model cache>/engine` and its size covers that
  whole directory
- AND the cache total counts those bytes once, because they already lie inside the
  Model cache

#### Scenario: A Nix-store Engine with a directory where a Sidecar would be

- GIVEN `KESHA_ENGINE_BIN` points at a read-only Nix store binary outside the Model
  cache, and a `kesha-textlang` entry beside it is a directory
- WHEN Ira runs `kesha doctor`
- THEN the Engine row's path is the binary itself and its size is the binary
  alone, with the `kesha-textlang` directory counted as zero
- AND the cache total adds the Engine bytes, since they lie outside the Model cache

> *Technical Note — a Sidecar counts only when it is (or links to) a regular file. The
> JSON shape is the same as before the row was narrowed. Sources:
> `src/cache-layout.ts::engineFootprint`, `regularFileBytes` and `cacheTotalBytes`
> (#1313, #790).*
