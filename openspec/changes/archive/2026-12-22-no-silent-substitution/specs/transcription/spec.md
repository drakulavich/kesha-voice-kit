## ADDED Requirements

### Requirement: Kesha makes no silent substitution

A speech model or a language the command names SHALL be the one that runs, or the run SHALL fail with an Error code and a hint. A speech model Kesha picks SHALL be shown with its reason where the output names it (`asr`, `--verbose`, the `kesha serve` log line). When the Language detection (audio) that picks the model fails, the run SHALL go on with one warning on stderr and in `warnings`.

#### Scenario: Ira names what Kesha can do

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --json --lang kk call.wav`
- THEN the result holds `"asr": {"model": "gigaam", "reason": "lang"}` and no `warnings`

#### Scenario: The detection fails

- GIVEN GigaAM is installed and the lang-id model fails on `note.ogg`
- WHEN Maks runs `kesha note.ogg`, or `kesha --json note.ogg`
- THEN the Transcription runs on Parakeet and the process exits 0
- AND stderr says that Audio language detection failed and names `kesha install`

> *Technical Note — `route` and `execute` in `rust/src/cli/transcribe.rs`; design D1, D5.*

### Requirement: `--lang` is final

`kesha <file> --lang <code>` SHALL take the code's primary subtag, in any case and with `_` read as `-`, as the language of the audio: it picks the model, no Language detection (audio) runs, and no warning compares it with the audio or the text. A language that no model of the run transcribes SHALL fail before any model loads, with `E_MODEL_MISSING` when `kesha install` adds the model, `E_UNSUPPORTED_PLATFORM` when only another platform has it, else `E_INVALID_ARG`.

#### Scenario: Maks names Russian

- GIVEN GigaAM is installed
- WHEN Maks runs `kesha --json --lang RU_ru note.ogg`
- THEN the Transcription runs on GigaAM and the result has no `audioLanguage`

#### Scenario: The speech is in another language

- WHEN Ira runs `kesha --lang en ru.ogg` on Russian speech
- THEN the transcript is printed, stderr carries no language warning, and the process exits 0

#### Scenario: The model for the language is not installed

- GIVEN neither GigaAM nor Cohere is installed on an Apple Silicon Mac
- WHEN Ira runs `kesha --lang kk call.wav`, and then `kesha --lang ja memo.ogg`
- THEN the error code is `E_MODEL_MISSING`, naming `kesha install --gigaam` for the first and `kesha install --cohere` for the second
- AND stdout is empty and the process exits 1

#### Scenario: Japanese on Linux

- WHEN Ira runs `kesha --lang ja memo.ogg` on Linux
- THEN the error code is `E_UNSUPPORTED_PLATFORM`, and the message says that only Cohere on darwin-arm64 transcribes `ja`
- AND the process exits 1

#### Scenario: No model transcribes the language

- WHEN Ira runs `kesha --lang hi call.wav`, or `kesha --lang eng call.wav`
- THEN the error code is `E_INVALID_ARG` and the hint names `docs/languages.md`
- AND the process exits 2

#### Scenario: Sona names the language in the Core API

- GIVEN GigaAM is not installed
- WHEN Sona calls `transcribe("call.wav", { expectedLang: "kk" })`
- THEN the promise rejects with a `KeshaError` whose `code` is `E_MODEL_MISSING`

> *Technical Note — `route` in `rust/src/cli/transcribe.rs`, which holds the languages of each model; design D1.*

### Requirement: A named model refuses a language it lacks

A run that names both a model, by `--asr` or `KESHA_ASR`, and a `--lang` that model does not list SHALL fail with `E_INVALID_ARG` before any model loads, whether or not the model is installed, naming the language and the languages of the model.

#### Scenario: Ira names a pair that works

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --json --asr gigaam --lang kk call.wav`
- THEN the result holds `"asr": {"model": "gigaam", "reason": "asked"}`

#### Scenario: Ira names Parakeet or GigaAM with a language it lacks

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --asr parakeet --lang ja memo.ogg`, `kesha --asr gigaam --lang en note.ogg`, or the second with `KESHA_ASR=gigaam` in place of the flag
- THEN stderr names the language and the languages of that model, with error code `E_INVALID_ARG`
- AND the process exits 2 before any model loads

> *Technical Note — `route` in `rust/src/cli/transcribe.rs`, as it does for Cohere today; design D3.*

## MODIFIED Requirements

### Requirement: The unsupported-language warning reads the Engine's speech-model languages

`kesha <file>` SHALL judge the audio language whenever Language detection (audio) ran, in every output format, and warn when no speech model of the run transcribes it. It SHALL take those languages from what each speech model lists in the Engine's `describe`, and SHALL keep no language list of its own.

#### Scenario: Maks transcribes a Russian note

- GIVEN Parakeet lists `ru` in `describe`
- WHEN Maks runs `kesha --json --verbose note.ogg` and audio lang-id finds `ru` at 0.98
- THEN no unsupported-language warning is printed

#### Scenario: Japanese audio on a Mac without Cohere

- GIVEN Cohere lists `ja`, Parakeet does not, and Cohere is not installed
- WHEN Maks runs `kesha --json --verbose memo.ogg` on Japanese speech detected at 0.99, and text detection names no language Parakeet lists
- THEN stderr carries the unsupported-language warning with the `kesha install --cohere` hint
- AND the process exits 0

#### Scenario: Kazakh audio without GigaAM

- GIVEN GigaAM lists `kk`, Parakeet does not, and GigaAM is not installed
- WHEN Ira runs `kesha --json --verbose memo.ogg` on Kazakh speech detected at 0.99, and text detection names no language Parakeet lists
- THEN stderr carries the unsupported-language warning with the `kesha install --gigaam` hint
- AND the process exits 0

#### Scenario: Confident text detection in a supported language keeps the warning off

- GIVEN Parakeet lists `en` and not `ja`
- WHEN Ira runs `kesha --json --verbose clip.ogg`, audio lang-id finds `ja` at 0.99 and text detection finds `en` at 0.6
- THEN no unsupported-language warning is printed

#### Scenario: Audio detection below 0.95 never warns

- WHEN Ira runs `kesha --json --verbose clip.ogg` and audio lang-id finds a language no model lists at 0.90
- THEN no unsupported-language warning is printed

#### Scenario: Plain text output warns too

- GIVEN GigaAM is installed and Cohere is not
- WHEN Maks runs `kesha memo.ogg` on Chinese speech detected at 0.99
- THEN stdout holds Parakeet's text and stderr carries the unsupported-language warning

#### Scenario: Nothing listened to the audio

- GIVEN Parakeet is the only speech model
- WHEN Ira runs `kesha --json memo.ogg` on Japanese speech
- THEN no unsupported-language warning is printed, and `asr` names Parakeet

#### Scenario: A language the Engine added

- GIVEN an Engine whose Parakeet entry lists a language the CLI release never named
- WHEN Ira runs `kesha --verbose` on audio in that language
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

- GIVEN neither Cohere nor GigaAM is installed and `memo.ogg` holds Japanese speech
- WHEN Maks runs `kesha --verbose memo.ogg` on an Apple Silicon Mac, detection gives `ja` 0.99, and text detection names no language Parakeet lists
- THEN the Transcription runs on Parakeet
- AND stderr carries the unsupported-language warning, which names `kesha install --cohere`

#### Scenario: Ira names the language

- GIVEN Cohere is installed and `call.wav` holds Korean speech
- WHEN Ira runs `kesha --lang ko-KR call.wav`
- THEN the Transcription runs on Cohere with language `ko` and Audio language detection does not run

> *Technical Note — routing: the Engine's `route` in
> `rust/src/cli/transcribe.rs` (`--asr auto`, the default), which reports its choice
> as an `asr` stderr event; the CLI reads it in `src/transcribe.ts` and fills
> `audioLanguage` from it. Model loading: `backend::create_backend_for` and
> `rust/src/backend/cohere.rs`.*

## REMOVED Requirements

### Requirement: Expected-language mismatch warning

**Reason**: `--lang` is the answer, not a guess to check (#1854).
**Migration**: `kesha --json` names the text's language in `lang`, and `kesha --verbose` without `--lang` detects the audio's.
