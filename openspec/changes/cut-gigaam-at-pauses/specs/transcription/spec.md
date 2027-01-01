## MODIFIED Requirements

### Requirement: Long audio is handled via VAD or chunking, never silently truncated

The CLI SHALL transcribe audio of any length: with VAD installed, audio of
120 seconds or longer, or over 30 seconds on GigaAM, is automatically split on
speech boundaries (auto mode); on GigaAM, audio of any length is also split at
every pause in the speech longer than 1 second;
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

#### Scenario: Speech with no pause for over 5 minutes on ONNX

- GIVEN VAD finds one piece of speech 10 minutes long in a recording that runs on Parakeet
- WHEN Maks transcribes the recording on Linux or Windows
- THEN the piece is transcribed in equal parts of at most 5 minutes that overlap by 5 seconds, and the text of every part is in the transcript
- AND the words both parts heard appear once, and a word on a cut is taken from the part that heard it whole
- AND the process exits 0

#### Scenario: Every piece of speech fails

- GIVEN the Silero VAD model is installed
- WHEN the speech model fails on every piece of speech in Maks's recording
- THEN the run fails with `E_TRANSCRIBE_FAILED` instead of printing an empty transcript

#### Scenario: Some pieces of speech fail

- GIVEN the Silero VAD model is installed
- WHEN the speech model fails on some pieces of speech in Maks's recording but not on all
- THEN the transcript holds the text of the others, and stderr names each failed piece by its times
- AND the process exits 0

#### Scenario: A minute of Russian with GigaAM installed

- GIVEN GigaAM is installed
- WHEN Maks runs `kesha note.ogg` on 60 seconds of Russian speech, whether or not its header gives the length
- THEN the note is split on speech boundaries into pieces of at most 20 seconds, a longer one only where the speech has no pause, and none longer than 30 seconds
- AND no piece holds a pause longer than 1 second

#### Scenario: A short Russian note with a long pause

- GIVEN GigaAM is installed
- WHEN Maks runs `kesha note.ogg` on 19 seconds of Russian speech with a pause of 2 seconds in it
- THEN the speech before the pause and the speech after it are transcribed apart, and the transcript holds both in order

#### Scenario: A short Russian note without a long pause

- GIVEN GigaAM is installed
- WHEN Maks runs `kesha note.ogg` on 30 seconds or less of Russian speech whose longest pause is 1 second
- THEN the note is transcribed in a single pass

#### Scenario: VAD does not help with a short note

- GIVEN GigaAM is installed
- WHEN VAD finds no speech in Maks's note of 30 seconds or less, or cannot run
- THEN the note is transcribed in a single pass
- AND the process exits 0

#### Scenario: --no-vad on a short note with a long pause

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --no-vad note.ogg` on 19 seconds of Russian speech with a pause of 2 seconds in it
- THEN the note is transcribed in a single pass and VAD does not run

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
> >200 KB), on GigaAM above 30 s of decoded audio at any file size, and on shorter audio to find pauses over `GIGAAM_MAX_PAUSE_SECONDS` (`transcribe_gigaam`), around which the model drops phrases ([#2041](https://github.com/drakulavich/kesha-voice-kit/issues/2041)); single-pass ceiling `FULL_FILE_SINGLE_PASS_MAX_SECONDS` = 24 min
> on CoreML, 5 min on ONNX, whose encoder fails above 400 s, 30 s for GigaAM, where a piece of speech longer than that goes in equal parts (design.md D7 of gigaam-on-coreml);
> on ONNX, Parakeet's piece longer than its ceiling goes in equal parts with 5-second overlap, while FluidAudio cuts long audio itself;
> fixed-window fallback uses windows of 10 minutes (CoreML) or 5 (ONNX) with 5-second overlap and
> the same splice at the longest run of 4 or more words both sides share (`splice_seam`). `validate_plain_transcribe_safety` (Parakeet's
> ceiling) runs before `ensure_asr_installed` and codes its refusal `ErrorCode::InvalidArg`. Sources:
> `rust/src/transcribe/mod.rs`, `rust/src/vad.rs`, `src/cli/main.ts` (VAD flag
> plumbing).*
