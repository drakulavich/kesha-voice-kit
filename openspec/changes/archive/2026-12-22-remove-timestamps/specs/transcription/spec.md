## ADDED Requirements

### Requirement: Contradictory flag combinations are rejected

The CLI SHALL validate flag combinations before starting the Engine and exit 2
with one stderr line of the form `error [E_INVALID_ARG]: <message>` when the
request is contradictory.

The rejected combinations are: `--json` with `--toon`; `--format transcript`
combined with `--json` or `--toon`; `--include-errors` without `--json`/`--toon`; `--vad` with
`--no-vad`; an unknown `--format` value.

#### Scenario: Both JSON and TOON requested

- WHEN Ira runs `kesha --json --toon call.ogg`
- THEN stderr contains `error [E_INVALID_ARG]: --json and --toon are mutually exclusive`
- AND the process exits 2 without spawning the Engine

#### Scenario: Error records in plain-text mode

- WHEN Maks runs `kesha --include-errors call.ogg`
- THEN the CLI exits 2 telling him `--include-errors` requires `--json` or `--toon`, on a line carrying the `E_INVALID_ARG` code

### Requirement: The written-form pass reads the whole transcript

The written-form pass SHALL run once over the whole transcript, whichever way the Engine cut the audio, so a number split between two pieces of the audio is read as one. Text without a spoken-form number, money amount, date or time SHALL keep every word.

#### Scenario: A number is split between two pieces

- GIVEN a recording the Engine cuts between "two hundred" and "thirty two open pull requests"
- WHEN Ira transcribes it with the written-form pass requested
- THEN the transcript reads "232 open pull requests"
- AND the result does not depend on whether VAD, fixed windows or a single pass produced it

#### Scenario: The transcript contains nothing the pass recognizes

- GIVEN a transcript with no spoken-form number, money amount, date or time
- WHEN the written-form pass runs over it
- THEN no word is added, removed or rewritten
- AND leading, trailing and repeated whitespace may be normalized

> *Technical Note — `rust/src/transcribe/mod.rs::transcribe_with_options` calls `rust/src/transcribe/itn.rs::normalize_text` on the joined text.*

### Requirement: With GigaAM installed, its twelve languages run on it

With GigaAM installed, on Linux, Windows and darwin-arm64, a Transcription SHALL run on GigaAM when its language is Russian, Belarusian, Kazakh, Kyrgyz, Uzbek, Tajik, Azerbaijani, Georgian, Armenian, Bashkir, Tatar or Turkmen. `--lang`'s primary subtag names the language when given; without it, the next requirement decides. Every other file is routed as if GigaAM were not installed.

#### Scenario: Maks transcribes a Russian voice note

- GIVEN Maks ran `kesha install --gigaam` and `note.ogg` holds Russian speech
- WHEN Maks runs `kesha note.ogg` and Audio language detection gives `be` 0.44 and `ru` 0.30
- THEN the Transcription runs on GigaAM and the transcript is Russian text
- AND the process exits 0

#### Scenario: Several recordings at once on a Mac

- GIVEN GigaAM is installed on a Mac and macOS has not prepared its Core ML model yet
- WHEN an agent starts `kesha note.ogg` four times at once on Russian notes
- THEN each prints its transcript and exits 0

#### Scenario: Maks transcribes a Russian voice note on a Mac

- GIVEN Maks ran `kesha install --gigaam` on an Apple Silicon Mac and `note.ogg` holds Russian speech
- WHEN Maks runs `kesha note.ogg`
- THEN the Transcription runs on GigaAM and the transcript is Russian text
- AND the process exits 0

#### Scenario: Ira transcribes a Kazakh recording

- GIVEN GigaAM is installed and `call.wav` holds Kazakh speech
- WHEN Ira runs `kesha --json call.wav`
- THEN the Transcription runs on GigaAM
- AND no unsupported-language warning is printed

#### Scenario: Ukrainian and English stay on Parakeet

- GIVEN GigaAM is installed
- WHEN Maks transcribes a file whose language is detected as `uk` or `en` at 0.9
- THEN the Transcription runs on Parakeet

#### Scenario: An unsure detection

- GIVEN GigaAM is installed
- WHEN Audio language detection gives `ru` 0.45, with the twelve languages at 0.50 together, and the opening reads as English
- THEN the Transcription runs on Parakeet

#### Scenario: Ira names the language

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --lang ru-RU call.wav`
- THEN the Transcription runs on GigaAM, and Audio language detection does not run to pick the model
- AND English words in the speech are kept

#### Scenario: Maks keeps a Russian note on Parakeet

- GIVEN GigaAM is installed
- WHEN Maks runs `kesha --asr parakeet note.ogg` on Russian speech
- THEN the Transcription runs on Parakeet

#### Scenario: GigaAM is not installed

- GIVEN a file of GigaAM or of the VAD model is missing
- WHEN Maks transcribes Russian speech
- THEN the Transcription runs on Parakeet as before

#### Scenario: GigaAM and Cohere on one Mac

- GIVEN Maks installed both GigaAM and Cohere on an Apple Silicon Mac
- WHEN Maks transcribes a Russian note and then a Japanese one
- THEN the Russian note runs on GigaAM and the Japanese one on Cohere

#### Scenario: A CLI released before GigaAM

- GIVEN GigaAM is in the Model cache and an older CLI drives the new Engine on Linux or Windows
- WHEN Ira runs `kesha --json note.ogg` on Russian speech
- THEN the Transcription runs on Parakeet
- AND the process exits 0

## REMOVED Requirements

### Requirement: Conflicting or incomplete flag combinations are rejected

**Reason**: `--timestamps` is gone (#1864), and with it one combination and its scenario.
**Migration**: the rest is "Contradictory flag combinations are rejected".

### Requirement: Segment timestamps on demand

**Reason**: Kesha gives an agent the text of a voice message; timestamps serve subtitles and editing (#1864).
**Migration**: none. `--timestamps` fails with an error that says so (`cli-shell-integration`).

### Requirement: The written-form pass preserves Segment timing

**Reason**: the output has no Segments (#1864).
**Migration**: "The written-form pass reads the whole transcript".

### Requirement: With GigaAM installed, Russian and eleven more languages run on it

**Reason**: the scenario on word timings goes (#1864).
**Migration**: "With GigaAM installed, its twelve languages run on it", otherwise unchanged.
