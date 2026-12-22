# Programmatic API Specification

## Purpose

`@drakulavich/kesha-voice-kit/core` is the programmatic interface for embedding
Kesha Voice Kit in Node.js/Bun applications and agent frameworks without
invoking the CLI directly. Sona uses it to transcribe audio, synthesize speech,
and install models inside her agent code. The Core API is a thin TypeScript
wrapper that spawns the Engine as a subprocess — the same Engine the CLI uses —
so behavior is identical to the CLI commands.

## Non-Goals

- The Core API does not provide streaming transcription; results are returned
  when the Engine subprocess exits.
- No built-in retry logic; callers handle transient failures.
- The Core API never downloads the Engine or models automatically
  (Never-auto-download rule); functions throw actionable errors when anything
  is missing.
- The CLI's output-format layer (`--json`, `--toon`, `--format`) is separate
  from the Core API; programmatic callers receive typed objects, not formatted
  strings (except via `toToon`).

## Requirements

### Requirement: Package exports map exposes `./core` as the programmatic entry point

The package SHALL export the programmatic API at the `"./core"` path, mapping
to `./src/lib.ts`. The default export (`"."`) maps to `./src/cli.ts` and is the
CLI entry; importing from `"."` does not give programmatic access to the Core
API.

#### Scenario: Sona imports the Core API

- WHEN Sona writes `import { transcribe } from "@drakulavich/kesha-voice-kit/core"`
- THEN the import resolves to `src/lib.ts`
- AND she receives the `transcribe` function, not the CLI runner

> *Technical Note — `package.json#exports`: `"./core": "./src/lib.ts"`,
> `".": "./src/cli.ts"`.*

### Requirement: `say(opts)` synthesizes speech and returns audio bytes

`say` SHALL accept a `SayOptions` object and return a `Promise<Uint8Array>`
containing the raw audio bytes (WAV IEEE-float mono by default, or the format
specified by `opts.format`). When `opts.out` is set, the Engine writes to the
file and the returned `Uint8Array` is empty. On any failure `say` SHALL throw a
`KeshaError` with the codes the scenarios below name; missing `text` counts as empty. Without `opts.voice` the voice SHALL be the one `kesha say`
picks for the same text and `lang` (tts-synthesis).

#### Scenario: Sona synthesizes a Russian reply

- GIVEN the Russian GigaEdge model is installed
- WHEN Sona calls `await say({ text: "Привет мир", voice: "ru-giga-m01" })`
- THEN the result is a non-empty `Uint8Array` of WAV audio bytes

#### Scenario: Sona names the language and no voice

- GIVEN the French voice is installed
- WHEN Sona calls `await say({ text: "Bonjour", lang: "fr" })`
- THEN `fr-ff_siwis` speaks

#### Scenario: Sona names a language without a voice

- WHEN Sona calls `await say({ text: "Guten Tag", lang: "de" })`
- THEN the promise rejects with a `KeshaError` (`err.code === "E_VOICE_UNKNOWN"`), as `kesha say --lang de` fails

#### Scenario: Empty text throws immediately

- WHEN Sona calls `await say({ text: "" })`
- THEN the promise rejects with a `KeshaError`
- AND `err.exitCode === 2`
- AND `err.code === "E_TEXT_EMPTY"`

#### Scenario: Text too long throws immediately

- WHEN Sona calls `await say({ text: "x".repeat(5001) })`
- THEN the promise rejects with a `KeshaError`
- AND `err.exitCode === 5`
- AND `err.code === "E_TEXT_TOO_LONG"`

#### Scenario: Engine not installed throws actionable error

- GIVEN `kesha install` has not been run
- WHEN Sona calls `await say({ text: "hello" })`
- THEN the promise rejects with a `KeshaError` (`err.code === "E_ENGINE_SPAWN"`,
  `err.exitCode === 1`)
- AND its message carries an actionable setup hint ending in `--tts` — the verb
  is `kesha init` when stdin, stdout and stderr are terminals and `kesha install` otherwise

#### Scenario: Writing to a file

- WHEN Sona calls `await say({ text: "hello", out: "/tmp/hello.wav" })`
- THEN the file `/tmp/hello.wav` is written with WAV audio
- AND the returned `Uint8Array` is empty

#### Scenario: Text with a NUL byte throws immediately

- WHEN Sona calls `await say({ text: "hel\u0000lo" })`
- THEN the promise rejects with a `KeshaError`
- AND `err.exitCode === 2`
- AND `err.code === "E_INVALID_ARG"`

#### Scenario: Acronym expansion cannot be turned off on an older Engine

- GIVEN the Engine does not advertise `tts.en_acronym_expansion`
- WHEN Sona calls `await say({ text: "NASA", noExpandAbbrev: true })`
- THEN the flag is dropped and one `warn` event is rendered
- AND the promise resolves with audio rather than rejecting

> *Technical Note — `say` in `src/synth.ts`, wrapped by `src/lib.ts::say`; it is `sayRouted`, which the
> CLI and the MCP server call, without the voice id (#1868).
> `MAX_TEXT_CHARS = 5000` Unicode code points; the text pre-flight is `validateSayText`, which the
> CLI runs too. Engine-not-installed throws `E_ENGINE_SPAWN` with exit code 1;
> its message embeds `installHint("--tts")` (`src/install-hint.ts`) — `kesha init
> --tts` when stdin, stdout and stderr are all terminals, `kesha install --tts` otherwise — and it
> carries no separate `hint`, because `kesha say` prints the same error and its
> output does not change. The `noExpandAbbrev` drop is schema-driven in
> `src/engine/describe.ts::validateArgv`, per the `whenUngated: drop` rule of the
> `describe` schema (engine-contract, protocol-v4).*

### Requirement: `toToon(results)` encodes a result array as TOON

`toToon` SHALL accept a `TranscribeResult[]` and return a TOON-encoded string
identical to what `kesha --toon` would produce. The string is losslessly
decodable via `@toon-format/toon`'s `decode()` back to the same array. An
optional second argument (`TranscribeErrorRecord[]`) SHALL switch the output to
the `{ results, errors }` envelope `kesha --toon --include-errors` prints.

#### Scenario: Sona formats results for an LLM context window

- GIVEN `results` is an array of `TranscribeResult` objects from multiple files
- WHEN Sona calls `toToon(results)`
- THEN the returned string is 30–60% shorter than the JSON equivalent
- AND `decode(toToon(results))` equals the original `results` array

> *Technical Note — `src/toon.ts::formatToonOutput` is re-exported under the
> public name `src/lib.ts::toToon`.*

### Requirement: Exported types cover the full public surface

The Core API SHALL export the following TypeScript types: `TranscribeResult`, `TranscribeOptions`, `TranscribeErrorRecord`, `TranscribeJsonOutput`, `SayOptions`, `InstallOptions`, `EngineDescription`, `VadMode`, and the class `KeshaError`. These SHALL NOT change shape without a major version bump, except that 2.13.0 removed the speaker, timestamp and Segment parts by the maintainer's decision (#1862, #1864).

#### Scenario: Sona types her wrapper function

- WHEN Sona writes `import type { SayOptions, InstallOptions } from "@drakulavich/kesha-voice-kit/core"`
- THEN the TypeScript compiler resolves both types without error

#### Scenario: A removed type is imported

- WHEN Sona writes `import type { TranscriptionSegment } from "@drakulavich/kesha-voice-kit/core"`
- THEN the TypeScript compiler reports that the module has no such export

> *Technical Note — `src/lib.ts`; `TranscriptionSegment` and `WordTiming` leave (#1864), as `TranscriptionOutput` and `SayError` did when `InstallOptions` and `EngineDescription` (an alias of `src/engine/describe.ts::DescribeDocument`) joined. `hasErrorRecords`, the type guard for `TranscribeJsonOutput`, stays exported.*

### Requirement: Never-auto-download — all functions throw when prerequisites are missing

No Core API function other than `install` SHALL download the Engine or models.
When a prerequisite is absent, the function SHALL reject with a `KeshaError`
that names the `kesha install` command needed to fix the situation: in its
`hint` for `transcribe` and `capabilities`, in its message for `say`, as
`kesha say` prints it.

#### Scenario: Transcribing without the Engine installed

- GIVEN the Engine binary has never been downloaded
- WHEN Sona calls `await transcribe("note.ogg")`
- THEN the promise rejects with a `KeshaError` whose `code` is `E_ENGINE_SPAWN`
  and whose `hint` names `kesha install`

#### Scenario: Transcribing with the Engine installed downloads nothing

- GIVEN the Engine and ASR models are installed and `note.ogg` exists
- WHEN Sona calls `await transcribe("note.ogg")`
- THEN the call resolves without contacting GitHub Releases or HuggingFace

> *Technical Note — the describe lookup in `src/engine.ts::getDescribe` and the
> spawn in `src/engine/spawn.ts::runEngineProcess` both throw `E_ENGINE_SPAWN`
> with `spawnHint()` — "run `kesha install`", or, when `KESHA_ENGINE_BIN` is set,
> a hint to fix that path. The CLI's own transcribe gate,
> `src/transcribe.ts::validateTranscribeRequest`, keeps its `bun add -g` +
> `installHint()` block; the Core API does not run it.*

### Requirement: `transcribe(path, opts?)` returns a `TranscribeResult`

`transcribe` SHALL accept an audio file path and optional `TranscribeOptions` and SHALL resolve to a `TranscribeResult` (one file under `kesha --json`) whose `file` is the given path, `text` the transcript, `lang` the language the CLI-side text detector names (empty when none clears the confidence floor). The result SHALL have no `segments`. Engine events SHALL NOT reach the caller's stderr; CLI-side warnings (truncated WAV, dropped flag) SHALL.

#### Scenario: Sona transcribes a voice note

- GIVEN the Engine and ASR models are installed and `note.ogg` exists
- WHEN Sona calls `const r = await transcribe("note.ogg")`
- THEN `r.text` is the transcript and `r.file` is `"note.ogg"`
- AND `r` has no `segments`
- AND nothing appears on the caller's stderr

#### Scenario: Truncated WAV

- GIVEN `half.wav`'s header declares 1.0 s of audio and the file holds 0.5 s
- WHEN Sona calls `await transcribe("half.wav")`
- THEN the promise resolves with the transcript of the part present
- AND the caller's stderr holds exactly one line: `warning: half.wav is truncated: its header declares 1.0 s of audio but the file holds 0.5 s; transcribing the part present`

#### Scenario: Timestamps requested

- WHEN Sona calls `await transcribe("note.ogg", { timestamps: true })` from JavaScript
- THEN the promise resolves with the transcript, and the result has no `segments`
- AND in TypeScript `timestamps` is a type error

#### Scenario: File does not exist

- WHEN Sona calls `await transcribe("ghost.ogg")`
- THEN the promise rejects with a `KeshaError` whose `code` is `E_INPUT_NOT_FOUND`

#### Scenario: Path is a directory

- WHEN Sona calls `await transcribe("recordings/")` and `recordings` is a directory
- THEN the promise rejects with a `KeshaError` whose `code` is `E_INVALID_ARG`
- AND no Engine is spawned

> *Technical Note — `src/lib.ts::transcribe` runs `src/transcribe.ts::assertAudioFileArgument`, then `transcribeRouted`, then `src/language-routing.ts::detectTextLanguageFallback` and `routeLanguage`. Before the spawn it writes `src/transcribe.ts::truncatedWavWarning` to stderr with `src/log.ts::log`. The Engine's audio language ID and the macOS text detector stay CLI-only: each is another Engine spawn, and each warns on the caller's stderr when it fails.*

### Requirement: `transcribe` rejects with the Error code of the side that failed

`transcribe` SHALL reject with a `KeshaError` whose `code` is `E_INPUT_NOT_FOUND` before spawning the Engine when the file does not exist, and `E_INVALID_ARG` when the path is a directory. When the Engine fails, it SHALL reject with the Engine's Error code.

#### Scenario: A readable file is handed to the Engine

- GIVEN the Engine and ASR models are installed and `note.ogg` exists
- WHEN Sona calls `await transcribe("note.ogg")`
- THEN the Engine is spawned and the promise resolves

#### Scenario: The Engine cannot decode the file

- GIVEN `broken.ogg` exists but holds no decodable audio
- WHEN Sona calls `await transcribe("broken.ogg")`
- THEN the promise rejects with a `KeshaError` whose `code` is `E_BAD_AUDIO`, the code the Engine reported

> *Technical Note — the path checks are `src/transcribe.ts::assertAudioFileArgument`; Engine failures surface through `KeshaError` in `src/engine/events.ts`.*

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

### Requirement: Every rejection is a `KeshaError`

Every promise the Core API returns SHALL reject with a `KeshaError` carrying `code` (a published Error code), `hint` when a remedy is known, and `exitCode` and `stderr` whenever an Engine subprocess ran or a pre-flight assigned an Exit code; no Core API function SHALL reject with a bare `Error`. A failure nothing coded SHALL reject as `E_INTERNAL` carrying the original message.

#### Scenario: A successful call raises nothing

- GIVEN the Engine and ASR models are installed and `note.ogg` exists
- WHEN Sona calls `await transcribe("note.ogg")`
- THEN the promise resolves to a `TranscribeResult`
- AND the promise does not reject

#### Scenario: Engine failure surfaces its code

- GIVEN the ASR model is not installed
- WHEN Sona calls `await transcribe("note.ogg")`
- THEN the rejection is a `KeshaError` with `code` `E_MODEL_MISSING` and a `hint` naming `kesha install`

#### Scenario: A CLI-side failure uses the same type

- WHEN Sona calls `await transcribe("ghost.ogg")`
- THEN the rejection is a `KeshaError` with `code` `E_INPUT_NOT_FOUND`
- AND `message` contains `ghost.ogg`

#### Scenario: An uncoded failure is still coded

- GIVEN the Engine's model install exits non-zero without an error event
- WHEN Sona calls `await install()`
- THEN the rejection is a `KeshaError` with `code` `E_INTERNAL`
- AND `message` carries the exit status

#### Scenario: Exit codes survive the rename

- GIVEN `say` is called with empty `text`
- WHEN the promise rejects
- THEN the rejection is a `KeshaError` with `code` `E_TEXT_EMPTY` and `exitCode` `2`

> *Technical Note — `KeshaError` in `src/engine/events.ts`; `src/lib.ts` wraps each exported async function so a non-`KeshaError` rejection becomes `E_INTERNAL`, the one catch-all the Engine publishes with origin `both` (`tests/unit/capabilities-pact.test.ts`). `SayError` (`src/synth.ts`) is removed.*

## Open Issues

- `say()` always passes `text` via stdin to the Engine subprocess; the
  `SayOptions.text` field is required for programmatic callers because `say()`
  does not forward the host process's stdin. This asymmetry from the CLI is not
  surfaced in the type; it is documented only in the JSDoc comment.
- `install` does not expose a progress callback; callers cannot observe
  download progress except via stderr parsing.
