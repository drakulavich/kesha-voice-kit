## MODIFIED Requirements

### Requirement: Exported types cover the full public surface

The Core API SHALL export the following TypeScript types: `TranscribeResult`, `TranscribeOptions`, `TranscribeErrorRecord`, `TranscribeJsonOutput`, `SayOptions`, `InstallOptions`, `EngineDescription`, `VadMode`, and the class `KeshaError`. These SHALL NOT change shape without a major version bump, except that 2.13.0 removed the speaker, timestamp and Segment parts by the maintainer's decision (#1862, #1864).

#### Scenario: Sona types her wrapper function

- WHEN Sona writes `import type { SayOptions, InstallOptions } from "@drakulavich/kesha-voice-kit/core"`
- THEN the TypeScript compiler resolves both types without error

#### Scenario: A removed type is imported

- WHEN Sona writes `import type { TranscriptionSegment } from "@drakulavich/kesha-voice-kit/core"`
- THEN the TypeScript compiler reports that the module has no such export

> *Technical Note — `src/lib.ts`; `TranscriptionSegment` and `WordTiming` leave (#1864), as `TranscriptionOutput` and `SayError` did when `InstallOptions` and `EngineDescription` (an alias of `src/engine/describe.ts::DescribeDocument`) joined. `hasErrorRecords`, the type guard for `TranscribeJsonOutput`, stays exported.*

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
