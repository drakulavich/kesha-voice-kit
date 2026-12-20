## MODIFIED Requirements

### Requirement: Russian and eleven more languages run on GigaAM when it is installed

With GigaAM installed, on Linux, Windows and darwin-arm64, a Transcription SHALL run on GigaAM when its language is Russian, Belarusian, Kazakh, Kyrgyz, Uzbek, Tajik, Azerbaijani, Georgian, Armenian, Bashkir, Tatar or Turkmen. The language is `--lang`'s primary subtag when given, otherwise the Audio language detection result when its confidence is at least 0.5. Every other language, an unknown one, and a run with `--speakers` are routed as if GigaAM were not installed.

#### Scenario: Maks transcribes a Russian voice note

- GIVEN Maks ran `kesha install --gigaam` and `note.ogg` holds Russian speech
- WHEN Maks runs `kesha note.ogg` and Audio language detection finds `be` at 0.62
- THEN the Transcription runs on GigaAM and the transcript is Russian text
- AND the process exits 0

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
- WHEN Audio language detection finds `ru` at 0.45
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

#### Scenario: Speaker labels

- GIVEN GigaAM is installed on an Apple Silicon Mac
- WHEN Maks runs `kesha --speakers meeting.m4a` on Russian speech
- THEN the Transcription runs on Parakeet and every Segment carries its Speaker

#### Scenario: Speech with no pause for over 30 seconds

- GIVEN GigaAM is installed and VAD finds one piece of speech 69 seconds long
- WHEN Maks transcribes the recording
- THEN the piece is transcribed in three parts of 23 seconds, and the text of all three is in the transcript
- AND the process exits 0

#### Scenario: Word timings

- WHEN Sona runs `kesha --json --timestamps note.ogg` on GigaAM
- THEN each Segment carries its `words`, and every word lies inside its Segment

#### Scenario: A CLI released before GigaAM

- GIVEN GigaAM is in the Model cache and an older CLI drives the new Engine, on any platform, with or without Cohere installed
- WHEN Ira runs `kesha --json note.ogg` on Russian speech
- THEN the Transcription runs on Parakeet
- AND the process exits 0

> *Technical Note — `route` in `rust/src/cli/transcribe.rs`; the language hint and
> its values: design.md D2, D3 of add-gigaam-asr. The Engine picks GigaAM only under
> `--asr auto-v2`, which the CLI passes to an Engine that lists `transcribe.gigaam`
> (`src/transcribe.ts`); the encoder per build, the 30-second parts and `--speakers`:
> design.md D3, D6, D7, D8 of gigaam-on-coreml.*
