## ADDED Requirements

### Requirement: Russian and eleven more languages run on GigaAM when it is installed

With GigaAM installed, a Transcription SHALL run on GigaAM when its language is Russian, Belarusian, Kazakh, Kyrgyz, Uzbek, Tajik, Azerbaijani, Georgian, Armenian, Bashkir, Tatar or Turkmen. The language is `--lang`'s primary subtag when given, otherwise the Audio language detection result when its confidence is at least 0.5. Every other language, and an unknown one, is routed as if GigaAM were not installed.

#### Scenario: Maks transcribes a Russian voice note

- GIVEN Maks ran `kesha install --gigaam` and `note.ogg` holds Russian speech
- WHEN Maks runs `kesha note.ogg` and Audio language detection finds `be` at 0.62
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

#### Scenario: GigaAM is not installed

- GIVEN GigaAM is not installed
- WHEN Maks transcribes Russian speech
- THEN the Transcription runs on Parakeet as before

> *Technical Note — `route` in `rust/src/cli/transcribe.rs`; the language hint and
> its values: design.md D2, D3 of add-gigaam-asr.*

### Requirement: GigaAM transcribes audio of any length within its window

A Transcription on GigaAM SHALL never give the model more than 400 s of audio at once. Without VAD installed, longer audio SHALL be cut into fixed windows, and an explicit `--no-vad` above 400 s SHALL be refused.

#### Scenario: A long recording without VAD

- GIVEN GigaAM is installed, VAD is not, and `lecture.ogg` is 20 minutes of Russian speech
- WHEN Ira runs `kesha lecture.ogg`
- THEN the transcript covers the whole recording
- AND stderr carries the `kesha install --vad` hint

#### Scenario: VAD is switched off for a long recording

- GIVEN the same recording
- WHEN Ira runs `kesha --no-vad lecture.ogg`
- THEN stderr carries `E_INVALID_ARG` naming the 400 s limit

#### Scenario: Word timings

- WHEN Sona runs `kesha --json --timestamps note.ogg` on GigaAM
- THEN each Segment carries its `words`, and every word lies inside its Segment

> *Technical Note — the limit is `max_audio_samples` of the model's config.json
> (6,400,319 samples at 16 kHz). The windowing is in `rust/src/transcribe/mod.rs`.*

## MODIFIED Requirements

### Requirement: The unsupported-language warning reads the Engine's speech-model languages

The CLI SHALL decide whether audio is in a language Kesha can transcribe from the languages each speech model lists in the Engine's `describe`, and SHALL keep no language list of its own.

#### Scenario: Maks transcribes a Russian note

- GIVEN Parakeet lists `ru` in `describe`
- WHEN Maks runs `kesha --json note.ogg` and audio lang-id finds `ru` at 0.98
- THEN no unsupported-language warning is printed

#### Scenario: Japanese audio on a Mac without Cohere

- GIVEN Cohere lists `ja`, Parakeet does not, and Cohere is not installed
- WHEN Maks runs `kesha --json memo.ogg` on Japanese speech detected at 0.99
- THEN stderr carries the unsupported-language warning with the `kesha install --cohere` hint
- AND the process exits 0

#### Scenario: Kazakh audio without GigaAM

- GIVEN GigaAM lists `kk`, Parakeet does not, and GigaAM is not installed
- WHEN Ira runs `kesha --json memo.ogg` on Kazakh speech detected at 0.99, and text detection names no language Parakeet lists
- THEN stderr carries the unsupported-language warning with the `kesha install --gigaam` hint
- AND the process exits 0

#### Scenario: Confident text detection in a supported language keeps the warning off

- GIVEN Parakeet lists `en` and not `ja`
- WHEN Ira runs `kesha --json clip.ogg`, audio lang-id finds `ja` at 0.99 and text detection finds `en` at 0.6
- THEN no unsupported-language warning is printed

#### Scenario: Audio detection below 0.95 never warns

- WHEN Ira runs `kesha --json clip.ogg` and audio lang-id finds a language no model lists at 0.90
- THEN no unsupported-language warning is printed

#### Scenario: A language the Engine added

- GIVEN an Engine whose Parakeet entry lists a language the CLI release never named
- WHEN Ira transcribes audio in that language
- THEN no unsupported-language warning is printed

> *Technical Note — lists: `rust/src/models/manifest.rs::asr_languages` (Parakeet)
> and the lists of Cohere's and GigaAM's languages in `rust/src/cli/transcribe.rs`, published
> as `asr.models` by `rust/src/capabilities.rs`; read by
> `src/language-routing.ts::unsupportedAudioLanguageWarning` and
> `src/asr-routing.ts`.*

### Requirement: Transcription picks the ASR model by the audio's language when Cohere is installed

On darwin-arm64 with Cohere Transcribe 2.0 Nano installed, a Transcription SHALL run on Cohere when its language is Arabic, Chinese, Japanese, Korean or Vietnamese, and as without Cohere for every other language and when the language is unknown. The language is `--lang`'s primary subtag when given, otherwise the Audio language detection result when its confidence is at least 0.8. Without Cohere installed, or on any other platform, no Transcription runs on Cohere.

#### Scenario: Maks transcribes a Japanese voice note

- GIVEN Maks ran `kesha install --cohere` on an Apple Silicon Mac and `memo.ogg` holds Japanese speech
- WHEN Maks runs `kesha memo.ogg`
- THEN the transcript is Japanese text in Japanese script
- AND no unsupported-language warning is printed
- AND the process exits 0

#### Scenario: Maks transcribes a Russian voice note with Cohere installed

- GIVEN Cohere is installed, GigaAM is not, and `note.ogg` holds Russian speech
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

> *Technical Note — routing: the Engine's `route` in
> `rust/src/cli/transcribe.rs` (`--asr auto`, the default), which reports its choice
> as an `asr` stderr event; the CLI reads it in `src/transcribe.ts` and fills
> `audioLanguage` from it. Model loading: `backend::create_backend_for` and
> `rust/src/backend/cohere.rs`.*

### Requirement: `--asr` forces the ASR model

The CLI SHALL accept `--asr parakeet`, `--asr cohere` and `--asr gigaam`. `--asr parakeet` SHALL run Parakeet for any language without pre-detection. `--asr cohere` SHALL run Cohere for any of its 14 languages, including the nine it shares with Parakeet (de, el, en, es, fr, it, nl, pl, pt), and without `--lang` let the model detect the language, with no Audio language detection before it. `--asr gigaam` SHALL run GigaAM for any of its 21 languages. Any other value is a usage error.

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

#### Scenario: Sona prefers GigaAM for English

- GIVEN GigaAM is installed and `talk.wav` holds English speech
- WHEN Sona runs `kesha --asr gigaam talk.wav`
- THEN the Transcription runs on GigaAM with no Audio language detection before it
- AND the process exits 0

#### Scenario: Ira forces GigaAM on a language it lacks

- WHEN Ira runs `kesha --asr gigaam --lang uk note.ogg`
- THEN stderr names `uk` as a language GigaAM does not transcribe, with error code `E_INVALID_ARG`
- AND the process exits 2 before any model loads

#### Scenario: GigaAM is forced but not installed

- GIVEN GigaAM is not installed
- WHEN Maks runs `kesha --asr gigaam memo.ogg`
- THEN the error code is `E_MODEL_MISSING` and the hint names `kesha install --gigaam`
- AND the process exits 1

#### Scenario: An unknown model name

- WHEN Ira runs `kesha --asr whisper memo.ogg`
- THEN stderr names the accepted values `parakeet`, `cohere` and `gigaam`, with error code `E_INVALID_ARG`
- AND the process exits 2

> *Technical Note — the value check and the platform check: `asrFlagError` in
> `src/asr-routing.ts`; the language check and `E_MODEL_MISSING`: `route` in
> `rust/src/cli/transcribe.rs`, which holds the lists of Cohere's and GigaAM's
> languages from their model cards.*
