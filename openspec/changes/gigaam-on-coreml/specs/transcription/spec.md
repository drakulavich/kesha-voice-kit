## MODIFIED Requirements

### Requirement: Long audio is handled via VAD or chunking, never silently truncated

The CLI SHALL transcribe audio of any length: with VAD installed, audio of
120 seconds or longer, or over 30 seconds on GigaAM, is automatically split on
speech boundaries (auto mode);
`--vad` forces splitting (and fails if the VAD model is not installed);
`--no-vad` forces a single pass and SHALL fail with `E_INVALID_ARG` when the file
reaches the single-pass ceiling of its speech model: 24 minutes on CoreML,
5 on ONNX, 30 seconds on GigaAM.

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

#### Scenario: A fixed window fails

- GIVEN the Silero VAD model is not installed
- WHEN the speech model fails on one window of Maks's 60-minute file
- THEN the run fails with `E_TRANSCRIBE_FAILED`, naming the part that was lost

#### Scenario: A minute of Russian with GigaAM installed

- GIVEN GigaAM is installed
- WHEN Maks runs `kesha note.ogg` on 60 seconds of Russian speech, whether or not its header gives the length
- THEN the note is split on speech boundaries into pieces of at most 20 seconds, a longer one only where the speech has no pause, and none longer than 30 seconds
- AND the whole note is in the transcript

#### Scenario: Speech with no pause for over 30 seconds

- GIVEN GigaAM is installed and VAD finds one piece of speech 69 seconds long
- WHEN Maks transcribes the recording
- THEN the piece is transcribed in three parts of 23 seconds, and the text of all three is in the transcript
- AND the process exits 0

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
> on CoreML, 5 min on ONNX, whose encoder fails above 400 s, 30 s for GigaAM, where a piece of speech longer than that goes in equal parts (design.md D7 of gigaam-on-coreml);
> fixed-window fallback uses windows of 10 minutes (CoreML) or 5 (ONNX) with 5-second overlap and
> ≥8-char boundary dedup. `validate_plain_transcribe_safety` (Parakeet's
> ceiling) runs before `ensure_asr_installed` and codes its refusal `ErrorCode::InvalidArg`. Sources:
> `rust/src/transcribe/mod.rs`, `rust/src/vad.rs`, `src/cli/main.ts` (VAD flag
> plumbing).*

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
> (`src/transcribe.ts`); the encoder per build and `--speakers`:
> design.md D3, D6, D8 of gigaam-on-coreml.*
