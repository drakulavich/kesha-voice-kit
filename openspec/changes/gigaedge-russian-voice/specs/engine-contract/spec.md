## MODIFIED Requirements

### Requirement: `kesha-engine describe` publishes the protocol schema

Running `kesha-engine describe` SHALL print a single JSON object to stdout and exit 0, and that describe document SHALL be the only place the CLI learns what the Engine accepts. It SHALL carry `protocolVersion` (4), `backend`, `profile`, `commands` (each subcommand's flags and the feature gating each), `features`, `errors` (each Error code with title, category, retryability and origin), `warnings` (each Warning code with title) and, on builds that synthesize speech, `tts.languages`.

#### Scenario: Sona probes the Engine before calling `say`

- GIVEN the Engine is a build that synthesizes speech
- WHEN the CLI runs `kesha-engine describe`
- THEN the result has `protocolVersion: 4` and `features` contains `"tts"`
- AND `tts.languages` contains at least `{ code: "en", engines: ["kokoro"] }` and `{ code: "ru", engines: ["gigaedge"] }`

#### Scenario: A flag the Engine does not accept never reaches it

- GIVEN the Engine's schema lists `--speakers` under `transcribe` gated on `transcribe.diarize`
- AND `features` does not contain `transcribe.diarize`
- WHEN Ira runs `kesha meeting.ogg --speakers`
- THEN the CLI exits with `E_INVALID_ARG` naming darwin-arm64 as the platform that serves it
- AND no Engine subprocess is spawned

#### Scenario: Install pre-check runs before any Engine exists

- GIVEN no Engine is installed on a linux-x64 host
- WHEN Sona calls `install({ diarize: true })`
- THEN the CLI rejects with `E_UNSUPPORTED_PLATFORM` before downloading anything
- AND on a darwin-arm64 host whose installed Engine is a `portable` build, `install --diarize` is `E_INVALID_ARG` from the schema because `transcribe.diarize` is absent from `features`

#### Scenario: An optional flag on an Engine without its feature

- GIVEN the Engine advertises neither `tts.ru_acronym_expansion` nor `tts.en_acronym_expansion`
- WHEN Sona calls `say({ text: "NASA", noExpandAbbrev: true })`
- THEN the CLI omits `--no-expand-abbrev` from the argv and renders one `warn` event naming the flag
- AND synthesis proceeds and resolves with audio

> *Technical Note — Subcommand `Describe` in `rust/src/main.rs`; schema assembly, the gate table (`gate_rows()`) and the clap-parity test in `rust/src/protocol/describe.rs`; CLI validation in `src/engine/describe.ts`. The platform pre-check is `assertPlatformCanInstall` in `src/engine-install.ts`: `installEngine` runs it before taking the install lock or downloading anything, and `kesha install` runs it where the bare `Error` used to be — after `--plan` has returned, before the lock and the download — so `--diarize` off darwin-arm64 is `E_UNSUPPORTED_PLATFORM` with no Engine involved; a host with no published target is only refused when an engine download is actually needed (`getEngineBinaryName`), so a Nix or self-built engine still installs models there. The `whenUngated: drop` row for `--no-expand-abbrev` is the only place that flag's gate lives.*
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
> | `E_DIARIZE_TIMEOUT` | transcribe | **yes** | engine | Speaker diarization timed out |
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
> | `"tts.ru_acronym_expansion"` | `feature = "tts"` |
> | `"tts.en_acronym_expansion"` | `feature = "tts"` |
> | `"tts.ru_emphasis_marker"` | `feature = "tts"` |
> | `"tts.prosody_rate"` | `feature = "tts"` |
> | `"record.live"` | `darwin_native` |
> | `"record.live.auto-stop"` | `darwin_native` |
> | `"transcribe.diarize"` | `system_diarize` |
