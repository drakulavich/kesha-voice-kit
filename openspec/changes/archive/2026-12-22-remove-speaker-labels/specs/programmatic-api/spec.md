## ADDED Requirements

### Requirement: `install(opts?)` is the only programmatic installer

The Core API SHALL expose `install(opts?)`, which performs what `kesha install` performs with the flags of the same names: `tts` (language codes, default none), `vad`, `cohere`, `gigaam`, `noCache`, `backend` (`"coreml"` or `"onnx"`) and `engineVersion`. It SHALL make the refusals `kesha install` makes before any download, with the same Error codes, and SHALL be the only exported function that downloads anything.

#### Scenario: Sona installs the Engine and English TTS from her setup script

- WHEN Sona calls `await install({ tts: ["en"] })`
- THEN the Engine binary and the English TTS models are present in the Model cache
- AND subsequent `transcribe` and `say` calls succeed

#### Scenario: Sona installs with no options

- WHEN Sona calls `await install()`
- THEN the Engine binary and the ASR models are present in the Model cache

#### Scenario: Cohere requested where it cannot be served

- GIVEN the platform is not darwin-arm64
- WHEN Sona calls `await install({ cohere: true })`
- THEN the promise rejects with a `KeshaError` whose `code` is `E_UNSUPPORTED_PLATFORM`
- AND nothing was downloaded

#### Scenario: A malformed Engine version

- WHEN Sona calls `await install({ engineVersion: "latest" })`
- THEN the promise rejects with a `KeshaError` whose `code` is `E_INVALID_ARG`
- AND nothing was downloaded

> *Technical Note — Wraps `installEngine` in `src/engine-install.ts`, after the refusals `src/cli/install.ts` makes: `resolveEngineVersionFlag`, `unavailableBackendRefusal`, and the TTS language check against the Engine's list or `installableTtsLangs()`. The platform pre-check stays where it is, per the engine-contract rule that platform pre-checks precede schema validation (protocol-v4): with no Engine on disk there is no describe document to validate against, so the platform pre-check reports `E_UNSUPPORTED_PLATFORM` (`assertPlatformCanInstall`) rather than `E_INVALID_ARG`. `--plan` has no counterpart: it installs nothing.*

### Requirement: `capabilities()` returns the Engine's describe document

The Core API SHALL expose `capabilities()`, resolving to the describe document of the installed Engine (`EngineDescription`), so Sona can feature-gate her agent without spawning the Engine herself. Changing the returned object SHALL NOT change what later calls see.

#### Scenario: Sona checks for Cohere before offering it

- GIVEN a darwin-arm64 Engine is installed
- WHEN Sona calls `await capabilities()`
- THEN `features` contains `transcribe.cohere` and `profile` is `darwin`

#### Scenario: No Engine installed

- GIVEN the Engine binary is absent
- WHEN Sona calls `await capabilities()`
- THEN the promise rejects with a `KeshaError` whose `code` is `E_ENGINE_SPAWN` and whose `hint` names `kesha install`

> *Technical Note — Reads through the describe document `src/engine.ts::getDescribe` caches per binary identity, and returns a `structuredClone` of it.*

## MODIFIED Requirements

### Requirement: `transcribe(path, opts?)` returns a `TranscribeResult`

`transcribe` SHALL accept an audio file path and optional `TranscribeOptions` and SHALL resolve to a `TranscribeResult` (one file under `kesha --json`) whose `file` is the given path, `text` the transcript, `lang` the language the CLI-side text detector names (empty when none clears the confidence floor), and `segments` present only when `opts.timestamps` was set. Engine events SHALL NOT reach the caller's stderr; CLI-side warnings (truncated WAV, dropped flag) SHALL.

#### Scenario: Sona transcribes a voice note

- GIVEN the Engine and ASR models are installed and `note.ogg` exists
- WHEN Sona calls `const r = await transcribe("note.ogg")`
- THEN `r.text` is the transcript and `r.file` is `"note.ogg"`
- AND `r.segments` is undefined
- AND nothing appears on the caller's stderr

#### Scenario: Truncated WAV

- GIVEN `half.wav`'s header declares 1.0 s of audio and the file holds 0.5 s
- WHEN Sona calls `await transcribe("half.wav")`
- THEN the promise resolves with the transcript of the part present
- AND the caller's stderr holds exactly one line: `warning: half.wav is truncated: its header declares 1.0 s of audio but the file holds 0.5 s; transcribing the part present`

#### Scenario: Timestamps requested

- WHEN Sona calls `await transcribe("note.ogg", { timestamps: true })`
- THEN the result's `segments` is an array of `TranscriptionSegment`

#### Scenario: File does not exist

- WHEN Sona calls `await transcribe("ghost.ogg")`
- THEN the promise rejects with a `KeshaError` whose `code` is `E_INPUT_NOT_FOUND`

#### Scenario: Path is a directory

- WHEN Sona calls `await transcribe("recordings/")` and `recordings` is a directory
- THEN the promise rejects with a `KeshaError` whose `code` is `E_INVALID_ARG`
- AND no Engine is spawned

> *Technical Note — `src/lib.ts::transcribe` runs `src/transcribe.ts::assertAudioFileArgument`, then `transcribeWithSegments`, then `src/language-routing.ts::detectTextLanguageFallback` and `routeLanguage`. Before the spawn it writes `src/transcribe.ts::truncatedWavWarning` to stderr with `src/log.ts::log`. The Engine's audio language ID and the macOS text detector stay CLI-only: each is another Engine spawn, and each warns on the caller's stderr when it fails. `transcribeWithTimestamps` and the alias `transcribeWithSegments` are removed by this change.*

## REMOVED Requirements

### Requirement: `install(opts?)` is the one programmatic installer

**Reason**: replaced by "`install(opts?)` is the only programmatic installer", without the scenarios about speaker labels (#1862).

**Migration**: none.

### Requirement: `capabilities()` exposes the Engine's schema

**Reason**: replaced by "`capabilities()` returns the Engine's describe document", without the scenarios about speaker labels (#1862).

**Migration**: none.
