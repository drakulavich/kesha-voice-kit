## ADDED Requirements

### Requirement: Kesha makes no silent substitution

A speech model or a language the command names SHALL be the one that runs, or the run SHALL fail with an Error code and a hint. A speech model Kesha picks SHALL be shown with its reason where the output names it (`asr`, `--verbose`, the `kesha serve` log line). When Kesha keeps a file from a better installed model, or the Language detection (audio) that picks the model fails, the run SHALL go on with one warning on stderr and in `warnings`.

#### Scenario: Ira names what Kesha can do

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --json --lang kk call.wav`
- THEN the result holds `"asr": {"model": "gigaam", "reason": "lang"}` and no `warnings`

#### Scenario: Ira names what Kesha cannot do

- GIVEN GigaAM is not installed
- WHEN Ira runs `kesha --lang kk call.wav`
- THEN no other model transcribes the file: the run fails with a hint and stdout is empty

#### Scenario: The detection fails

- GIVEN GigaAM is installed and the lang-id model fails on `note.ogg`
- WHEN Maks runs `kesha note.ogg`, or `kesha --json note.ogg`
- THEN the Transcription runs on Parakeet and the process exits 0
- AND stderr says that Audio language detection failed and names `kesha install`

> *Technical Note — `route` and `execute` in `rust/src/cli/transcribe.rs`; design D1, D7.*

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

### Requirement: `--speakers` says when it keeps a file from GigaAM

With GigaAM installed, `--speakers` and no model named, the model SHALL be picked by the steps of a run without `--speakers`. When they pick GigaAM, Parakeet SHALL run instead, with one warning that names both models and says that GigaAM does not label speakers. When they pick another model, it SHALL run without that warning. A `--lang` that only GigaAM transcribes SHALL be refused with `E_INVALID_ARG`, whether GigaAM is installed or not.

#### Scenario: A Russian meeting

- GIVEN GigaAM and diarization are installed on an Apple Silicon Mac
- WHEN Maks runs `kesha --json --speakers meeting.m4a` on Russian speech, with or without `--lang ru`
- THEN the result holds `"asr": {"model": "parakeet", "reason": "default"}` and every Segment carries its Speaker
- AND the warning is on stderr and in the result's `warnings`, and the process exits 0

#### Scenario: An English meeting

- GIVEN GigaAM and diarization are installed on an Apple Silicon Mac
- WHEN Maks runs `kesha --json --speakers meeting.m4a` on English speech
- THEN the result has no `warnings`

#### Scenario: The model is named, or GigaAM is not there

- WHEN Maks runs `kesha --json --speakers --asr parakeet meeting.m4a`, or runs without `--asr` where GigaAM is not installed
- THEN no warning names GigaAM

#### Scenario: Kazakh is stated

- WHEN Ira runs `kesha --json --speakers --lang kk call.wav`
- THEN the error code is `E_INVALID_ARG`, the message says that only GigaAM transcribes `kk` and that it does not label speakers, and the hint is to drop `--speakers`
- AND the process exits 2 before any model loads

#### Scenario: Kazakh is detected

- GIVEN GigaAM and diarization are installed on an Apple Silicon Mac
- WHEN Ira runs `kesha --json --speakers call.wav` on speech detected as Kazakh at 0.99
- THEN Parakeet transcribes it, the process exits 0, and stderr carries this warning and the unsupported-language one

> *Technical Note — `route` in `rust/src/cli/transcribe.rs`; design D2, D3.*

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
- WHEN Maks runs `kesha --verbose memo.ogg` on an Apple Silicon Mac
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

### Requirement: `--asr` forces the ASR model

The CLI SHALL accept `--asr parakeet`, `--asr cohere` and `--asr gigaam`; any other value is a usage error. The named model SHALL run without Audio language detection to pick it, and SHALL refuse a `--lang` it does not transcribe. Cohere SHALL run any of its 14 languages, including the nine it shares with Parakeet (de, el, en, es, fr, it, nl, pl, pt). Cohere without `--lang`, and GigaAM always, SHALL detect the language themselves. GigaAM SHALL refuse `--speakers`.

#### Scenario: Sona prefers Cohere for English

- GIVEN Cohere is installed and `talk.wav` holds English speech
- WHEN Sona runs `kesha --asr cohere talk.wav`
- THEN the Transcription runs on Cohere
- AND the process exits 0

#### Scenario: Ira forces Cohere on a language it lacks

- WHEN Ira runs `kesha --asr cohere --lang ru note.ogg`
- THEN stderr names `ru` as a language Cohere does not transcribe, with error code `E_INVALID_ARG`
- AND the process exits 2 before any model loads

#### Scenario: Ira forces Parakeet or GigaAM on a language it lacks

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --asr parakeet --lang ja memo.ogg`, `kesha --asr gigaam --lang en note.ogg`, or the second with `KESHA_ASR=gigaam` in place of the flag
- THEN stderr names the language and the languages of that model, with error code `E_INVALID_ARG`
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

#### Scenario: Speaker labels with GigaAM

- GIVEN GigaAM and diarization are installed on an Apple Silicon Mac
- WHEN Sona runs `kesha --json --speakers --asr gigaam call.wav`
- THEN the error code is `E_INVALID_ARG`, and the hint names `--asr parakeet`
- AND the process exits 2 before any model loads

> *Technical Note — the value check: `resolveAsr` in `src/asr-routing.ts`;
> the platform check: `src/transcribe.ts::transcribeWithSegments`; the language check, the `--speakers` check and `E_MODEL_MISSING`: `route` in
> `rust/src/cli/transcribe.rs`, which holds the list of Cohere's languages from
> the model card.*

### Requirement: Russian and eleven more languages run on GigaAM when it is installed

With GigaAM installed, on Linux, Windows and darwin-arm64, a Transcription SHALL run on GigaAM when its language is Russian, Belarusian, Kazakh, Kyrgyz, Uzbek, Tajik, Azerbaijani, Georgian, Armenian, Bashkir, Tatar or Turkmen. `--lang`'s primary subtag names the language when given; without it, the next requirement decides. Every other file SHALL be routed as if GigaAM were not installed, and a run with `--speakers` SHALL never run on GigaAM.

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
- THEN the Transcription runs on GigaAM, and Audio language detection does not run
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
- WHEN Maks runs `kesha --json --speakers meeting.m4a` on Russian speech
- THEN the Transcription runs on Parakeet and every Segment carries its Speaker
- AND one warning says that GigaAM was not used

#### Scenario: Word timings

- WHEN Sona runs `kesha --json --timestamps note.ogg` on GigaAM
- THEN each Segment carries its `words`, and every word lies inside its Segment

#### Scenario: A CLI released before GigaAM

- GIVEN GigaAM is in the Model cache and an older CLI drives the new Engine on Linux or Windows
- WHEN Ira runs `kesha --json note.ogg` on Russian speech
- THEN the Transcription runs on Parakeet
- AND the process exits 0

## REMOVED Requirements

### Requirement: Expected-language mismatch warning

**Reason**: `--lang` is the answer, not a guess to check (#1854).
**Migration**: `kesha --json` names the text's language in `lang`, and `kesha --verbose` without `--lang` detects the audio's.
