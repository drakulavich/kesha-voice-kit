## ADDED Requirements

### Requirement: Transcription picks the ASR model by the audio's language when Cohere is installed

On darwin-arm64 with Cohere Transcribe 2.0 Nano installed, a Transcription SHALL run on Cohere when its language is Arabic, Chinese, Japanese, Korean or Vietnamese, and on Parakeet for every other language and when the language is unknown. The language is `--lang`'s primary subtag when given, otherwise the Audio language detection result when its confidence is at least 0.8. Without Cohere installed, or on any other platform, every Transcription runs on Parakeet as before.

#### Scenario: Maks transcribes a Japanese voice note

- GIVEN Maks ran `kesha install --cohere` on an Apple Silicon Mac and `memo.ogg` holds Japanese speech
- WHEN Maks runs `kesha memo.ogg`
- THEN the transcript is Japanese text in Japanese script
- AND no unsupported-language warning is printed
- AND the process exits 0

#### Scenario: Maks transcribes a Russian voice note with Cohere installed

- GIVEN Cohere is installed and `note.ogg` holds Russian speech
- WHEN Maks runs `kesha note.ogg`
- THEN the Transcription runs on Parakeet and the transcript is Russian text

#### Scenario: Japanese audio without Cohere installed

- GIVEN Cohere is not installed and `memo.ogg` holds Japanese speech
- WHEN Maks runs `kesha memo.ogg`
- THEN the Transcription runs on Parakeet
- AND stderr carries the unsupported-language warning, which names `kesha install --cohere`

#### Scenario: Ira names the language

- GIVEN Cohere is installed and `call.wav` holds Korean speech
- WHEN Ira runs `kesha --lang ko-KR call.wav`
- THEN the Transcription runs on Cohere with language `ko` and Audio language detection does not run before it

> *Technical Note — routing: `resolveAsrModel` in `src/asr-routing.ts`; the
> pre-detection reuses `detectAudioLanguageEngine` (`src/engine.ts`) and its
> result fills `audioLanguage`. Engine side: `--asr`/`--lang` on `transcribe`
> (`rust/src/cli/args.rs`), `backend::create_backend_for` and
> `rust/src/backend/cohere.rs`.*

### Requirement: `--asr` forces the ASR model

The CLI SHALL accept `--asr parakeet` and `--asr cohere`. `--asr parakeet` SHALL run Parakeet for any language without pre-detection. `--asr cohere` SHALL run Cohere for any of its 14 languages, including the nine it shares with Parakeet (de, el, en, es, fr, it, nl, pl, pt), and without `--lang` let the model detect the language, with no Audio language detection before it. Any other value is a usage error.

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
- THEN stderr names the accepted values `parakeet` and `cohere`, with error code `E_INVALID_ARG`
- AND the process exits 2

> *Technical Note — flag parsing and the usage errors: `src/cli/main.ts`
> and `resolveAsrModel` in `src/asr-routing.ts`. The only list of Cohere's
> languages: `COHERE_ONLY_LANGUAGES` and `SHARED_LANGUAGES` there, from the
> model card; the Engine passes `--lang` through unchecked.*
