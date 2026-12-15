# Audio Recording Specification

## Purpose

`kesha record` captures the microphone, in one of two modes. With `--out` it
writes a WAV file so Maks can record a voice note or meeting and pipe it into
`kesha` for Transcription. With `--live` it transcribes as it captures and
prints the transcript instead, keeping no file once the transcript is delivered. Both are entirely
local: the Engine opens the default system microphone via CPAL and mixes all
input channels to mono.

## Non-Goals

- `kesha record` is macOS-only. Linux and Windows receive a clear
  `E_UNSUPPORTED_PLATFORM` error. `--live` narrows further — it needs a CoreML
  Engine on Apple Silicon.
- Device selection is not supported; only the OS default input device is used.
- Raw audio is never streamed to stdout. `--out` writes the WAV when recording
  stops; `--live` puts a transcript on stdout, not samples.
- `--live` emits no partial transcripts. The streaming ASR session consumes
  audio incrementally, but the transcript is printed once, when recording stops.
- Language detection is not performed in either mode.
- With `--out`, the sample rate is whatever the device reports and the recorder
  applies no resampling. `--live` resamples to 16 kHz in flight, because that is
  what the ASR model consumes.

## Requirements

### Requirement: `--live` and `--out` are mutually exclusive, and one is required

The CLI SHALL reject an invocation that passes both `--live` and `--out`, and SHALL reject one that passes neither, exiting 2 in both cases before the Engine is spawned. `--out` alone and `--live` alone are each complete invocations.

#### Scenario: Ira passes both flags

- WHEN Ira runs `kesha record --live --out note.wav`
- THEN the CLI prints an error stating the two flags cannot be combined
- AND the process exits 2 without spawning the Engine

#### Scenario: Maks passes neither

- WHEN Maks runs `kesha record`
- THEN the CLI prints `kesha record requires --out <path> (or --live).`
- AND the process exits 2

#### Scenario: Maks records to a specific path

- GIVEN the microphone is available and recording is allowed by macOS
- WHEN Maks runs `kesha record --out ~/notes/standup.wav`
- THEN recording begins immediately and `standup.wav` is created when it stops
- AND the process exits 0

#### Scenario: `--live` alone is accepted

- WHEN Maks runs `kesha record --live --max-seconds 30`
- THEN argument resolution succeeds and the Engine is spawned in live mode

> *Technical Note — `resolveRecordArgs` in `src/cli/record.ts` returns a
> discriminated result carrying either `out` or `live`, so the two cannot both
> be set downstream.*

### Requirement: `--live` transcribes the microphone without writing a file

`kesha record --live` SHALL capture the default microphone and transcribe it through a streaming ASR session, printing the final transcript to stdout when recording stops. No WAV file SHALL be left behind by a session that ends normally. Progress and errors go to stderr so stdout carries the transcript and nothing else. `--quiet` SHALL keep the no-speech line.

Recording stops on the same conditions as capture-to-WAV (`--max-seconds` elapsed, or stdin EOF) and additionally on SIGINT or SIGTERM.

#### Scenario: Maks dictates a note straight to text

- GIVEN a CoreML Engine on darwin-arm64 with the ASR model cached
- WHEN Maks runs `kesha record --live --max-seconds 10` and speaks a sentence
- THEN stdout contains the transcript of what he said and nothing else
- AND no file remains once the transcript has printed
- AND the process exits 0

#### Scenario: Sona pipes the transcript into another tool

- GIVEN Sona runs `kesha record --live --max-seconds 5 | wc -w`
- WHEN stdin EOF stops the recording
- THEN the word count reflects only the transcript
- AND no progress text has leaked into the pipe

#### Scenario: Sona takes only the first line of a streaming transcript

- GIVEN an Engine that streams partial transcript lines to stdout as it recognises them (none ships today — the live session delivers once, at the end)
- AND Sona runs `kesha record --live | head -1`
- WHEN `head` prints the first line and exits, closing the pipe
- THEN the CLI stops the Engine at once instead of recording until `--max-seconds`
- AND the process exits 0, and the stop adds no message of its own to stderr — the listening line and the ticker printed before the reader left are the only progress; the reader leaving is not a failure, and nobody is there to tell

#### Scenario: nothing was said

- GIVEN Maks runs `kesha record --live --max-seconds 5` and stays silent
- THEN stdout is empty — not a blank line
- AND stderr says no speech was detected
- AND the process exits 0 rather than reporting a failure

#### Scenario: nothing was said, quietly

- GIVEN Maks runs `kesha record -q --live --max-seconds 5` and stays silent
- THEN stdout is empty
- AND stderr still says no speech was detected, with no listening line or ticker before it
- AND the process exits 0

> *Technical Note — the streaming session is `StreamingAsrSession` in
> `rust/src/streaming_asr.rs`, compiled only under
> `all(feature = "coreml", target_os = "macos")`. Its `finish` consumes `self`
> and `start` re-runs `init_streaming_asr()`, because `SlidingWindowAsrManager`
> does not reset between sessions and a reused manager returns the previous
> session's transcript for any input, including silence. Every FluidAudio call
> is wrapped in `fluid_stdout::with_silenced_stdout` (#259). The live capture
> loop is `record_default_input_live` in `rust/src/record.rs`, sharing
> `build_input_stream`, `mix_frame_to_mono` and `spawn_stdin_stop_thread` with
> the WAV path. `--quiet` keeps the no-speech line because it is the session's
> outcome, not progress. The relay's contract for a reader that leaves is the
> next requirement. The recovery WAV a session writes while it runs is the
> subject of "`--live` keeps recovery audio when the session does not end
> normally".*

### Requirement: The `--live` relay stops the Engine when the stdout reader leaves

When a write to stdout fails because the reader closed the pipe, the CLI's `--live` relay SHALL write nothing further, SHALL keep draining the Engine's stdout so the Engine never blocks, SHALL stop the Engine once rather than let it hold the microphone until `--max-seconds`, and SHALL judge the Engine's exit as it judges any other live stop: the clean interrupt status is success, an error event is a failure.

#### Scenario: Sona's reader leaves and the Engine stops cleanly

- GIVEN an Engine that streams partial transcript lines to stdout (none ships today)
- AND Sona runs `kesha record --live | head -1`
- WHEN `head` exits after the first line, closing the pipe
- THEN the CLI writes nothing further to stdout and stops the Engine once
- AND the Engine exits with the clean interrupt status and the process exits 0

#### Scenario: The Engine reports an error after the reader left

- GIVEN an Engine that streams partial transcript lines to stdout (none ships today)
- AND Sona's reader has closed the pipe
- WHEN the Engine, while being stopped, emits an `error` event
- THEN the process exits non-zero with that error, as any other failed live stop does

> *Technical Note — the shipped Engine delivers the transcript in one write
> after recording has stopped, so no write can fail before the stop and this
> contract has no observable effect today; it binds the moment the live session
> streams partial lines. "Sona takes only the first line of a streaming
> transcript" under the previous requirement shows the same stop.*

### Requirement: `--live` requires an Engine that advertises `record.live`

The CLI SHALL read the Engine's describe document before spawning and SHALL refuse `--live` with `E_INVALID_ARG` when `record.live` is absent from `features`, naming the platform requirement and the capture-then-transcribe alternative. The flag SHALL NOT be forwarded to an Engine that does not advertise it.

A describe document the CLI cannot read SHALL end the command as a refusal, carrying the `KeshaError` the failed read produced and a hint naming `kesha install`.

#### Scenario: Maks records live on a CoreML Engine

- GIVEN the installed Engine's describe document lists `record.live` in `features`
- WHEN Maks runs `kesha record --live`
- THEN the CLI forwards `--live` and the live transcription starts
- AND no `E_INVALID_ARG` is reported

#### Scenario: Ira runs `--live` against a Linux ONNX Engine

- GIVEN the installed Engine does not advertise `record.live`
- WHEN Ira runs `kesha record --live`
- THEN the CLI reports `E_INVALID_ARG`, states that live transcription requires a
  CoreML Engine on Apple Silicon, and names `kesha record --out … && kesha …` as
  the way to get a transcript on this platform
- AND the process exits 1 without spawning the Engine

#### Scenario: the describe document cannot be read

- GIVEN the Engine is installed but `kesha-engine describe` fails
- WHEN Maks runs `kesha record --live`
- THEN the CLI refuses rather than forwarding `--live` on the assumption that
  it is supported

> *Technical Note — `validateRecordRequest` (`src/engine.ts`) runs `validateArgv(buildRecordArgs(…), await getDescribe())`, so `--live` is refused by the `live: record.live` row of `gate_rows()` (`rust/src/protocol/describe.rs`) exactly like every other gated flag; there is no record-specific check left. The Engine-side `cfg` gate in `rust/src/capabilities.rs` is the second line of defence: a build without the streaming session rejects `--live` as one `error` event whose `code` is `E_UNSUPPORTED_PLATFORM`, exits 1, and names the two-step alternative — the same shape `record` already uses on Linux.*

### Requirement: --max-seconds defaults to 120 and must be 1–3600

The CLI SHALL default `--max-seconds` to 120 when omitted. It SHALL reject
values that are not positive integers in the range 1–3600 and exit 2 with a
message stating the valid range. The Engine stops recording when the elapsed
time reaches `max-seconds`, even if stdin remains open.

#### Scenario: Default recording stops at 120 s

- GIVEN no `--max-seconds` is passed
- WHEN Maks runs `kesha record --out note.wav` and lets it run
- THEN recording stops automatically after 120 seconds
- AND `note.wav` is written and the process exits 0

#### Scenario: Value out of range is rejected

- WHEN Ira runs `kesha record --out out.wav --max-seconds 9999`
- THEN the CLI prints an error stating `--max-seconds must be an integer
  between 1 and 3600.`
- AND the process exits 2 without spawning the Engine

#### Scenario: Non-integer value is rejected

- WHEN Maks runs `kesha record --out out.wav --max-seconds 30.5`
- THEN the CLI exits 2 with a message about the valid range

> *Technical Note — constants: `DEFAULT_MAX_SECONDS = 120`,
> `MAX_RECORD_SECONDS = 3600`. Source: `src/cli/record.ts::DEFAULT_MAX_SECONDS`
> and `src/cli/record.ts::MAX_RECORD_SECONDS`.
> Integer check: `src/cli/record.ts::resolveMaxSeconds` (`Number.isInteger`).*

### Requirement: macOS-only at runtime

The Engine SHALL return `E_UNSUPPORTED_PLATFORM` immediately when
`record` is invoked on a non-macOS platform. The CLI surfaces this as a
runtime exit 1.

#### Scenario: Ira runs kesha record on Linux CI

- GIVEN `kesha-engine` is the Linux ONNX build
- WHEN Ira runs `kesha record --out out.wav`
- THEN the Engine reports that microphone recording is supported on macOS only
- AND the process exits 1

> *Technical Note — non-macOS gate:
> `rust/src/record.rs::record_default_input_to_wav`
> (`#[cfg(not(target_os = "macos"))]` returns `E_UNSUPPORTED_PLATFORM` with
> message `"microphone recording is currently supported on macOS only"`).*

### Requirement: Records the default microphone, mixes to mono

The Engine SHALL open the OS default input device via CPAL and accept any
device sample format (F32, I16, U16). Multi-channel input SHALL be mixed down
to mono by averaging all channels in each frame. The resulting mono samples
are clamped to `[-1.0, 1.0]` before writing.

#### Scenario: Maks uses a stereo USB microphone

- GIVEN the default input device reports 2 channels
- WHEN Maks runs `kesha record --out stereo-mic.wav --max-seconds 5`
- THEN `stereo-mic.wav` is a valid mono WAV (1 channel) at the device's native
  sample rate
- AND the process exits 0

#### Scenario: No microphone is available

- GIVEN no default input device exists on the system
- WHEN Maks runs `kesha record --out out.wav`
- THEN the Engine reports `no default microphone input device found`
- AND the process exits 1

> *Technical Note — channel mix: `rust/src/record.rs::mix_frame_to_mono`
> (frame average). Clamp: `rust/src/record.rs::capture_default_input_mono`
> (`.clamp(-1.0, 1.0)`). Sample format dispatch:
> `rust/src/record.rs::build_input_stream_for_format` (F32/I16/U16 branches).*

### Requirement: Recording stops on stdin EOF or max-seconds elapsed

The Engine SHALL stop recording when either `--max-seconds` elapsed time is
reached or stdin reaches EOF (pipe closed by the caller), whichever comes
first. If stdin is a terminal, the EOF stop is not available; only
`--max-seconds` applies. Under `--live` the CLI adds a stop of its own: a write
to its stdout failing because the reader closed the pipe, on which the CLI sends
the Engine one `SIGTERM` (unreachable while the Engine delivers once, at the end).

#### Scenario: Sona stops recording by closing the pipe

- GIVEN Sona's script opens `kesha record --out captured.wav` and closes stdin
  after 3 s
- WHEN stdin EOF is detected
- THEN the Engine stops recording immediately and writes `captured.wav`
- AND the process exits 0

#### Scenario: Interactive terminal relies on max-seconds

- GIVEN Maks runs `kesha record --out note.wav --max-seconds 10` in a terminal
- WHEN 10 seconds elapse
- THEN recording stops automatically and `note.wav` is written

> *Technical Note — stdin EOF stop:
> `rust/src/record.rs::spawn_stdin_stop_thread`; the thread is only spawned
> when stdin is not a terminal (`!io::stdin().is_terminal()`). Max-seconds
> check: `rust/src/record.rs::stop_due`.*

### Requirement: A recording whose parent process exits stops within about a second

The Engine SHALL stop a `kesha record` capture within about a second of losing the process that started it — detected by its parent pid becoming 1 or changing from the one it started with — closing the microphone, removing any partially written file, and exiting non-zero, even when no signal reached it and its standard input stayed open.

#### Scenario: Ira's CLI is force-killed mid-recording

- GIVEN Ira started `kesha record --out note.wav` and the CLI is killed with SIGKILL from an interactive terminal
- WHEN about a second passes
- THEN the Engine has closed the microphone and exited non-zero
- AND `note.wav` was not left behind

#### Scenario: A recording whose caller is alive runs to its limit

- GIVEN Maks runs `kesha record --out note.wav --max-seconds 5` and lets it run
- WHEN the five seconds elapse with the caller still present
- THEN the recording completes and the WAV is written

> *Technical Note — `rust/src/record.rs::spawn_parent_watch_thread` polls `getppid`
> every 250 ms and sends `Stop::ParentExited`, on which `capture_default_input_mono`
> returns `ParentExited`; `rust/src/cli/record.rs` maps that to exit 129.*

### Requirement: `--out` produces a WAV file — IEEE-float 32-bit mono at native device rate

With `--out`, the Engine SHALL write the recording as a RIFF WAV file with format tag
`0x0003` (IEEE float), 1 channel, 32 bits per sample, at the native device
sample rate. The file SHALL include a `fact` chunk as required by the
IEEE-float WAV format. Parent directories are created if they do not exist.

#### Scenario: Output file is a valid IEEE-float WAV

- GIVEN recording completes normally
- WHEN Maks opens `note.wav` in any standard audio tool (e.g. Audacity, sox)
- THEN the tool reads it as a 32-bit float mono WAV at the device sample rate

#### Scenario: Output directory does not exist

- WHEN Maks runs `kesha record --out /tmp/new-dir/note.wav`
  and `/tmp/new-dir` does not exist
- THEN the Engine creates `/tmp/new-dir/` and writes `note.wav` there
- AND the process exits 0

> *Technical Note — WAV format tag: `FORMAT_IEEE_FLOAT = 0x0003`
> (`rust/src/record.rs::FORMAT_IEEE_FLOAT`). The writer uses plain
> `WAVE_FORMAT_IEEE_FLOAT` (not `WAVE_FORMAT_EXTENSIBLE`) to avoid CoreAudio
> interpreting a stereo layout that does not apply to mono files. `fact` chunk
> is always written. Source: `rust/src/record.rs::write_plain_mono_float_wav`.*

### Requirement: An `--out` path that cannot take the WAV is refused before the microphone opens

The Engine SHALL open the `--out` path before it opens the microphone, and SHALL refuse a path it cannot write with the Error code `E_INVALID_ARG`, a message naming `--out`, the path and the operating system's reason, and exit 1, without recording anything. Opening the path SHALL NOT truncate a file already there: the recording is written beside it and moved into place only once it succeeded, so a capture that fails leaves the earlier file untouched.

#### Scenario: Maks passes a directory as --out

- GIVEN `~/recordings` is a directory
- WHEN Maks runs `kesha record --out ~/recordings --max-seconds 30`
- THEN the Engine reports `E_INVALID_ARG` naming `~/recordings` and `Is a directory`
- AND no recording runs first
- AND the process exits 1

#### Scenario: Maks passes a symlink to a directory as --out

- GIVEN `~/latest` is a symlink to the directory `~/recordings`
- WHEN Maks runs `kesha record --out ~/latest`
- THEN the Engine reports `E_INVALID_ARG` naming `~/latest` and `Is a directory`
- AND no recording runs first
- AND the process exits 1

#### Scenario: Ira records into a directory she cannot write

- GIVEN `/srv/locked` exists and Ira has no write permission on it
- WHEN Ira runs `kesha record --out /srv/locked/note.wav`
- THEN the Engine reports `E_INVALID_ARG` naming the path and `Permission denied`
- AND the process exits 1

#### Scenario: A failed capture keeps the earlier recording

- GIVEN `~/notes/standup.wav` holds yesterday's recording
- WHEN Maks runs `kesha record --out ~/notes/standup.wav` and the capture fails before it finishes
- THEN yesterday's file is still there, byte for byte
- AND no `standup.wav.partial` is left beside it

#### Scenario: A writable path records as before

- WHEN Maks runs `kesha record --out ~/notes/standup.wav` and stops it
- THEN the WAV is written there and the success line reports it

> *Technical Note — `rust/src/record.rs::WavOutput` is opened first in
> `record_default_input_to_wav`: it probes the path without truncating it, records
> into an exclusively created, per-process-named `.partial` sibling (a planted
> symlink at that name fails instead of being followed) and renames that over
> `--out` on success; `abandon` removes the sibling and, only when nothing was
> there before, the probe file.*

### Requirement: `--out` prints a success message on stderr naming recording details

When a capture-to-WAV recording completes successfully, the Engine SHALL print a single line to
stderr of the form:

```
Recorded <path> (<sample_rate> Hz, <channels> channel, <frames> frames)
```

Stdout remains empty so the caller can detect the silent completion without
parsing. The line is the recording's outcome, not progress: `--quiet` SHALL
keep it while dropping the listening line and the elapsed-second ticker.

#### Scenario: Maks reads the confirmation

- GIVEN `kesha record --out note.wav --max-seconds 5` completes normally
- THEN stderr contains exactly one line matching
  `Recorded note.wav (44100 Hz, 1 channel, <N> frames)`
- AND stdout is empty
- AND the process exits 0

#### Scenario: Ira scripts a quiet recording

- GIVEN `kesha record -q --out note.wav --max-seconds 5` completes normally
- THEN stderr contains the `Recorded note.wav (...)` line and nothing else
- AND stdout is empty
- AND the process exits 0

> *Technical Note — success message: `rust/src/cli/record.rs::run`.
> Pluralization: `"channel"` (singular) when `channels == 1`.*

### Requirement: Recording without an installed engine fails with an install hint
`kesha record` SHALL check that the engine binary is installed before spawning it. When the engine is missing, the CLI SHALL print a human-readable error naming the missing backend and the exact install command, and exit 1. A raw runtime stack trace MUST never be the user-facing output for this condition.

#### Scenario: record before kesha install
- **WHEN** a user runs `kesha record --out x.wav` and the engine binary is not installed
- **THEN** stderr contains "No recording backend is installed" followed by the install hint, the process exits 1, and no stack trace is printed

### Requirement: An interrupted `--live` session still yields the transcript

The Engine SHALL catch SIGINT and SIGTERM during a live session, finish the streaming session, print the transcript of everything captured so far to stdout as a normal stop does, and exit `128 + signal` (130 for SIGINT, 143 for SIGTERM). The CLI SHALL treat those two exit codes from a live run as success and print no engine-failure message under the transcript. A signalled `--out` run is still a failure.

#### Scenario: Maks hits Ctrl-C after four minutes of dictation

- GIVEN Maks is part way through `kesha record --live --max-seconds 600`
- WHEN he presses Ctrl-C
- THEN stdout carries the transcript of what he said before pressing it
- AND no engine-failure message is printed under the transcript
- AND the process exits 130

#### Scenario: Raycast cancels the session

- GIVEN the Raycast extension (#947) cancels a running live session with SIGTERM
- THEN the transcript captured so far is on stdout
- AND the process exits 143

> *Technical Note — the handler is `record::interrupt` in `rust/src/record.rs`:
> `libc::signal` for both signals, with a handler that stores the number in an
> `AtomicI32` and re-arms the default disposition, so a second Ctrl-C kills a
> session whose `finish` has wedged. The capture loop polls it alongside the
> stdin-EOF and `--max-seconds` stops; `rust/src/cli/record.rs` exits
> `128 + signal` after writing stdout. CLI side: `SIGNALLED_LIVE_EXIT_CODES` in
> `src/engine.ts`, applied only when the target is live.*

### Requirement: `--live` keeps recovery audio when the session does not end normally

The Engine SHALL write the captured audio to a recovery WAV as it streams, refreshing its RIFF size fields as capture proceeds so a process killed outright leaves a readable WAV. It SHALL delete the file only after the transcript was written to stdout following a stop that saw no signal, and SHALL otherwise keep it and name its path on stderr. A session started without `--quiet` SHALL also name the path on stderr when it starts.

#### Scenario: Ira's terminal window is closed mid-dictation

- GIVEN Ira is dictating into `kesha record --live` and the process is killed
  outright, with no chance to print
- WHEN she looks for the audio afterwards
- THEN the recovery WAV named on stderr at session start is a readable mono WAV
  holding what she said
- AND `kesha <that path>` transcribes it

#### Scenario: the terminal is gone by the time the transcript is ready

- GIVEN Maks starts `kesha record --live` and closes the terminal window, and
  the Engine — spawned detached — keeps recording to `--max-seconds` because no
  SIGHUP ever reaches it
- WHEN the session finishes and the write to the closed terminal fails
- THEN the recovery WAV is kept rather than deleted, because the transcript
  never reached anyone
- AND the same holds when a pipe consumer exits before the recording stops

#### Scenario: a normal session leaves nothing behind

- GIVEN `kesha record --live --max-seconds 5` runs to its own end
- THEN the transcript is on stdout
- AND the recovery WAV has been removed

> *Technical Note — `record::spill::SpillWav` in `rust/src/record.rs` writes the
> same plain `WAVE_FORMAT_IEEE_FLOAT` mono layout as `--out`, sharing
> `wav_header_bytes`, and rewrites the RIFF/`fact`/`data` sizes every
> `SYNC_SAMPLES` (16 000, ~0.33 s at a 48 kHz device), which bounds what a
> `kill -9` costs. The guarantee covers process death, where the page cache
> stays coherent, not machine death: nothing here `fsync`s, so a power cut could
> persist the header ahead of the data it describes. Spilled samples are the
> mixed-to-mono, device-rate ones, taken before the resample to 16 kHz. The
> keep/delete decision is `record::deliver_and_settle`, which runs after the
> stdout write and reads its result. The start-of-session line is a progress
> event, which `--quiet` drops in `src/engine.ts::recordEngine`; the kept-file
> line is a warning.*

### Requirement: Recovery WAVs live under the Kesha cache and expire after seven days

Recovery WAVs SHALL live in `recordings/` under the Kesha cache, following `KESHA_CACHE_DIR`, and those older than seven days SHALL be pruned when a live session starts. A failure to create or write the recovery WAV SHALL be reported on stderr and SHALL NOT abort the session it exists to protect.

#### Scenario: an old recovery WAV is pruned

- GIVEN a recovery WAV from a session eight days ago is in `recordings/`
- WHEN Maks starts `kesha record --live`
- THEN that file is removed
- AND recovery WAVs younger than seven days stay

#### Scenario: the cache is not writable

- GIVEN the Kesha cache directory cannot be written
- WHEN Maks runs `kesha record --live`
- THEN stderr warns that this session has no recovery audio
- AND the session records and transcribes as usual

> *Technical Note — directory: `spill::recovery_dir`, which is
> `models::cache_dir().join("recordings")`; retention: `spill::RETENTION`, pruned
> by `spill::prune_stale_spills` in `open_recovery_spill`.*

## Open Issues

- Device selection (`--device`) is not implemented; only the OS default input
  is used. Feature request tracked separately.
- With `--out` the sample rate is device-native (commonly 44100 Hz or 48000 Hz).
  The transcription pipeline resamples to 16 kHz internally; no explicit
  `--rate` flag exists on `kesha record`.
- `--live` shipped in Engine v1.24.10 and the Pinned Engine is v1.24.11, so a
  current CoreML install advertises `record.live`. Consumers still probe for it
  rather than assuming it — the Raycast extension does (#947) — because the ONNX
  Engine never advertises it and older CLIs remain in the wild.
