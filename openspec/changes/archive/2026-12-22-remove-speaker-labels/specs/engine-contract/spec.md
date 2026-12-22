## RENAMED Requirements

- FROM: `### Requirement: Exactly three Error codes are retryable`
- TO: `### Requirement: Exactly two Error codes are retryable`

## ADDED Requirements

### Requirement: Install checks the platform first, then the schema of an existing Engine

A platform pre-check that runs before anything is downloaded SHALL report `E_UNSUPPORTED_PLATFORM`. Once an Engine binary exists, `kesha install` SHALL validate its argv against the describe document before spawning `kesha-engine install`, so a flag whose gate the build does not carry is `E_INVALID_ARG`.

#### Scenario: Maks adds Cohere on a darwin Engine

- GIVEN a darwin-arm64 host whose installed Engine is a `darwin` build
- WHEN Maks runs `kesha install --cohere`
- THEN the argv passes validation and `kesha-engine install` is spawned

#### Scenario: Ira asks for Cohere on Linux with nothing installed

- GIVEN no Engine is installed on a linux-x64 host
- WHEN Ira runs `kesha install --cohere`
- THEN the CLI fails with `E_UNSUPPORTED_PLATFORM`
- AND nothing is downloaded

> *Technical Note — no Engine is needed to know the platform, so the pre-check runs before any describe document exists. `assertPlatformCanInstall` in `src/engine-install.ts`; see the describe requirement's Technical Note for where it runs relative to `--plan`, the lock and the download.*

### Requirement: The CLI validates flags against the describe document before a spawn

Before spawning the Engine the CLI SHALL validate the full argv against the `commands` section of the describe document, with one generic check rather than a per-feature guard, and SHALL NOT forward any flag the schema does not list for that subcommand.

#### Scenario: A valid argv reaches the Engine unchanged

- GIVEN the Engine's schema lists `--json` and `--itn` under `transcribe` with no absent gate
- WHEN Ira runs `kesha meeting.ogg --json --itn`
- THEN the CLI passes both flags through to the Engine subprocess unchanged
- AND no validation error is reported

#### Scenario: Unknown flag not forwarded to install

- GIVEN the CLI's install command is invoked with `--format json`
- WHEN the CLI constructs the Engine argv for `kesha-engine install`
- THEN `--format` is absent from the argv because the schema does not list it under `install`
- AND the CLI does not need a hand-written list of install flags to know that

> *Technical Note — `validateArgv(argv, doc)` in `src/engine/describe.ts` replaced the hand-written `preflight*` / `assert*Supported` family; every production argv builder (`buildTranscribeArgs`, `buildEngineInstallArgs`, `buildSayArgs`, `buildRecordArgs`) meets it before a spawn, and `tests/unit/capabilities-pact.test.ts` drives each one against the published binaries’ recorded gate tables.*

## MODIFIED Requirements

### Requirement: `kesha-engine describe` publishes the protocol schema

Running `kesha-engine describe` SHALL print a single JSON object to stdout and exit 0, and that describe document SHALL be the only place the CLI learns what the Engine accepts. It SHALL carry `protocolVersion` (4), `backend`, `profile`, `commands` (each subcommand's flags and the feature gating each), `features`, `errors` (each Error code with title, category, retryability and origin), `warnings` (each Warning code with title) and, on builds that synthesize speech, `tts.languages`.

#### Scenario: Sona probes the Engine before calling `say`

- GIVEN the Engine is a build that synthesizes speech
- WHEN the CLI runs `kesha-engine describe`
- THEN the result has `protocolVersion: 4` and `features` contains `"tts"`
- AND `tts.languages` contains at least `{ code: "en", engines: ["kokoro"] }` and `{ code: "ru", engines: ["gigaedge"] }`

#### Scenario: A flag the Engine does not accept never reaches it

- GIVEN the Engine's schema lists `--live` under `record` gated on `record.live`
- AND `features` does not contain `record.live`
- WHEN Ira runs `kesha record --live`
- THEN the CLI exits with `E_INVALID_ARG` naming Apple Silicon as the platform that serves it
- AND no Engine subprocess is spawned

#### Scenario: Install pre-check runs before any Engine exists

- GIVEN no Engine is installed on a linux-x64 host
- WHEN Sona calls `install({ cohere: true })`
- THEN the CLI rejects with `E_UNSUPPORTED_PLATFORM` before downloading anything
- AND on a darwin-arm64 host whose installed Engine is a `portable` build, `install --cohere` is `E_INVALID_ARG` because that build's schema does not list the flag

#### Scenario: An optional flag on an Engine without its feature

- GIVEN the Engine does not advertise `tts.en_acronym_expansion`
- WHEN Sona calls `say({ text: "NASA", noExpandAbbrev: true })`
- THEN the CLI omits `--no-expand-abbrev` from the argv and renders one `warn` event naming the flag
- AND synthesis proceeds and resolves with audio

> *Technical Note — Subcommand `Describe` in `rust/src/main.rs`; schema assembly, the gate table (`gate_rows()`) and the clap-parity test in `rust/src/protocol/describe.rs`; CLI validation in `src/engine/describe.ts`. The platform pre-check is `assertPlatformCanInstall` in `src/engine-install.ts`: `installEngine` runs it before taking the install lock or downloading anything, and `kesha install` runs it where the bare `Error` used to be — after `--plan` has returned, before the lock and the download — so `--cohere` off darwin-arm64 is `E_UNSUPPORTED_PLATFORM` with no Engine involved; a host with no published target is only refused when an engine download is actually needed (`getEngineBinaryName`), so a Nix or self-built engine still installs models there. The `whenUngated: drop` row for `--no-expand-abbrev` is the only place that flag's gate lives.*
>
> *Error code taxonomy carried in `errors` (`ErrorCode::ALL`, `title`, `category` and `retryable` in `rust/src/errors.rs`; `origin_of` in `rust/src/protocol/describe.rs`):*
>
> | Code | Category | Retryable | Origin | Title |
> |---|---|---|---|---|
> | `E_INPUT_NOT_FOUND` | input | no | both | Input file not found |
> | `E_BAD_AUDIO` | input | no | engine | Unreadable or unsupported audio |
> | `E_INVALID_ARG` | input | no | both | Invalid command-line argument |
> | `E_MODEL_MISSING` | model | no | both | Model or voice not installed |
> | `E_MODEL_DOWNLOAD` | model | **yes** | both | Model download failed |
> | `E_CACHE_CORRUPT` | model | no | both | Cached model failed verification |
> | `E_MODEL_LOAD` | model | no | engine | Model failed to load |
> | `E_UNSUPPORTED_PLATFORM` | platform | no | both | Feature unsupported on this platform |
> | `E_SIDECAR_MISSING` | platform | no | engine | Helper sidecar missing or failed |
> | `E_NO_BACKEND` | platform | no | engine | No ASR backend compiled in |
> | `E_MIC_UNAVAILABLE` | platform | no | engine | Microphone unavailable |
> | `E_ENGINE_SPAWN` | platform | no | cli | Engine binary not installed or failed to start |
> | `E_ENGINE_PROTOCOL` | platform | no | cli | Engine speaks a protocol this CLI does not |
> | `E_INTERRUPTED` | platform | no | cli | The run was cancelled by a signal or by its caller |
> | `E_UNINSTALL_PARTIAL` | platform | no | cli | kesha uninstall could not remove an entry |
> | `E_TEXT_EMPTY` | tts | no | both | Empty synthesis text |
> | `E_TEXT_TOO_LONG` | tts | no | both | Synthesis text too long |
> | `E_VOICE_UNKNOWN` | tts | no | engine | Unknown voice id |
> | `E_SSML_INVALID` | tts | no | engine | Malformed SSML |
> | `E_SSML_UNSUPPORTED` | tts | no | engine | SSML not supported for this engine |
> | `E_SCRIPT_UNSUPPORTED` | tts | no | engine | Text script not supported for this voice |
> | `E_TRANSCRIBE_FAILED` | transcribe | no | engine | Transcription failed |
> | `E_INSTALL_RACE` | internal | **yes** | cli | Another install reached the same cache first |
> | `E_INTERNAL` | internal | no | both | Unexpected internal error |
>
> *Feature strings and their gates (`get_capabilities` in `rust/src/capabilities.rs`; a bare name is a cfg alias from `rust/build.rs`, set only on a macOS target and enabled by the `darwin` Profile):*
>
> | Feature | Gate |
> |---|---|
> | `"transcribe"` | always |
> | `"transcribe.segments"` | always |
> | `"transcribe.itn"` | always |
> | `"transcribe.words"` | any ASR Backend |
> | `"detect-lang"` | always |
> | `"vad"` | always |
> | `"detect-text-lang"` | `target_os = "macos"` |
> | `"tts"` | `feature = "tts"` |
> | `"tts.en_acronym_expansion"` | `feature = "tts"` |
> | `"tts.ru_emphasis_marker"` | `feature = "tts"` |
> | `"tts.prosody_rate"` | `feature = "tts"` |
> | `"record.live"` | `darwin_native` |
> | `"record.live.auto-stop"` | `darwin_native` |

### Requirement: Exactly two Error codes are retryable

The `errors` section of the describe document SHALL mark exactly `E_MODEL_DOWNLOAD` and `E_INSTALL_RACE` as retryable.

#### Scenario: Sona retries a failed download

- GIVEN Sona's agent reads the `errors` section of `kesha-engine describe`
- WHEN `install()` rejects with `E_MODEL_DOWNLOAD`
- THEN the entry for `E_MODEL_DOWNLOAD` has `retryable: true`, so her agent retries

#### Scenario: A missing model is not worth retrying

- GIVEN the same describe document
- WHEN `transcribe()` rejects with `E_MODEL_MISSING`
- THEN the entry for `E_MODEL_MISSING` has `retryable: false`
- AND no code outside the two above is marked retryable

> *Technical Note — `retryable` in `rust/src/errors.rs`; the full taxonomy is the table under the describe requirement above.*

### Requirement: Engine stderr is an event stream

The Engine SHALL write every non-payload line to stderr as one JSON object per line with a `kind` of `progress`, `warn`, `error` or `debug` and a `message`; `error` and `warn` SHALL each carry a published `code`, and `error` MAY carry a `hint`. stdout SHALL carry only the command's payload, with `--help` and `--version` the only prose exemption. A fatal `error` SHALL be followed by exit code 1, except where the tts-synthesis spec assigns another Exit code.

#### Scenario: Missing model produces a parseable Error code

- GIVEN the ASR model is not installed
- WHEN Ira runs `kesha standup.ogg`
- THEN Engine stderr contains a line whose `kind` is `error` and whose `code` is `E_MODEL_MISSING`
- AND the CLI prints the message and the hint and exits 1

#### Scenario: Progress reaches the caller while the run is in flight

- GIVEN a Transcription whose model load takes a minute
- WHEN the Engine emits `progress` events during the load
- THEN Sona's `onProgress` callback receives each one before the run completes

#### Scenario: No subcommand

- WHEN Ira runs `kesha-engine` with no arguments
- THEN stderr carries one `error` event with code `E_INVALID_ARG` whose message contains `Usage: kesha-engine`
- AND the process exits 2

#### Scenario: A line that is not JSON

- GIVEN the Engine crashes and the runtime prints a panic message to stderr
- WHEN the CLI parses stderr
- THEN the failure is reported as `E_INTERNAL` with the first 200 characters of the raw line in the message

#### Scenario: A recovered download retry does not fail an install

- GIVEN an Engine whose FluidAudio logger writes `[WARN] [FluidAudio.DownloadUtils] Download attempt 1 … Retrying in 1.0s.` to fd 2 during `kesha-engine install`
- WHEN the install recovers and the Engine exits 0 with no `error` event
- THEN the CLI prints the line as a warning quoting it, and `kesha install` exits 0
- AND the same line on an install that exits non-zero is still reported as `E_INTERNAL`

#### Scenario: A library line logged mid-run does not delay progress

- GIVEN a `kesha record --live` session whose FluidAudio recognizer logs `[ERROR] [FluidAudio.SlidingWindowAsrManager] Model processing error …` to fd 2 while Ira is still speaking
- WHEN the Engine keeps emitting `Listening... Ns` progress
- THEN the library line reaches the CLI as one `warn` event and each progress event arrives while the session is still running

#### Scenario: A library warning stays on the event stream

- GIVEN a word FluidAudio's G2P cannot encode
- WHEN the Engine synthesizes it on darwin-arm64
- THEN the failure reaches the CLI as one coded `error` event and the library's own diagnostic as a `warn` event or inside that error's message
- AND the CLI prints one `error [E_SCRIPT_UNSUPPORTED]: …` line and no unprefixed line

> *Technical Note — Emitter in `rust/src/protocol/events.rs` (`rust/tests/no_stray_eprintln.rs` keeps it the only writer); parser `readEvents` in `src/engine/events.ts`. `with_relayed_stderr` in `rust/src/fluid_stderr.rs` wraps the FluidAudio ASR and streaming-ASR init, and `StderrRelay` there points fd 2 at a pipe whose reader thread relays each line live for the streaming session and the ASR backend's lifetime; `oneshot_sink` in `rust/src/fluid_stdout.rs` turns `KESHA_DEBUG` stdout chatter into `debug` events; the install-only tolerance is `runEngineModelInstall` in `src/engine-install.ts`, pinned by `tests/integration/cli-contracts.test.ts`. `Cli::try_parse()` in `rust/src/main.rs` turns a usage error into one `E_INVALID_ARG` event and exit 2, which `rust/tests/describe_cli.rs` pins for the deleted flags.*

### Requirement: Library diagnostics join the Event stream

Diagnostics a linked library writes to the Engine's fd 2 on its own SHALL be re-emitted as events, a `warn` on a successful call or folded into the coded `error` of a failed one, so no raw library line reaches the CLI. Across a span that also emits the Engine's own progress, the Engine SHALL relay each library line as a `warn` as it arrives and SHALL NOT hold its own events back. With `KESHA_DEBUG` set, FluidAudio's stdout diagnostics SHALL reach stderr only as `debug` events.

#### Scenario: A download retry during a model fetch becomes a warning

- GIVEN FluidAudio's logger writes a download-retry line to fd 2 while a model bundle is fetched on darwin-arm64
- WHEN the fetch recovers and `kesha-engine install` exits 0
- THEN the line reaches the CLI as one `warn` event, never as a raw line

#### Scenario: Maks debugs a CoreML transcription

- GIVEN `KESHA_DEBUG=1` and FluidAudio printing a diagnostic to stdout during a darwin-arm64 transcription
- WHEN Maks runs `kesha --json note.ogg`
- THEN the diagnostic appears on stderr as a `debug` event
- AND stdout carries only the JSON result

> *Technical Note — the library is the FluidAudio bridge on darwin-arm64, including its logger's download-retry lines while a model bundle is fetched. The spans that relay live are a `record --live` session and the lifetime of the FluidAudio ASR backend. `with_relayed_stderr` and `StderrRelay` in `rust/src/fluid_stderr.rs`; `rust/src/fluid_stdout.rs` for the stdout side.*

### Requirement: Transcription reports progress while it runs

The Engine's `transcribe` command SHALL emit protocol-4 `progress` events while it works — at minimum when the speech model is loading, and once per speech segment as it is transcribed — so a caller that wired `TranscribeOptions.onProgressLine` sees movement during a plain transcribe rather than a callback that never fires until the run is over. These are in addition to the existing `debug` events, which are unchanged.

#### Scenario: Sona transcribes a plain voice note with a spinner

- GIVEN Sona calls `transcribe` with an `onProgressLine` callback and the ASR model is installed
- WHEN a plain transcription runs
- THEN her callback receives at least one `progress` event before the transcript resolves

#### Scenario: A VAD-segmented transcription reports each segment

- GIVEN a file long enough to be split into speech segments
- WHEN it is transcribed
- THEN a `progress` event is emitted for each segment as it is processed

> *Technical Note — `rust/src/transcribe/mod.rs::create_timed_backend` emits the model-load
> event on every backend-loading path (plain, chunked, VAD), and `build_vad_output_segments`
> emits `transcribing segment N of M`; both go through `protocol::events::progress`.*

### Requirement: Each Error code's origin names the side that raises it

Each `errors` entry's `origin` SHALL be `engine`, `cli` or `both`: `cli` for `E_ENGINE_SPAWN`, `E_ENGINE_PROTOCOL` and `E_INSTALL_RACE`, which only the CLI can observe, and `both` for `E_INPUT_NOT_FOUND`, `E_INVALID_ARG`, `E_UNSUPPORTED_PLATFORM`, `E_INTERNAL`, `E_MODEL_MISSING`, `E_TEXT_EMPTY`, `E_TEXT_TOO_LONG`, `E_MODEL_DOWNLOAD` and `E_CACHE_CORRUPT`, which either side raises.

#### Scenario: Sona reads where a spawn failure comes from

- WHEN Sona reads the `errors` section of `kesha-engine describe`
- THEN `E_ENGINE_SPAWN` has `origin: "cli"` and `E_BAD_AUDIO` has `origin: "engine"`

#### Scenario: A code the CLI raises before any Engine runs is `both`

- GIVEN no Engine is installed on a linux-x64 host
- WHEN Ira runs `kesha install --cohere`
- THEN the CLI raises `E_UNSUPPORTED_PLATFORM` without spawning an Engine
- AND the describe document lists `E_UNSUPPORTED_PLATFORM` with `origin: "both"`

> *Technical Note — why each `both` code is `both`: the CLI raises `E_UNSUPPORTED_PLATFORM` from its platform pre-check before any Engine exists; `E_MODEL_MISSING` from `kesha status --check` when the ASR model is not installed; `E_TEXT_EMPTY` / `E_TEXT_TOO_LONG` from `kesha say`'s own text validation; `E_MODEL_DOWNLOAD` when `kesha install` fails to download the Engine binary (a network error, an HTTP error status or an empty body) and `E_CACHE_CORRUPT` when that binary fails its SHA-256 check. The Engine raises the same codes when it validates the same conditions or downloads a model. `origin_of` in `rust/src/protocol/describe.rs`.*

### Requirement: `KESHA_*` environment variables configure both CLI and Engine

Both the CLI and the Engine SHALL honour the `KESHA_*` environment variables in the table below; the CLI SHALL read them at startup and the Engine at spawn time, inheriting `process.env` from the CLI with one addition: when `KESHA_HOME` (and not `KESHA_CACHE_DIR`) resolved the Model cache root, the CLI SHALL set `KESHA_CACHE_DIR` to that resolved root in every Engine spawn's environment.

#### Scenario: Ira points the cache at a network share in CI

- GIVEN `KESHA_CACHE_DIR=/mnt/ci-cache/kesha` is set
- WHEN Ira runs `kesha standup.ogg`
- THEN the CLI resolves the Engine binary from `/mnt/ci-cache/kesha/`
- AND the Engine reads models from `/mnt/ci-cache/kesha/models/`

#### Scenario: Ira isolates a whole run with one variable

- GIVEN `KESHA_HOME=/tmp/kesha-ci` is set and `KESHA_CACHE_DIR` is not
- WHEN Ira runs `kesha standup.ogg`
- THEN the Engine is spawned with `KESHA_CACHE_DIR=/tmp/kesha-ci/cache` in its environment
- AND it reads models from `/tmp/kesha-ci/cache/models/`
- AND every other `KESHA_*` variable reaches the Engine unchanged

#### Scenario: A specific variable outranks the umbrella at the Engine boundary

- GIVEN `KESHA_HOME=/tmp/kesha-ci` and `KESHA_CACHE_DIR=/mnt/models` are both set
- WHEN Maks runs `kesha note.ogg`
- THEN the Engine's environment carries `KESHA_CACHE_DIR=/mnt/models`, untouched by the CLI
- AND the CLI's own Diagnostic log and Stats DB still resolve under `/tmp/kesha-ci`

#### Scenario: Debug timeline with no extra descriptor

- GIVEN `KESHA_DEBUG=1` is set and `KESHA_DEBUG_FD` is also set from an old script
- WHEN Maks runs `kesha note.ogg`
- THEN `KESHA_DEBUG_FD` is ignored
- AND the Engine's `debug` events appear in the Diagnostic log for that run

> *Technical Note — the CLI forwards no descriptor (`tests/unit/protocol-literals.test.ts` pins that `KESHA_DEBUG_FD` is unreferenced in `src/`), `rust/src/debug.rs` opens none, and `rust/tests/debug_structured_events.rs` asserts the `debug` events on stderr with a stale `KESHA_DEBUG_FD` exported to prove it is ignored.*
>
> *Technical Note — `KESHA_*` env var table:*
>
> | Variable | Read by | Effect |
> |---|---|---|
> | `KESHA_ENGINE_BIN` | CLI | Override Engine binary path (`src/engine.ts::getEngineBinPath`). |
> | `KESHA_HOME` | CLI | Root every state location under one directory (`cache/`, `logs/`, `stats.sqlite`, `mcp-audio/`); outranked by the specific variables below, outranks the platform defaults. CLI: `src/state-paths.ts::resolveStatePaths`; forwarded to the Engine as `KESHA_CACHE_DIR` by `src/engine/spawn.ts::spawnEngineProcess`. |
> | `KESHA_CACHE_DIR` | CLI + Engine | Override Model cache root (default `~/.cache/kesha/`, or `<KESHA_HOME>/cache` when `KESHA_HOME` is set). CLI: `src/paths.ts::keshaCacheDir`. Engine: `rust/src/models/paths.rs::cache_dir`. |
> | `KESHA_MODEL_MIRROR` | Engine | Rewrite HuggingFace download base URLs; GitHub release URLs are never rewritten. Safe because of Pinned hashes (`rust/src/models/download.rs::model_mirror`). |
> | `KESHA_DEBUG` | CLI + Engine | Enable debug trace output. Falsey values: `""`, `"0"`, `"false"`, `"no"`, `"off"` (case-insensitive). Truthy: any other non-empty value. CLI: `src/log.ts::envDebug`. Engine: `rust/src/debug.rs::enabled`; events emitted through `rust/src/protocol/events.rs`. |
> | `KESHA_STATS_DB` | CLI | Override the Stats DB path (`src/stats.ts::resolveStatsDbPath`); outranks `KESHA_HOME`. |
> | `KESHA_LOG_DIR` | CLI | Override the Diagnostic log directory (`src/diagnostic-log.ts::resolveDiagnosticLogDir`); outranks `KESHA_HOME`. |
> | `KESHA_KEEP_ALIVE` | CLI | How long `kesha serve` keeps its Resident Engine after the queue empties: unset or empty means `5m`; otherwise Ollama durations (`30s`, `5m`, `1h30m`, bare seconds), `0` to stop it at once, negative to keep it; outranked by `--keep-alive`; anything else fails with `E_INVALID_ARG`. CLI: `src/serve/`. |
> | `KESHA_ASR` | CLI | The speech model of `kesha <file>` and `kesha serve`: `parakeet`, `cohere` or `gigaam`; unset or empty means picked by language; outranked by `--asr`; anything else fails with `E_INVALID_ARG`. CLI: `src/asr-routing.ts`. |
>
> *The `KESHA_CACHE_DIR` forwarding lets the Engine land models and recordings under the same root without reading `KESHA_HOME` itself (`state-directories`).*

### Requirement: The written-form pass is advertised and validated, never forwarded blind

The describe document SHALL advertise the Engine's support for the written-form Transcription pass in `features`, and the CLI SHALL validate the request against that document before spawning the Engine.

An Engine that does not advertise it SHALL cause the request to fail with the action that resolves it, on every Transcription path — not only the timestamped one — as a `KeshaError` whose `code` is `E_INVALID_ARG`.

#### Scenario: Sona inspects a current Engine

- GIVEN an Engine built from this change
- WHEN Sona reads its describe document
- THEN `features` contains the written-form pass entry
- AND it is present regardless of which Backend the Engine was compiled with

#### Scenario: Ira runs a new CLI against an Engine installed months ago

- GIVEN an installed Engine whose describe document omits the entry
- WHEN Ira transcribes with the written-form pass requested
- THEN the command fails before the Engine is spawned
- AND the message names upgrading the Engine as the action

#### Scenario: the stale Engine is used without the pass

- GIVEN the same installed Engine
- WHEN Ira transcribes without requesting the pass
- THEN Transcription succeeds as before

> *Technical Note — feature string `transcribe.itn` is declared once as `TRANSCRIBE_ITN_FEATURE` (`rust/src/transcribe/mod.rs`), pushed unconditionally by `get_capabilities`, and gated by its row in `gate_rows()`. This is not Backend-gated: the pass is pure Rust and behaves identically on CoreML and ONNX, so the gate exists for Engine-version skew only. The CLI keeps no mirror of the string: `validateTranscribeRequest` (`src/transcribe.ts`) runs `validateArgv` on every transcribe request, plain-text output included.*

### Requirement: `record.live` is advertised only by Engines that can serve it

The Engine SHALL include `record.live` in the `features` array of its describe document when, and only when, it was compiled with the CoreML Backend on macOS. On every other build the flag SHALL be absent from the array rather than present-and-false, matching how the feature vector already treats `detect-text-lang`.

#### Scenario: Maks probes a CoreML Engine on Apple Silicon

- WHEN Maks runs `kesha-engine describe`
- THEN `features` contains `"record.live"` alongside `"transcribe"`
- AND `backend` is `"coreml"`

#### Scenario: Ira probes the Linux ONNX Engine

- WHEN Ira runs `kesha-engine describe` on the Linux build
- THEN `features` does not contain `"record.live"`
- AND the rest of the document is unchanged in shape

> *Technical Note — the push is gated on `#[cfg(darwin_native)]` (the `coreml` feature on a macOS target, `rust/build.rs::emit_cfg_aliases`) in `rust/src/capabilities.rs`, mirroring the runtime gate exactly so the advertisement cannot outlive the code path, and `record_live_is_advertised_only_where_it_compiles` pins it; the flag’s gate is the `live: record.live` row of `gate_rows()`. `protocolVersion` is 4: adding a feature string is additive and the generic flag-validation contract covers it.*

## REMOVED Requirements

### Requirement: Install checks the platform first and the schema once an Engine exists

**Reason**: replaced by "Install checks the platform first, then the schema of an existing Engine", without the scenarios about speaker labels (#1862).

**Migration**: none.

### Requirement: The CLI validates flags against Capabilities JSON instead of forwarding blindly

**Reason**: replaced by "The CLI validates flags against the describe document before a spawn", without the scenarios about speaker labels (#1862).

**Migration**: none.
