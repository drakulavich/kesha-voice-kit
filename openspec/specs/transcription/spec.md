# Transcription Specification

## Purpose

Transcription is Kesha's default command: `kesha meeting.ogg` prints the spoken
words as text. It is the path Ira scripts in CI (pipe-friendly stdout, strict
exit codes, JSON/TOON for machines) and the one Maks uses ad hoc on voice notes.
Everything runs locally: the CLI spawns the Engine, which decodes the audio,
runs the Backend (Parakeet TDT 0.6B v3), and returns text — no network access.

## Non-Goals

- Transcription never downloads the Engine or models (Never-auto-download rule);
  a missing component fails with a `kesha install` hint.
- No live/streaming transcription — input is a finished audio file (see
  `audio-recording` for capturing one).
- No translation; the transcript is in the spoken language.

## Requirements

### Requirement: Transcribe a single audio file to plain text

The CLI SHALL transcribe a given audio file and print the transcript to stdout
followed by a newline, keeping all progress and error output on stderr so the
transcript can be piped.

Supported containers/codecs are those the Engine's decoder handles (MP3, WAV,
FLAC, AAC, OGG/Vorbis, Opus, AIFF, …); audio is mixed to mono and resampled to
16 kHz internally.

#### Scenario: Ira pipes a transcript in CI

- GIVEN the Engine and ASR models are installed
- WHEN Ira runs `kesha standup.ogg > transcript.txt`
- THEN `transcript.txt` contains only the transcript text and a trailing newline
- AND the spinner/progress output (if any) went to stderr
- AND the process exits 0

#### Scenario: Input file does not exist

- WHEN Ira runs `kesha missing.ogg`
- THEN an error naming the missing file is printed to stderr
- AND the process exits 1

#### Scenario: File exists but is not decodable audio

- WHEN Maks runs `kesha notes.txt` on a text file
- THEN the Engine reports an unsupported-format error for that path on stderr
- AND the process exits 1

#### Scenario: No input files given

- WHEN Ira runs `kesha` with no arguments, or `kesha --json` with no files
- THEN stderr carries `error [E_INVALID_ARG]: no input file` followed by the usage summary
- AND stdout is empty
- AND the process exits 2

> *Technical Note — sources: `src/cli/main.ts` (default command),
> `src/format.ts::formatTextOutput`, `rust/src/audio.rs` (decode + resample),
> `rust/src/cli/transcribe.rs`. Audio decode errors use messages like
> `unsupported audio format: <path>` / `no supported audio tracks in: <path>`.*

### Requirement: Batch transcription continues past per-file failures

The CLI SHALL accept multiple audio files in one invocation, transcribe them
sequentially, label each transcript with a `=== <file> ===` header in text mode,
and continue after a failing file rather than aborting the batch. In plain text
and `--format transcript` it SHALL write each transcript, and with `--verbose` its
diagnostics, as soon as its file is done; JSON and TOON are one document, written
after the last file.

#### Scenario: One of three files is missing

- GIVEN `a.ogg` and `c.ogg` exist but `b.ogg` does not
- WHEN Ira runs `kesha a.ogg b.ogg c.ogg`
- THEN transcripts for `a.ogg` and `c.ogg` are printed, each under its
  `=== <file> ===` header
- AND the `b.ogg` error goes to stderr
- AND the process exits 1 (any failure fails the batch)

#### Scenario: All files succeed

- WHEN Maks runs `kesha note1.ogg note2.ogg`
- THEN both transcripts appear in input order with headers
- AND the process exits 0

#### Scenario: Maks reads the first note while the second is transcribed

- WHEN Maks runs `kesha note1.ogg note2.ogg` and `note1.ogg` is done
- THEN its header and transcript are on stdout before `note2.ogg` is done

#### Scenario: One file of the batch succeeds

- GIVEN `a.ogg` exists but `b.ogg` does not
- WHEN Ira runs `kesha a.ogg b.ogg`
- THEN the transcript of `a.ogg` is printed under its `=== a.ogg ===` header
- AND the process exits 1

### Requirement: A batch shares one Engine

With two or more files, one Engine SHALL transcribe them all and exit with the
batch, so each speech model loads once. A file it gives no success for SHALL run
in an Engine of its own once the shared one has exited, and the next file SHALL
start a new shared one. Debug output SHALL get an Engine per file.

#### Scenario: Maks transcribes two notes

- WHEN Maks runs `kesha note1.ogg note2.ogg`
- THEN one Engine process transcribes both, and it is gone when `kesha` exits

#### Scenario: The Engine dies on one file

- GIVEN `kesha a.ogg b.ogg` is transcribing `a.ogg`
- WHEN that Engine is killed by SIGKILL
- THEN an Engine of its own transcribes `a.ogg`, a new shared one `b.ogg`, and
  the process exits 0

> *Technical Note — `src/engine.ts::runOnResident` on the
> `src/serve/resident.ts::ResidentEngine` that `src/cli/main.ts` opens for the
> batch; a running `kesha serve` is still tried first (local-server).*

### Requirement: Machine-readable output formats

The CLI SHALL provide JSON (`--json` / `--format json`) and TOON (`--toon` /
`--format toon`) output: an array of per-file result objects
(`file`, `text`, `lang`, and detection/timing fields) that TOON round-trips
losslessly to the same data as JSON. The CLI SHALL also provide
`--format transcript` (text plus a `[lang: <code>, confidence: <n>]` trailer)
and `--verbose`, which prints detection details and STT time to stderr in
every output format while stdout carries the result alone.

#### Scenario: Sona requests JSON

- WHEN Sona runs `kesha --json call.ogg`
- THEN stdout is a 2-space-indented JSON array with one result object containing
  at least `file`, `text`, and `lang`
- AND the process exits 0

#### Scenario: TOON for LLM piping

- WHEN Sona runs `kesha --toon call1.ogg call2.ogg`
- THEN stdout is a TOON document that `@toon-format/toon`'s `decode()` turns
  back into the same result array `--json` would have printed

#### Scenario: Structured error reporting opt-in

- GIVEN `b.ogg` is missing
- WHEN Ira runs `kesha --json --include-errors a.ogg b.ogg` (or the same with
  `--toon`)
- THEN stdout is `{ "results": [...], "errors": [...] }` where the error record
  for `b.ogg` carries a stable error code, TOON encoding the same envelope
- AND without `--include-errors` stdout would be the plain results array
  holding only `a.ogg`

#### Scenario: Maks redirects a verbose run to a file

- WHEN Maks runs `kesha --verbose note.ogg > note.txt`
- THEN `note.txt` holds the transcript and nothing else
- AND the `Audio language`, `Text language` and `STT time` lines appear on
  stderr

### Requirement: A batch that produced no results writes nothing to stdout

The CLI SHALL leave stdout empty when every input failed, in every output
format, so that a consumer which ignores the exit code cannot read a
well-formed empty result set as "ran fine, nothing found". `--include-errors`
is the opt-in that still reports those failures on stdout.

#### Scenario: Every file in the batch fails

- GIVEN neither `a.ogg` nor `b.ogg` exists
- WHEN Ira runs `kesha --json a.ogg b.ogg` (or the same with `--toon`)
- THEN stdout is empty rather than `[]`
- AND both errors go to stderr and the process exits 1

#### Scenario: One file survives the batch

- GIVEN `a.ogg` exists but `b.ogg` does not
- WHEN Ira runs `kesha --json a.ogg b.ogg`
- THEN stdout is the results array holding `a.ogg` alone
- AND the process exits 1

#### Scenario: Sona wants the failures on stdout anyway

- GIVEN neither `a.ogg` nor `b.ogg` exists
- WHEN Sona runs `kesha --json --include-errors a.ogg b.ogg` (or the same with
  `--toon`)
- THEN stdout is `{ "results": [], "errors": [...] }` with a record per file
- AND the process exits 1

> *Technical Note — source: `src/cli/main.ts` (`writeDocument`). Suppression is
> keyed on "no file produced a result"; plain text and `--format transcript` are
> written per result (`writeTranscript`), so they write nothing here either.
> Decision and the rejected alternatives:
> [#773](https://github.com/drakulavich/kesha-voice-kit/issues/773).*

### Requirement: Long audio is handled via VAD or chunking, never silently truncated

The CLI SHALL transcribe audio of any length: with VAD installed, audio of
120 seconds or longer, or over 30 seconds on GigaAM, is automatically split on
speech boundaries (auto mode), and on GigaAM at any pause over 1 second;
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
- AND the whole note is in the transcript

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

### Requirement: Transcription offers an opt-in written-form pass

Transcription SHALL accept an opt-in request to convert spoken-form numbers, money amounts,
dates and times in its output to written form, and SHALL leave output untouched when the
request is absent.

The pass is never applied by default, on any platform or Backend.

#### Scenario: Ira asks for written-form numbers

- GIVEN an English recording in which the speaker says "two hundred thirty two open pull requests"
- WHEN Ira transcribes it with the written-form pass requested
- THEN the transcript reads "232 open pull requests"

#### Scenario: Ira does not ask for it

- GIVEN the same recording
- WHEN Ira transcribes it without requesting the pass
- THEN the transcript keeps the spoken form the Backend produced

#### Scenario: Maks transcribes Russian with the pass requested

- GIVEN a Russian recording containing spoken numbers
- WHEN Maks transcribes it with the written-form pass requested
- THEN the transcript is byte-identical to the transcript without the pass
- AND no error is reported

> *Technical Note — the pass is `text_processing_rs::normalize_sentence`, a pure-Rust port of
> NVIDIA NeMo text processing, called from a new `rust/src/transcribe/itn.rs` at the tail of
> `transcribe_with_options` (`rust/src/transcribe/mod.rs::finalize_output`). It ships taggers for
> `de/en/es/fr/hi/ja/zh` and none for `ru`, which is why Russian is inert rather than
> guarded — see the change's design D1 and D4. The `fluidaudio-rs` `itn_normalize` binding
> named in #710 is a `dlsym` shim over a `libnemo_text_processing` that kesha does not link,
> and returns its input verbatim; it is deliberately not used.*

### Requirement: Exit codes distinguish success, runtime failure, and bad usage

The CLI SHALL exit 0 when every input file transcribed successfully, 1 when any
file failed at runtime, and 2 for argument-validation errors — those the CLI
raises before any Engine work, whether for the whole invocation (a flag conflict,
no input) or for one file of a batch (a directory positional, a flag the
installed Engine's `describe` does not list).

#### Scenario: Exit-code contract in a script

- GIVEN a shell script that branches on `$?`
- WHEN it runs `kesha good.ogg` / `kesha missing.ogg` / `kesha --json --toon x.ogg`
- THEN it observes exit codes 0, 1, and 2 respectively

#### Scenario: A failed file does not cut the output of the others

- GIVEN `long.wav`, whose transcript is larger than a pipe's buffer, and no `missing.wav`
- WHEN Ira runs `kesha --json long.wav missing.wav` into a slow reader
- THEN the reader gets the whole document
- AND the process exits 1

#### Scenario: A per-file argument rejection is still a usage error

- GIVEN the installed Engine does not support `--itn`
- WHEN Ira runs `kesha --itn call.ogg`
- THEN stderr carries `error [E_INVALID_ARG]:` naming `--itn`
- AND the process exits 2, not 1, without any progress output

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
> the platform check: `src/transcribe.ts::transcribeRouted`; the language check and `E_MODEL_MISSING`: `route` in
> `rust/src/cli/transcribe.rs`, which holds the list of Cohere's languages from
> the model card.*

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

### Requirement: The output names the speech model and why it ran

`--json`, `--toon` and the Core API SHALL give each result `asr` with the `model` that ran and the `reason`, the first that holds: `asked` when the user named the model, `lang` when `--lang` picked an optional model, `audio` when Audio language detection did, `text` when the second look did, else `default`. `--verbose` SHALL print the same pair. An Engine that reports no reason gives `model` alone.

#### Scenario: Ira checks which model ran

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --json note.ogg` on Russian speech that detection is sure of
- THEN the result holds `"asr": {"model": "gigaam", "reason": "audio"}`

#### Scenario: A note the second look promoted

- GIVEN GigaAM is installed
- WHEN the text of the opening sends a note to GigaAM
- THEN the result holds `"asr": {"model": "gigaam", "reason": "text"}`

#### Scenario: Ira names both the model and the language

- WHEN Ira runs `kesha --json --asr parakeet --lang ru note.ogg`
- THEN the result holds `"asr": {"model": "parakeet", "reason": "asked"}`

#### Scenario: `--lang` names a language of Parakeet

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --json --lang en note.ogg`
- THEN the result holds `"asr": {"model": "parakeet", "reason": "default"}`

#### Scenario: Neither optional model is installed

- WHEN Maks runs `kesha --json note.ogg`
- THEN the result holds `"asr": {"model": "parakeet", "reason": "default"}`

### Requirement: `KESHA_ASR` is the default of `--asr`

`kesha <file>` and `kesha serve` SHALL run the speech model `KESHA_ASR` names as `--asr` would, with the same values and refusals. `--asr` outranks it. Unset or empty, the model SHALL be picked by language.

#### Scenario: Maks sets it once

- GIVEN `KESHA_ASR=gigaam` is in Maks's shell profile and GigaAM is installed
- WHEN Maks runs `kesha --json note.ogg`
- THEN the result is that of `kesha --json --asr gigaam note.ogg` except `sttTimeMs`

#### Scenario: One German file

- GIVEN `KESHA_ASR=gigaam` is set
- WHEN Maks runs `kesha --asr parakeet brief.ogg`
- THEN the Transcription runs on Parakeet

#### Scenario: An unknown model name in the variable

- GIVEN `KESHA_ASR=whisper` is set
- WHEN Ira runs `kesha note.ogg`, or `kesha serve`
- THEN stderr names `KESHA_ASR` and the accepted values, with error code `E_INVALID_ARG`
- AND the process exits 2

> *Technical Note — one function in `src/asr-routing.ts` (design D1), called from `src/cli/main.ts` and `src/cli/serve.ts`.*

### Requirement: Contradictory flag combinations are rejected

The CLI SHALL validate flag combinations before starting the Engine and exit 2
with one stderr line of the form `error [E_INVALID_ARG]: <message>` when the
request is contradictory.

The rejected combinations are: `--json` with `--toon`; `--format transcript`
combined with `--json` or `--toon`; `--include-errors` without `--json`/`--toon`; `--vad` with
`--no-vad`; an unknown `--format` value.

#### Scenario: Both JSON and TOON requested

- WHEN Ira runs `kesha --json --toon call.ogg`
- THEN stderr contains `error [E_INVALID_ARG]: --json and --toon are mutually exclusive`
- AND the process exits 2 without spawning the Engine

#### Scenario: Error records in plain-text mode

- WHEN Maks runs `kesha --include-errors call.ogg`
- THEN the CLI exits 2 telling him `--include-errors` requires `--json` or `--toon`, on a line carrying the `E_INVALID_ARG` code

### Requirement: The written-form pass reads the whole transcript

The written-form pass SHALL run once over the whole transcript, whichever way the Engine cut the audio, so a number split between two pieces of the audio is read as one. Text without a spoken-form number, money amount, date or time SHALL keep every word.

#### Scenario: A number is split between two pieces

- GIVEN a recording the Engine cuts between "two hundred" and "thirty two open pull requests"
- WHEN Ira transcribes it with the written-form pass requested
- THEN the transcript reads "232 open pull requests"
- AND the result does not depend on whether VAD, fixed windows or a single pass produced it

#### Scenario: The transcript contains nothing the pass recognizes

- GIVEN a transcript with no spoken-form number, money amount, date or time
- WHEN the written-form pass runs over it
- THEN no word is added, removed or rewritten
- AND leading, trailing and repeated whitespace may be normalized

> *Technical Note — `rust/src/transcribe/mod.rs::transcribe_with_options` calls `rust/src/transcribe/itn.rs::normalize_text` on the joined text.*

### Requirement: With GigaAM installed, its twelve languages run on it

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

#### Scenario: A CLI released before GigaAM

- GIVEN GigaAM is in the Model cache and an older CLI drives the new Engine on Linux or Windows
- WHEN Ira runs `kesha --json note.ogg` on Russian speech
- THEN the Transcription runs on Parakeet
- AND the process exits 0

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

### Requirement: The ONNX speech model reads speech on every x86-64 processor

The ONNX speech model that `kesha install` downloads SHALL read speech on every x86-64 processor the Engine runs on, whichever 8-bit instructions it has: the word error rate over the ten Russian benchmark fixtures is at most 15%, and no transcript of the ten Russian and ten English ones is empty. Ira does not choose a model for the processor, and a Model cache moved to another processor needs no new install.

#### Scenario: A processor with VNNI

- GIVEN a linux-x64 runner whose processor reports VNNI
- WHEN Ira runs `kesha --asr parakeet` on the Russian and the English benchmark fixtures
- THEN the word error rate of the Russian set against its reference texts is at most 15%
- AND no transcript is empty

#### Scenario: A processor without VNNI

- GIVEN the same Model cache on a linux-x64 runner whose processor does not report VNNI
- WHEN Ira runs the same command
- THEN the word error rate of the Russian set is at most 15%
- AND no transcript is empty
- AND nothing is downloaded

> *Technical Note — sources: `rust/src/models/manifest.rs` (`ASR_FILES`, one encoder for every processor), `rust/src/backend/onnx.rs` (`load_optimized_session`: the file is optimised before it is published, only up to the level that does not depend on the processor). Signed `MatMul` weights stay between −64 and 64, so the sums of the kernels without VNNI fit 16 bits (design.md D1 of one-signed-encoder).*

## Open Issues

- VAD auto mode silently skips when the audio file is under 200 KB even if it
  is long in duration (low-bitrate edge case) — intentional today, revisit if
  low-bitrate long files surface in support.
