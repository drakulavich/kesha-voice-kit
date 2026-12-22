## ADDED Requirements

### Requirement: `--asr` names the ASR model

The CLI SHALL accept `--asr parakeet`, `--asr cohere` and `--asr gigaam`; any other value is a usage error. The named model SHALL run without Audio language detection to pick it. Cohere SHALL run any of its 14 languages, including the nine it shares with Parakeet (de, el, en, es, fr, it, nl, pl, pt). Cohere without `--lang`, and GigaAM always, SHALL detect the language themselves.

#### Scenario: Sona prefers Cohere for English

- GIVEN Cohere is installed and `talk.wav` holds English speech
- WHEN Sona runs `kesha --asr cohere talk.wav`
- THEN the Transcription runs on Cohere
- AND the process exits 0

#### Scenario: Ira forces Cohere on a language it lacks

- WHEN Ira runs `kesha --asr cohere --lang ru note.ogg`
- THEN stderr names `ru` as a language Cohere does not transcribe, with error code `E_INVALID_ARG`
- AND the process exits 2 before any model loads

#### Scenario: Cohere is forced but not installed

- GIVEN Cohere is not installed on darwin-arm64
- WHEN Maks runs `kesha --asr cohere memo.ogg`
- THEN the error code is `E_MODEL_MISSING` and the hint names `kesha install --cohere`
- AND the process exits 1

#### Scenario: Cohere is forced on Linux

- GIVEN Ira runs on Linux
- WHEN Ira runs `kesha --asr cohere memo.ogg`
- THEN the error code is `E_UNSUPPORTED_PLATFORM`
- AND the process exits 1

#### Scenario: An unknown model name

- WHEN Ira runs `kesha --asr whisper memo.ogg`
- THEN stderr names the accepted values `parakeet`, `cohere` and `gigaam`, with error code `E_INVALID_ARG`
- AND the process exits 2

#### Scenario: Maks only speaks Russian

- GIVEN GigaAM is installed and `note.ogg` holds Russian speech
- WHEN Maks runs `kesha --json --asr gigaam note.ogg`
- THEN the text is the one GigaAM gives after Audio language detection
- AND the result holds `"asr": {"model": "gigaam", "reason": "asked"}`

#### Scenario: GigaAM is named but not installed

- GIVEN a file of GigaAM or of the VAD model is missing
- WHEN Ira runs `kesha --asr gigaam note.ogg`
- THEN the error code is `E_MODEL_MISSING` and the message names `kesha install --gigaam`
- AND the process exits 1

> *Technical Note — the value check: `resolveAsr` in `src/asr-routing.ts`;
> the platform check: `src/transcribe.ts::transcribeWithSegments`; the language check and `E_MODEL_MISSING`: `route` in
> `rust/src/cli/transcribe.rs`, which holds the list of Cohere's languages from
> the model card.*

### Requirement: With GigaAM installed, Russian and eleven more languages run on it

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

#### Scenario: Word timings

- WHEN Sona runs `kesha --json --timestamps note.ogg` on GigaAM
- THEN each Segment carries its `words`, and every word lies inside its Segment

#### Scenario: A CLI released before GigaAM

- GIVEN GigaAM is in the Model cache and an older CLI drives the new Engine on Linux or Windows
- WHEN Ira runs `kesha --json note.ogg` on Russian speech
- THEN the Transcription runs on Parakeet
- AND the process exits 0

## MODIFIED Requirements

### Requirement: Conflicting or incomplete flag combinations are rejected

The CLI SHALL validate flag combinations before starting the Engine and exit 2
with one stderr line of the form `error [E_INVALID_ARG]: <message>` when the
request is contradictory.

The rejected combinations are: `--json` with `--toon`; `--format transcript`
combined with `--json` or `--toon`; `--timestamps` without `--json`/`--toon`; `--include-errors` without `--json`/`--toon`; `--vad` with
`--no-vad`; an unknown `--format` value.

#### Scenario: Both JSON and TOON requested

- WHEN Ira runs `kesha --json --toon call.ogg`
- THEN stderr contains `error [E_INVALID_ARG]: --json and --toon are mutually exclusive`
- AND the process exits 2 without spawning the Engine

#### Scenario: Timestamps in plain-text mode

- WHEN Maks runs `kesha --timestamps call.ogg`
- THEN the CLI exits 2 telling him `--timestamps` requires `--json` or `--toon`, on a line carrying the `E_INVALID_ARG` code

### Requirement: Without `--lang`, the group of languages decides for GigaAM

With GigaAM installed and neither `--asr` nor `--lang`, a Transcription SHALL run on GigaAM when the Audio language detection probabilities of its twelve languages add up to at least 0.6. Below that, unless a language outside the twelve has at least 0.8, Parakeet SHALL transcribe the opening, and the Transcription SHALL run on GigaAM when that text has Russian letters.

#### Scenario: What the opening is

- GIVEN GigaAM is installed and detection is unsure
- WHEN the VAD model finds the first speech between 5 and 60 seconds
- THEN the opening is the 10 seconds from there
- AND in any other case, or when the search fails, it is the first 10 seconds of the file

#### Scenario: A podcast opens with music

- GIVEN GigaAM is installed
- WHEN Maks transcribes a Russian podcast whose first word is at 17 seconds, detection is unsure, and Parakeet writes Russian text for the 10 seconds from there
- THEN the Transcription runs on GigaAM

#### Scenario: What counts as Russian letters

- GIVEN GigaAM is installed and detection is unsure
- WHEN more than half of the words that hold a letter hold a Cyrillic one, none of `і ї є ґ` occurs, every `ъ` stands before `е ё ю я`, and, if detection's top language is `bg`, at least one of `ы э ё` occurs, all of them in either case
- THEN the text has Russian letters and the Transcription runs on GigaAM
- AND any other text, such as "Привет hello", leaves it on Parakeet

#### Scenario: The votes split between Russian and Belarusian

- GIVEN GigaAM is installed
- WHEN Maks transcribes a note that detection gives `be` 0.44 and `ru` 0.30
- THEN the Transcription runs on GigaAM and Parakeet does not run

#### Scenario: A short Russian note labelled Lithuanian

- GIVEN GigaAM is installed
- WHEN Maks transcribes a Russian note that detection gives `lt` 0.62, and Parakeet writes Russian text for its opening
- THEN the Transcription runs on GigaAM

#### Scenario: English with a Russian accent

- GIVEN GigaAM is installed
- WHEN Maks transcribes an English note that detection gives `be` 0.42, with the twelve languages at 0.55 together, and its opening reads as English
- THEN the Transcription runs on Parakeet

#### Scenario: Unsure Ukrainian and Bulgarian

- GIVEN GigaAM is installed, and no language has 0.8 or more
- WHEN the opening reads "Привіт, як справи", or detection's top language is `bg` and it reads "Здравей, как си"
- THEN the Transcription runs on Parakeet

#### Scenario: Bulgarian under another label

- GIVEN GigaAM is installed
- WHEN detection gives a Bulgarian recording `sl` 0.60, and its opening reads "Той е първи"
- THEN the Transcription runs on Parakeet

#### Scenario: Detection is sure of another language

- GIVEN GigaAM is installed
- WHEN detection gives a language outside GigaAM's twelve 0.8 or more
- THEN the Transcription runs on the model it would run on without GigaAM, and nothing is transcribed twice

#### Scenario: A long unsure recording

- GIVEN GigaAM is installed and detection is unsure about an hour-long recording
- WHEN Maks transcribes it
- THEN Parakeet transcribes at most 10 seconds of it before the model is picked

#### Scenario: The second look fails

- GIVEN GigaAM is installed and detection is unsure
- WHEN the opening gives no text, or transcribing it fails
- THEN the Transcription runs on Parakeet

> *Technical Note — `route` in `rust/src/cli/transcribe.rs`; the language hint and
> its values: design.md D2, D3 of add-gigaam-asr. The encoder per build and an older CLI on a Mac:
> design.md D3, D6 of gigaam-on-coreml. The sum, the second look and
> its letters: design.md D1 to D4 of route-by-language-group. The opening:
> design.md of read-the-first-speech.*

## REMOVED Requirements

### Requirement: `--asr` forces the ASR model

**Reason**: replaced by "`--asr` names the ASR model", without the scenarios about speaker labels (#1862).

**Migration**: none.

### Requirement: Russian and eleven more languages run on GigaAM when it is installed

**Reason**: replaced by "With GigaAM installed, Russian and eleven more languages run on it", without the scenarios about speaker labels (#1862).

**Migration**: none.
