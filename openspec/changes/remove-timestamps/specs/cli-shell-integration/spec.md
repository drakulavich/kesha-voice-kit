## MODIFIED Requirements

### Requirement: Unknown options are rejected before any command runs

The CLI SHALL reject an option that the invoked command (the transcription form or a subcommand) does not declare with exactly one stderr line, `error [E_INVALID_ARG]: unknown option <flag>`, naming what was removed for `--speakers`, `--diarize` and `--timestamps`, else the closest declared flag within the unknown-command edit-distance threshold, exit 2, and nothing on stdout, before any input is opened or any Engine is spawned. The value following an unknown option is never promoted to an input path.

#### Scenario: Ira misspells a flag that has a near miss

- WHEN Ira runs `kesha --include-error --json call.ogg`
- THEN stderr is exactly `error [E_INVALID_ARG]: unknown option --include-error (did you mean --include-errors?)`
- AND stdout is empty
- AND the process exits 2 without opening `call.ogg` or spawning the Engine

#### Scenario: Maks passes an unknown option with a value

- WHEN Maks runs `kesha --languge en call.ogg`
- THEN stderr names `--languge` as an unknown option
- AND `en` is not reported as a missing file
- AND the process exits 2

#### Scenario: A subcommand rejects the same way

- WHEN Ira runs `kesha say --voic en-am_michael "hello"`
- THEN stderr is `error [E_INVALID_ARG]: unknown option --voic (did you mean --voice?)`
- AND the process exits 2 without spawning the Engine

#### Scenario: Maks still asks for speaker labels

- WHEN Maks runs `kesha --json --speakers call.ogg`
- THEN stderr is exactly `error [E_INVALID_ARG]: unknown option --speakers (speaker labels were removed in 2.13.0)`
- AND stdout is empty
- AND the process exits 2 without opening `call.ogg` or spawning the Engine

#### Scenario: Ira's setup script still installs the speaker-label model

- WHEN Ira runs `kesha install --diarize` or `kesha init --yes --diarize`
- THEN stderr is exactly `error [E_INVALID_ARG]: unknown option --diarize (speaker labels were removed in 2.13.0)`
- AND the process exits 2 and nothing is downloaded

#### Scenario: Sona's script still asks for timestamps

- WHEN Sona runs `kesha --json --timestamps call.ogg`
- THEN stderr is exactly `error [E_INVALID_ARG]: unknown option --timestamps (timestamps were removed in 2.13.0)`
- AND stdout is empty
- AND the process exits 2 without opening `call.ogg` or spawning the Engine

#### Scenario: Declared spellings stay legal

- WHEN Maks runs `kesha --no-vad --lang en call.ogg`
- THEN no unknown-option error is raised, because `--no-vad` and `--lang` are declared and `en` is `--lang`'s value

> *Technical Note — `src/cli/options.ts::findUnknownOption` walks the raw argv
> against the invoked command's citty `args` (long names, their camelCase
> spellings, `--no-<boolean>`, single-letter aliases, `--help`/`--version`), skipping
> the value of a declared string flag and everything after `--`;
> `src/cli/dispatch.ts::runCli` calls `rejectUnknownOptions` after loading the
> command and before `runMain`. The suggestion reuses
> `src/suggest-command.ts::suggestCommand`. Pinned by the "unknown option"
> case in `tests/integration/cli-contracts.test.ts` and
> `tests/unit/cli-options.test.ts`. Rejecting before any input is opened keeps the
> cost of the error independent of the input.*
