## ADDED Requirements

### Requirement: `kesha-engine transcribe` prints the text and nothing else

`kesha-engine transcribe <file>` SHALL print the transcript and a newline to stdout. It SHALL have no option for another form of the payload, and the describe document SHALL list neither `json` under `transcribe` nor a feature for Segments or word timings. The CLI builds `--json` and `--toon` itself.

#### Scenario: Ira asks for JSON

- WHEN Ira runs `kesha --json note.ogg`
- THEN the Engine's argv has no `--json`, and the CLI prints the JSON result

#### Scenario: A CLI of 2.12 asks a newer Engine for timestamps

- GIVEN the CLI is 2.12.0 and the Engine 2.13.0
- WHEN Sona runs `kesha --json --timestamps note.ogg`
- THEN it fails with `E_INVALID_ARG`, `kesha-engine transcribe does not accept --json`, and no Transcription starts
- AND `kesha --json note.ogg` works

> *Technical Note — `rust/src/cli/args.rs::Commands::Transcribe`, `rust/src/capabilities.rs`. The protocol version stays 4 and `MIN_ENGINE_VERSION` stays 1.26.0: `describe` lists what an Engine takes.*

## MODIFIED Requirements

### Requirement: The CLI validates flags against the describe document before a spawn

Before spawning the Engine the CLI SHALL validate the full argv against the `commands` section of the describe document, with one generic check rather than a per-feature guard, and SHALL NOT forward any flag the schema does not list for that subcommand.

#### Scenario: A valid argv reaches the Engine unchanged

- GIVEN the Engine's schema lists `--vad` and `--itn` under `transcribe` with no absent gate
- WHEN Ira runs `kesha meeting.ogg --vad --itn`
- THEN the CLI passes both flags through to the Engine subprocess unchanged
- AND no validation error is reported

#### Scenario: Unknown flag not forwarded to install

- GIVEN the CLI's install command is invoked with `--format json`
- WHEN the CLI constructs the Engine argv for `kesha-engine install`
- THEN `--format` is absent from the argv because the schema does not list it under `install`
- AND the CLI does not need a hand-written list of install flags to know that

> *Technical Note — `validateArgv(argv, doc)` in `src/engine/describe.ts` replaced the hand-written `preflight*` / `assert*Supported` family; every production argv builder (`buildTranscribeArgs`, `buildEngineInstallArgs`, `buildSayArgs`, `buildRecordArgs`) meets it before a spawn, and `tests/unit/capabilities-pact.test.ts` drives each one against the published binaries’ recorded gate tables.*
