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

#### Scenario: Maks keeps a Russian note on Parakeet

- GIVEN GigaAM is installed
- WHEN Maks runs `kesha --asr parakeet note.ogg` on Russian speech
- THEN the Transcription runs on Parakeet

#### Scenario: GigaAM is not installed

- GIVEN a file of GigaAM or of the VAD model is missing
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
120 seconds or longer, or over 30 seconds on GigaAM, is automatically split on
speech boundaries (auto mode);
`--vad` forces splitting (and fails if the VAD model is not installed);
`--no-vad` forces a single pass and SHALL fail with `E_INVALID_ARG` when the file
exceeds the single-pass ceiling of its speech model: 24 minutes, or 30 seconds
on GigaAM.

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

#### Scenario: A minute of Russian with GigaAM installed

- GIVEN GigaAM is installed
- WHEN Maks runs `kesha note.ogg` on 60 seconds of Russian speech, whether or not its header gives the length
- THEN the note is split on speech boundaries into pieces of at most 20 seconds, a longer one only where the speech has no pause
- AND the whole note is in the transcript

#### Scenario: GigaAM and a recording where VAD hears nothing

- GIVEN GigaAM is installed
- WHEN VAD finds no speech in a recording longer than 30 seconds that runs on GigaAM
- THEN the transcript is empty and stderr says that VAD found no speech
- AND the process exits 0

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

#### Scenario: --no-vad on a minute of Russian with GigaAM

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --no-vad note.ogg` on 60 seconds of Russian speech, whether or not its header gives the length
- THEN the run fails with `E_INVALID_ARG`, naming GigaAM and its 30-second limit
- AND the hint says to drop `--no-vad`, or to pass `--asr parakeet` for a single pass

> *Technical Note — VAD auto mode triggers at ≥120 s duration (and file size
> >200 KB), on GigaAM above 30 s of decoded audio at any file size; single-pass ceiling `FULL_FILE_SINGLE_PASS_MAX_SECONDS` = 24 min
> for Parakeet, 30 s for GigaAM;
> fixed-window fallback uses 10-minute windows with 5-second overlap and
> ≥8-char boundary dedup. `validate_plain_transcribe_safety` (the 24 min
> ceiling) runs before `ensure_asr_installed` and codes its refusal `ErrorCode::InvalidArg`. Sources:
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
