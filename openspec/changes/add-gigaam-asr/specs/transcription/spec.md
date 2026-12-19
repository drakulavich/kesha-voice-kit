## ADDED Requirements

### Requirement: Russian and eleven more languages run on GigaAM when it is installed

With GigaAM installed, on Linux and Windows, a Transcription SHALL run on GigaAM when its language is Russian, Belarusian, Kazakh, Kyrgyz, Uzbek, Tajik, Azerbaijani, Georgian, Armenian, Bashkir, Tatar or Turkmen. The language is `--lang`'s primary subtag when given, otherwise the Audio language detection result when its confidence is at least 0.5. Every other language, and an unknown one, is routed as if GigaAM were not installed.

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

#### Scenario: Word timings

- WHEN Sona runs `kesha --json --timestamps note.ogg` on GigaAM
- THEN each Segment carries its `words`, and every word lies inside its Segment

#### Scenario: A CLI released before GigaAM

- GIVEN GigaAM is in the Model cache and an older CLI drives the new Engine
- WHEN Ira runs `kesha --json note.ogg` on Russian speech
- THEN the Transcription runs on Parakeet
- AND the process exits 0

> *Technical Note — `route` in `rust/src/cli/transcribe.rs`; the language hint and
> its values: design.md D2, D3 of add-gigaam-asr.*

## MODIFIED Requirements

### Requirement: Long audio is handled via VAD or chunking, never silently truncated

The CLI SHALL transcribe audio of any length: with VAD installed, audio of
120 seconds or longer is automatically split on speech boundaries (auto mode);
`--vad` forces splitting (and fails if the VAD model is not installed);
`--no-vad` forces a single pass and SHALL fail with `E_INVALID_ARG` when the file
exceeds the ceiling of its speech model: 24 minutes, or 400 seconds on GigaAM.
No pass SHALL exceed that ceiling.

#### Scenario: Hour-long recording with VAD installed

- GIVEN the Silero VAD model is installed
- WHEN Maks runs `kesha lecture.mp3` on a 60-minute file
- THEN the full lecture is transcribed via VAD-segmented passes
- AND the process exits 0

#### Scenario: Hour-long recording without VAD installed

- GIVEN the Silero VAD model is not installed
- WHEN Maks runs `kesha lecture.mp3` on a 60-minute file
- THEN the full lecture is transcribed in fixed overlapping windows
- AND text repeated across a window boundary appears once
- AND the process exits 0

#### Scenario: Ten minutes on GigaAM without VAD installed

- GIVEN GigaAM is installed, the Silero VAD model is not, and `talk.ogg` is 10 minutes of Russian speech
- WHEN Maks runs `kesha talk.ogg`
- THEN the whole talk is transcribed in fixed overlapping windows shorter than 400 seconds
- AND text repeated across a window boundary appears once
- AND stderr carries the `kesha install --vad` hint

#### Scenario: VAD hears no speech in ten minutes

- GIVEN GigaAM and the Silero VAD model are installed
- WHEN VAD finds no speech in a 10-minute file that runs on GigaAM
- THEN the file is transcribed in the same fixed windows, not in one pass

#### Scenario: The length is unknown until the file is decoded

- GIVEN the header of `odd.ogg` gives no length and the file holds 10 minutes of Russian speech
- WHEN Ira runs `kesha odd.ogg` with GigaAM installed
- THEN the length of the decoded audio decides, and no window given to GigaAM exceeds 400 seconds

#### Scenario: Forcing VAD without the model

- GIVEN the VAD model is not installed
- WHEN Ira runs `kesha --vad call.ogg`
- THEN the run fails with an actionable `kesha install --vad` hint
- AND the process exits 1

#### Scenario: --no-vad on a file over the ceiling

- WHEN Ira runs `kesha --no-vad marathon.mp3` on a 30-minute file
- THEN the run fails early explaining the single-pass limit instead of
  returning a truncated transcript
- AND the Error code is `E_INVALID_ARG`, because the flag is the caller's
  choice and dropping it is the remedy, not a bug report
- AND the refusal does not depend on the ASR model being installed

#### Scenario: --no-vad on ten minutes of Russian with GigaAM

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --no-vad talk.ogg` on 10 minutes of Russian speech
- THEN the run fails with `E_INVALID_ARG`, naming GigaAM and its 400-second limit, before GigaAM is loaded
- AND the hint says to drop `--no-vad`, or to pass `--asr parakeet` for a single pass

> *Technical Note — VAD auto mode triggers at ≥120 s duration (and file size
> >200 KB); single-pass ceiling `FULL_FILE_SINGLE_PASS_MAX_SECONDS` = 24 min
> for Parakeet; for GigaAM `max_audio_samples` of the model's config.json, 6,400,319 at 16 kHz;
> fixed-window fallback uses 10-minute windows, 5-minute ones on GigaAM, with 5-second overlap and
> ≥8-char boundary dedup. `validate_plain_transcribe_safety` runs before
> `ensure_asr_installed` and codes its refusal `ErrorCode::InvalidArg`. Sources:
> `rust/src/transcribe/mod.rs`, `rust/src/vad.rs`, `src/cli/main.ts` (VAD flag
> plumbing).*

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
- THEN stderr names `uk` as a language GigaAM does not transcribe and lists its 21: az, ba, be, de, en, es, fr, hy, it, ka, kk, ky, nl, pl, pt, ro, ru, tg, tk, tt, uz
- AND the error code is `E_INVALID_ARG`
- AND the process exits 2 before any model loads

#### Scenario: Ira names a language GigaAM shares with Parakeet

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --asr gigaam --lang de note.ogg`
- THEN the Transcription runs on GigaAM
- AND the process exits 0

#### Scenario: GigaAM is forced on a Mac

- WHEN Maks runs `kesha --asr gigaam memo.ogg` on macOS
- THEN the error code is `E_UNSUPPORTED_PLATFORM` and the message says GigaAM is for Linux and Windows
- AND the process exits 1

#### Scenario: GigaAM is forced on an Engine released before it

- GIVEN the installed Engine is 2.10.0
- WHEN Ira runs `kesha --asr gigaam memo.ogg`
- THEN the error code is `E_UNSUPPORTED_PLATFORM` and the hint says to update the Engine with `kesha install`
- AND the process exits 1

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
