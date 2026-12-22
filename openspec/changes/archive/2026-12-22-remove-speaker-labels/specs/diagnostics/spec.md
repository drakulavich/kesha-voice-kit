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

- GIVEN the `say-avspeech` sidecar file exists but is truncated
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
> Known env keys snapshot: the nine entries of `src/doctor.ts::KNOWN_ENV_KEYS`
> (`KESHA_HOME`, `KESHA_ENGINE_BIN`, `KESHA_CACHE_DIR`, `KESHA_MODEL_MIRROR`, `KESHA_STATS_DB`,
> `KESHA_DEBUG`, `KESHA_LOG_DIR`, `KESHA_KOKORO_COMPUTE_UNITS` and
> `KESHA_INSTALL_LOCK_WAIT_SECS`); `KESHA_DEBUG_FD` is no longer among them. Secret-pattern
> detection splits the key on non-alphanumeric characters and checks each part against
> `["TOKEN","KEY","SECRET","PASSWORD","CREDENTIAL","AUTH"]`. URL redaction strips
> `username`, `password`, `search`, and `hash`. Home-path redaction rewrites the
> exact home prefix to `~`; case-insensitive on Windows. The `paths` object comes from
> `src/state-paths.ts::resolveStatePaths`; its path values and the `KESHA_HOME` value in the
> env snapshot pass through that same home-prefix redaction.*

### Requirement: The `kesha doctor` report covers every part of an install

The `kesha doctor` report SHALL cover: CLI package name and version; Bun version,
platform and architecture; Engine binary path, install status, version marker and
describe document; Model cache path, existence, total size and per-component
breakdown; install status of VAD, TTS Kokoro, TTS GigaEdge, the FluidAudio Kokoro cache
and Sidecars; staged TTS languages and installed Voice ids; Stats DB and Diagnostic log status; and the known `KESHA_*`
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
- THEN VAD, TTS Kokoro, TTS GigaEdge and each Sidecar are still listed, each
  shown as `missing`
- AND the process exits 0

> *Technical Note — the describe document is obtained by probing the Engine.
> Sources: `src/doctor.ts::collectDoctorReport` assembles the sections; optional components come from `src/doctor.ts::collectOptionalComponents`,
> which always returns every entry and lets `formatComponentState` print `missing`.*
