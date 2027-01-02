# Raycast Extension Specification

## Purpose

The Raycast extension gives Maks a one-hotkey dictation surface on top of the
CLI: he presses a hotkey over any app, speaks, presses it again, and the
transcript lands in the field he was typing in and on his clipboard, without a
terminal, a file to manage, or a round trip to a cloud service. Everything stays
local: a helper inside the extension records the default microphone, the CLI
transcribes the audio, and the extension deletes it.

The extension is a thin shell, deliberately: it owns the recording, the capsule
that shows it, the delivery, the history of transcripts and error presentation,
while every speech decision (model, VAD, language) belongs to the CLI and the
Engine underneath it.

## Non-Goals

- The extension does not bundle, download, or update the CLI, the Engine, or any
  model. The Never-auto-download rule holds unchanged: missing pieces surface as
  an actionable error pointing at `bun add -g` or `kesha install`.
- It exposes no transcription options — no language, VAD or Output format
  controls. Those stay on the CLI.
- It does not offer TTS, file transcription, or batch work: one dictation at a
  time, from one microphone.
- It does not show text while Maks speaks: a recording is transcribed once it has
  ended.
- It is macOS-only and makes no attempt to degrade gracefully elsewhere —
  Raycast itself is macOS-only.
- Device selection is not offered; the OS default input device is used, and
  the capsule names it.

## Requirements

### Requirement: The CLI is located by preference, then by a fixed probe list

The extension SHALL use the `kesha` binary named by the **Kesha Binary Path**
preference when it is set, and otherwise SHALL probe a fixed list of common
global install locations. When the resolved path is a script with a
`#!/usr/bin/env <interp>` shebang, the extension SHALL invoke it through an
interpreter it locates by absolute path, because Raycast's GUI environment does
not inherit the user's shell `PATH`.

#### Scenario: Maks installed the CLI with bun and set nothing

- GIVEN `kesha` is at `~/.bun/bin/kesha` and the preference is empty
- WHEN Maks starts a Dictation session
- THEN the extension finds the binary by probing and recording starts
- AND no `PATH` configuration was required of Maks

#### Scenario: The CLI cannot be found

- GIVEN no `kesha` exists at any probed location and the preference is empty
- WHEN Maks starts a Dictation session
- THEN the window for errors shows `kesha CLI not found.` together with a hint naming the
  preference, the `bun add -g @drakulavich/kesha-voice-kit` install command, and
  every location that was probed
- AND no capsule appears and no recording is started

> *Technical Note — probe order:
> `raycast/src/lib/kesha-bin.ts::FALLBACK_CANDIDATES` (`~/.bun/bin`,
> `/opt/homebrew/bin`, `/usr/local/bin`, `~/.npm-global/bin`, `~/.local/bin`).
> Resolution: `raycast/src/lib/kesha-bin.ts::resolveKeshaBin`;
> shebang/interpreter handling: `raycast/src/lib/kesha-bin.ts::buildSpawn`
> against `raycast/src/lib/kesha-bin.ts::INTERPRETER_CANDIDATES`. Not-found
> text: `raycast/src/lib/kesha-bin.ts::notFoundMessage`. Surfaced at
> `raycast/src/lib/dictation-controller.ts::runDictation`.*

### Requirement: Idle auto-stop ends recording after 45 s of no speech

The extension SHALL treat a continuous **listening** stretch as idle: it SHALL warn Maks in the capsule at 30 seconds and SHALL stop recording 15 seconds later, so an abandoned session never runs to the full cap. Any detected signal SHALL reset the idle countdown. The verdict SHALL depend only on how loudly Maks is speaking, never on how many channels his input device exposes.

#### Scenario: Maks walks away mid-session

- GIVEN a Dictation session has been recording silence for 30 seconds
- THEN the capsule warns that recording will stop soon
- WHEN a further 15 seconds of silence pass
- THEN recording stops on its own, and the audio captured so far proceeds to Transcription

#### Scenario: Maks pauses to think and resumes

- GIVEN 20 seconds of silence have elapsed within a Dictation session
- WHEN Maks starts speaking again
- THEN the idle countdown resets and no warning is shown
- AND recording continues until he stops it or the cap is reached

#### Scenario: Maks speaks after the warning

- GIVEN the capsule warns after 30 seconds of silence
- WHEN Maks speaks again
- THEN the warning disappears and the idle countdown starts over

#### Scenario: Maks dictates through a multi-channel audio interface

- GIVEN Maks records through an interface that exposes several inputs and his microphone is plugged into one of them
- WHEN he speaks at the level that reads as **signal** on his built-in microphone
- THEN the level reads as **signal** and the idle countdown resets

#### Scenario: A sample carries no usable level

- GIVEN a level sample whose channel levels are missing or not numbers
- WHEN the Dictation session is recording
- THEN that sample reads as **listening**, and Idle auto-stop can still fire

### Requirement: A recording that yields no transcript is kept

The extension SHALL keep a captured recording, and name its path in the Error, whenever Transcription times out, fails for any other reason or returns no text for a recording of 3 seconds or longer. It SHALL keep nothing that Maks discarded with Esc. A kept recording left by an earlier session SHALL be pruned once it is older than a week.

#### Scenario: The CLI fails on a captured recording

- GIVEN a captured recording and a CLI that exits non-zero during Transcription
- WHEN the Error is shown
- THEN the recording is still on disk and the Error names its path and a `kesha "<path>"` command to transcribe it manually

#### Scenario: A week-old kept recording is pruned

- GIVEN one recording kept eight days ago and another kept two days ago
- WHEN Maks starts a new Dictation session
- THEN the eight-day-old recording is deleted and the two-day-old one is left alone

### Requirement: CLI stderr reaches Maks unedited

A non-zero Exit code SHALL be surfaced using the CLI's own stderr text, line breaks included, so the Engine's Error code and hint reach Maks unedited.

#### Scenario: A multi-line Error keeps its shape

- GIVEN a Transcription that fails with a multi-line Error containing a blank line and an install hint
- WHEN the Error is shown
- THEN the blank line and the install hint appear exactly as the CLI wrote them

#### Scenario: CRLF line endings are not read as overwrites

- GIVEN a CLI whose stderr ends each line with CRLF
- WHEN the Error is shown
- THEN every line keeps its full text

#### Scenario: The CLI fails without a message

- GIVEN a CLI that exits non-zero and writes nothing to stderr
- WHEN the Error is shown
- THEN it names the exit code

### Requirement: Recorded audio is written to a private temp directory and deleted

The extension SHALL record into a per-session temporary directory it creates, and SHALL delete that directory when the Dictation session ends, on success, failure and cancellation alike, except for a recording kept under "A recording that yields no transcript is kept" or left when Raycast quit. Audio SHALL never be written to a user-visible location and SHALL never leave the machine.

#### Scenario: Nothing is left behind after a normal session

- GIVEN a Dictation session that delivers a transcript
- WHEN the session ends
- THEN its temporary directory and the WAV inside it no longer exist

#### Scenario: Nothing is left behind when no usable recording was captured

- GIVEN a Dictation session that is cancelled or fails before capture completes, or whose capture is confirmed silent
- WHEN the session ends
- THEN the temporary directory is still removed
- AND no partial recording remains on disk

### Requirement: Not-found guidance works for users without bun
When the kesha CLI cannot be resolved, the extension's guidance SHALL present a Homebrew-first install path, mention the bun alternative, include the mandatory `kesha install` follow-up step, and demote the probed-paths listing to a secondary troubleshooting line.

#### Scenario: Store user without the CLI
- **WHEN** the extension cannot find the kesha binary
- **THEN** the window for errors shows numbered setup steps (install CLI, run `kesha install`) understandable without prior knowledge of bun

### Requirement: Error views are actionable
Every error state SHALL render an ActionPanel with at least: copy the error text, open extension preferences, and open the setup guide.

#### Scenario: any error state
- **WHEN** the extension shows an error Detail
- **THEN** the user can copy the error, open preferences, or open the setup guide without leaving Raycast

### Requirement: Setup problems surface before recording

Before entering the recording state, the extension SHALL probe the resolved CLI (version/engine availability) and, on failure, open the window for errors with the finish-setup text naming the exact remaining command instead of starting a recording that cannot succeed.

The probe SHALL decide Engine availability from the CLI's machine-readable status
output rather than by matching human-readable prose. A probe that cannot run at all
SHALL continue to fail open.

#### Scenario: CLI present but engine not installed

- **WHEN** Maks starts dictation with the CLI installed but `kesha install` never run
- **THEN** the window opens with the finish-setup text, which names `kesha install`, and no capsule appears

#### Scenario: Engine present, structured probe succeeds

- **GIVEN** the resolved CLI produces machine-readable status output and the Engine is installed
- **WHEN** Maks starts a Dictation session
- **THEN** the probe reports the Engine as available without inspecting any human-readable text
- **AND** recording starts and no window opens

#### Scenario: Engine present but unusable

- **GIVEN** the Engine binary exists but cannot report its capabilities (corrupt or incompatible)
- **WHEN** Maks starts a Dictation session
- **THEN** the probe reports the Engine as unavailable despite it being present
- **AND** the finish-setup text names repairing the install, distinct from the never-installed wording
- **AND** no recording starts

#### Scenario: Older CLI without machine-readable status

- **GIVEN** the resolved CLI predates the machine-readable status output
- **WHEN** Maks starts a Dictation session with no Engine installed
- **THEN** the probe falls back to the prose marker and still opens the window with the finish-setup text
- **AND** an installed Engine on that same older CLI still starts recording normally

#### Scenario: Structured output that breaks the contract

- **GIVEN** the resolved CLI emits machine-readable output without the presence field
- **WHEN** Maks starts a Dictation session
- **THEN** the probe reports the Engine as unavailable rather than falling back to the prose match
- **AND** the finish-setup text names a CLI/extension version mismatch, not a broken Engine
- **AND** no recording starts

#### Scenario: Machine-readable output that is not a status object

- **GIVEN** the resolved CLI emits valid JSON whose top-level value is an array or a scalar
- **WHEN** Maks starts a Dictation session
- **THEN** the probe treats it as a contract failure, not as an older CLI's output
- **AND** no recording starts

#### Scenario: Probe cannot run

- **WHEN** the resolved CLI cannot be spawned or exits unexpectedly during the probe
- **THEN** the probe fails open and the Dictation session proceeds
- **AND** any real problem is reported by the CLI's own error path

> *Technical Note — sources: `raycast/src/lib/kesha-bin.ts::probeEngineAvailability`,
> which spawns `kesha status --json` and branches on stdout kind:
> `classifyStatusStdout` accepts only a JSON object, `readStructuredStatus` requires
> `engine.installed` to be a boolean and treats a null `engine.capabilities` as
> unusable, and `proseSaysEngineMissing` matches the legacy marker on the Binary
> line. The verdict reaches the finish-setup text through `EnginePreflightResult.reason`
> (`"missing"` / `"unusable"`), which `dictation-controller.ts` maps to distinct
> messages. `raycast/` is mirrored into `raycast/extensions`, so a change here
> needs a follow-up upstream sync. Reading structured output means rewording the CLI's
> status text cannot break a published extension. A probe that cannot run fails open so
> the CLI's own guards report the real problem with a better message than the probe
> could.*

### Requirement: A present but unusable Engine is caught before recording

Engine availability SHALL mean present AND reporting readable capabilities, a
non-empty structured value rather than merely a non-null one. The probe SHALL treat a
present Engine without them as unavailable, and the finish-setup text SHALL word that
case apart from a never-installed Engine in both message and hint, the hint naming
both `kesha install --no-cache` and the repair route for a read-only engine
directory.

#### Scenario: A healthy Engine reports its capabilities

- GIVEN the Engine is installed and `kesha status --json` reports a non-empty
  `engine.capabilities`
- WHEN Maks starts a Dictation session
- THEN recording starts and no window opens

#### Scenario: The Engine reports an empty capabilities object

- GIVEN `kesha status --json` reports `engine.installed: true` and
  `engine.capabilities: {}`
- WHEN Maks starts a Dictation session
- THEN the window for errors reads `Kesha's engine is installed but not working.`
- AND the hint names `kesha install --no-cache` and repairing a read-only (Nix)
  install through its package manager
- AND no recording starts

> *Technical Note — an unusable Engine would otherwise fail during Transcription,
> after the recording is gone (#647). A plain `kesha install` takes the cached-engine
> path and only re-trusts an existing binary, so repair needs `--no-cache`; on a
> read-only engine directory (a Nix-store install) that flag is a no-op, and the probe
> cannot tell the two topologies apart, so the hint names both rather than promising a
> repair that would silently skip. Sources: `capabilitiesAreReadable`, `REPAIR_HINT`
> in `raycast/src/lib/kesha-bin.ts`; `preflightMessage` in
> `raycast/src/lib/dictation-controller.ts`.*

### Requirement: The prose fallback is reserved for output that is not machine-readable

When the CLI's status output is not machine-readable, the probe SHALL fall back to
the previous prose marker, matched on the Engine binary line only, and only when the
output is recognisably a status report; unrecognisable output SHALL fail open.
Machine-readable output that breaks the contract SHALL be treated as an unavailable
Engine, never passed to the prose fallback, and SHALL be reported as a version
mismatch between CLI and extension rather than a broken Engine.

#### Scenario: Another line of an older CLI's output carries the marker

- GIVEN an older CLI whose human status shows the Engine binary as installed and
  `not installed` on an unrelated line
- WHEN Maks starts a Dictation session
- THEN the probe reads only the Binary line, reports the Engine as available and
  recording starts

#### Scenario: The status object has the wrong presence type

- GIVEN the resolved CLI emits a JSON object whose `engine.installed` is the string
  `"yes"`
- WHEN Maks starts a Dictation session
- THEN the window for errors reads `Kesha CLI and this extension are out of sync.`
- AND no recording starts

#### Scenario: Output that is neither JSON nor a status report

- GIVEN the resolved CLI prints text with no Binary line
- WHEN Maks starts a Dictation session
- THEN the probe fails open and the Dictation session proceeds

> *Technical Note — the prose fallback exists because the extension is distributed
> through the Raycast Store and cannot assume the CLI on a given machine matches it.
> Structured output missing the presence field would also fail the prose match and be
> reported as a healthy Engine, so it fails closed: that costs Maks a dismissible setup
> window, while failing open costs him a Dictation session. A contract failure is a
> version mismatch because re-downloading the Engine would not resolve it. The Binary
> line anchor keeps an unrelated line rendered with the same missing-marker from being
> misread as the Engine being absent. Sources: `classifyStatusStdout`,
> `readStructuredStatus`, `proseSaysEngineMissing` and `CONTRACT_HINT` in
> `raycast/src/lib/kesha-bin.ts`.*

### Requirement: Dictation runs without a window

The extension SHALL dictate from a command that opens no Raycast window and never takes the keyboard focus from the app Maks is in. It SHALL offer one more command, with a window, for the history of transcripts and for errors, and SHALL declare macOS as its only supported platform.

#### Scenario: Maks starts dictating from a text field

- GIVEN the cursor is in a text field of any app
- WHEN Maks presses the hotkey of the dictation command
- THEN the capsule appears over the app and recording starts
- AND the text field keeps the keyboard focus

#### Scenario: Maks starts from Raycast search

- GIVEN the Raycast window is open over the app
- WHEN Maks runs the dictation command from it
- THEN the Raycast window closes before recording starts

#### Scenario: Store hides the extension off macOS

- GIVEN a Raycast client on an unsupported platform
- WHEN the Store lists extensions
- THEN this extension is not offered, because its manifest declares macOS only

### Requirement: The capsule shows that and what the microphone hears

While recording, the extension SHALL show a capsule with a waveform that follows the loudness of the recorded sound, the elapsed time and the name of the microphone that records, beside a microphone icon. While transcribing it SHALL say so, and it SHALL disappear when the Dictation session ends. It SHALL stay visible over full-screen apps and SHALL let mouse clicks through.

#### Scenario: Maks speaks

- GIVEN a Dictation session is recording
- WHEN Maks speaks and then pauses
- THEN the waveform rises with his voice and falls in the pause
- AND the elapsed time keeps pace with the wall clock

#### Scenario: The wrong microphone is the default

- GIVEN the default input is a display's microphone and not the one in front of Maks
- WHEN he starts a Dictation session
- THEN the capsule names the display's microphone, so he can cancel and change it

#### Scenario: The microphone is unplugged while recording

- GIVEN a Dictation session is recording from a USB microphone
- WHEN the microphone is unplugged
- THEN recording ends and what was captured is transcribed and delivered
- AND no other microphone is recorded under the first one's name

### Requirement: The same hotkey or Enter stops, Esc discards

The extension SHALL stop recording and transcribe when Maks launches the dictation command again or presses Enter, and SHALL end the Dictation session without a transcript when he presses Esc, while recording or transcribing. These keys SHALL NOT reach the app, and SHALL work in it again once the session ends. At most one Dictation session SHALL run at a time.

#### Scenario: Maks stops with the hotkey

- GIVEN a Dictation session is recording
- WHEN Maks launches the dictation command again
- THEN the recording ends and is transcribed, and no second session starts

#### Scenario: Maks changes his mind

- GIVEN a Dictation session is recording or transcribing
- WHEN Maks presses Esc
- THEN the capsule disappears, nothing is pasted and the clipboard is untouched
- AND the recording is deleted

#### Scenario: Enter is pressed while transcribing

- GIVEN a Dictation session is transcribing
- WHEN Maks presses Enter
- THEN nothing happens: the session goes on, and the app does not get the key

#### Scenario: The hotkey is pressed while transcribing

- GIVEN a Dictation session is transcribing
- WHEN Maks launches the dictation command again
- THEN the running session goes on and no second one starts

#### Scenario: The hotkey is pressed twice at once

- GIVEN no Dictation session is running
- WHEN the dictation command is launched twice before the capsule appears
- THEN one capsule appears and one recording runs

### Requirement: The transcript lands in the active field and on the clipboard

On success the extension SHALL put the trimmed transcript on the clipboard and paste it into the app in front. When Idle auto-stop or the time limit ended the recording, or Raycast lacks the macOS Accessibility permission that pasting needs, it SHALL only copy, and say so. A transcript that is empty after trimming SHALL leave the clipboard untouched: under 3 seconds of recording it SHALL show a message that names the microphone and delete the recording, otherwise it SHALL be an Error.

#### Scenario: Maks dictates into a text field

- GIVEN Maks stopped a recording with speech
- WHEN Transcription returns the text
- THEN the text appears at the cursor and the capsule disappears
- AND the clipboard holds the same text

#### Scenario: No text field is active

- GIVEN the app in front has no active text field
- WHEN the transcript is delivered
- THEN the text is on the clipboard, ready to paste elsewhere

#### Scenario: Raycast may not paste into other apps

- GIVEN Raycast has no Accessibility permission
- WHEN the transcript is delivered
- THEN the text is on the clipboard and in the history
- AND a message says that it was copied, and that pasting needs Accessibility for Raycast

#### Scenario: A forgotten session stops after silence

- GIVEN Maks dictated a sentence and walked away
- WHEN Idle auto-stop ends the recording
- THEN the transcript is copied and a message says that it stopped after silence and copied the text
- AND nothing is pasted into the app in front

#### Scenario: Nothing intelligible was said

- GIVEN a recording of 3 seconds or longer whose Transcription returned only whitespace
- WHEN the Dictation session ends
- THEN the Error reads `No speech was detected in the recording.`
- AND nothing is pasted, the clipboard is untouched and the recording is kept

#### Scenario: The hotkey is pressed twice by accident

- GIVEN Maks stopped a recording after 0.2 seconds, before he spoke
- WHEN the Dictation session ends without a transcript
- THEN a message that disappears by itself reads `No speech heard from MacBook Pro Microphone.`
- AND no window opens, the clipboard is untouched and the recording is deleted

### Requirement: A recording ends after 30 minutes

The extension SHALL end a recording that has run for 30 minutes, so a forgotten session in a noisy room cannot record without end. The limit SHALL NOT be a preference.

#### Scenario: Maks speaks for 30 minutes

- GIVEN a Dictation session that has recorded speech for 30 minutes
- THEN recording ends by itself, the transcript is copied and kept in the history, and a message says so
- AND nothing is pasted into the app in front

### Requirement: Errors open in a window

Because the dictation command has no window, the extension SHALL open its command with a window, in place of the history, when a Dictation session fails, showing the Error in full.

#### Scenario: Maks acts on an Error

- GIVEN the window shows an Error of a Dictation session
- WHEN Maks opens its actions
- THEN he can copy the Error, open the extension's preferences or open the setup guide

#### Scenario: Transcription fails

- GIVEN a captured recording and a CLI that exits non-zero
- WHEN the Dictation session ends
- THEN the window opens with the CLI's own text, the path of the kept recording and the command that transcribes it

### Requirement: Past transcripts are kept in a history

The extension SHALL save every transcript before it delivers it, and its command with a window SHALL list the last 200, newest first, over the full width, with how long ago each was dictated, searchable by text. Maks SHALL be able to open one in full, with its date and time and the found words marked, to paste it into the app in front, to copy it, to delete it, and to delete them all. The history SHALL stay on the Mac, in Raycast's encrypted storage, and SHALL hold text only, never sound.

#### Scenario: The text went into the wrong window

- GIVEN Maks switched apps while his speech was being transcribed
- WHEN he opens the history from the right app and presses Cmd+Enter on the first item
- THEN that transcript is pasted into the app he came from

#### Scenario: Maks looks for an older text

- GIVEN the history holds several transcripts
- WHEN Maks types a word from one of them
- THEN only the transcripts with that word are listed, each title starting near it and marking it
- WHEN he presses Enter on one of them
- THEN its full text opens, with the word marked and the date and time above it
- AND Enter pastes it, and Esc returns to the list

#### Scenario: The history is full

- GIVEN the history holds 200 transcripts
- WHEN Maks dictates another one
- THEN it is the first in the list and the oldest one is gone

#### Scenario: A session without a transcript

- GIVEN a Dictation session that Maks discards with Esc or that ends with an Error
- WHEN he opens the history
- THEN it holds no item for that session

#### Scenario: Maks deletes everything

- GIVEN the history holds transcripts
- WHEN Maks chooses to delete them all and confirms
- THEN the list is empty and no transcript is left in the storage

#### Scenario: Nothing was dictated yet

- GIVEN an empty history
- WHEN Maks opens it
- THEN it says how to start dictating

### Requirement: A silent recording is refused before Transcription

The extension SHALL fail the Dictation session when a recording of 3 seconds or longer contains no sample above the silence threshold, naming the two plausible causes, macOS Microphone permission for Raycast and the selected input device with its name, instead of spending time on a Transcription that would return nothing. A shorter one SHALL end with the message of a short recording without text, also without Transcription.

#### Scenario: Raycast lacks Microphone permission

- GIVEN Maks has refused Raycast access to the microphone
- WHEN he starts a Dictation session
- THEN the window names the permission and where to grant it, and nothing is recorded

#### Scenario: The microphone is muted

- GIVEN a microphone muted in hardware, so a recording of 3 seconds or longer is digital silence
- WHEN the Dictation session finishes recording
- THEN the window shows that the recorded audio is silent, and names the permission and the microphone that was used
- AND the CLI is never asked to transcribe

#### Scenario: Audible speech passes the check

- GIVEN the recording contains speech
- WHEN the Dictation session finishes recording
- THEN the silence check passes and Transcription starts immediately

### Requirement: The CLI transcribes the recording, within a timeout that grows with it

The extension SHALL obtain the transcript by running the CLI's default Transcription command on the recorded file and reading its stdout, so the CLI picks the model. It SHALL abandon a Transcription that has not finished within a timeout that scales with the recording's length (a fixed floor plus a per-second allowance), so a recording of 30 minutes cannot fail purely because of the timeout.

#### Scenario: GigaAM is installed

- GIVEN GigaAM is installed and `kesha <file>` picks it for Russian
- WHEN Maks dictates in Russian
- THEN the transcript is the one `kesha <file>` gives for the same recording

#### Scenario: Models are missing

- GIVEN the CLI exits non-zero with an `E_MODEL_MISSING` Error code and an install hint
- WHEN the Dictation session reaches Transcription
- THEN the window shows the CLI's own stderr message, hint included
- AND the extension does not attempt any download of its own

#### Scenario: A long recording gets a proportional timeout

- GIVEN a recording captured over 120 seconds
- WHEN Transcription starts
- THEN the timeout is the floor plus 120 × the per-second allowance, not a fixed 60 seconds

#### Scenario: Transcription hangs

- GIVEN a Transcription that produces no result before its scaled timeout
- WHEN the timeout expires
- THEN the process is terminated and the window shows `kesha transcription timed out after N seconds.` for that recording's timeout
- AND the recorded audio is kept, and the Error names its path and a `kesha "<path>"` command to transcribe it manually

### Requirement: No process of a session outlives it

Every child process the extension starts SHALL be gone when its Dictation session ends by completion, Esc or an Error. When Raycast quits or ends the command, the capsule SHALL close at once, and a running Transcription SHALL end by itself without delivering anything. A process that ignores a cooperative stop SHALL be terminated, with its whole process group. The microphone SHALL be released as soon as recording ends.

#### Scenario: Raycast quits while recording

- GIVEN a Dictation session is recording
- WHEN Raycast quits or ends the command
- THEN the capsule closes by itself, the microphone is released, and Enter and Esc work in every app again

#### Scenario: Raycast quits while transcribing

- GIVEN a Dictation session is transcribing
- WHEN Raycast quits or ends the command
- THEN the capsule closes, and the CLI exits when it is done
- AND nothing is pasted, and the recording is pruned like a kept one after a week

#### Scenario: A wedged transcriber is force-killed

- GIVEN a Transcription that ignores SIGTERM
- WHEN Esc or the timeout ends it
- THEN SIGKILL follows 3 s later and the process group is gone

#### Scenario: The helper dies while recording

- GIVEN a Dictation session is recording
- WHEN the process that draws the capsule dies
- THEN the session ends with an Error in the window, and nothing is pasted

## Open Issues

- A digitally silent recording is told from a missing Microphone permission, but not
  from a microphone muted in hardware or the wrong input device, so that error
  names all of them.
- A second launch reaches the running Dictation session because Raycast starts it
  beside the first one. That, the path of the compiled helper and the form of its
  arguments are not documented by Raycast; only the manual check of a release
  would notice a change.
- `raycast/CHANGELOG.md` and the Store listing are versioned separately from the
  CLI: nothing in CI fails when a CLI change alters behaviour this spec
  describes. Keeping them in step is manual today.
- The extension is published from `raycast/` in this repo by copying into
  `raycast/extensions`; the divergence that produced PR
  raycast/extensions#29681 (review fixes landing upstream only) has no automated
  guard.
- The fallback path means the prose marker `"not installed"` in `kesha status`
  stays a load-bearing string for as long as older CLIs are in the wild. There is
  no agreed point at which the fallback can be dropped, and nothing fails loudly
  if the marker is reworded while the fallback is still relied upon.
- The prose fallback cannot detect a present-but-unusable Engine: an older CLI's
  human output says "probe failed" on a line the marker match does not read, so on
  those CLIs a corrupt Engine still reaches recording and fails during
  Transcription. This matches today's behaviour and is not a regression, but it
  means the broken-Engine guarantee holds only on the structured path.
- "Readable capabilities" is a weaker guarantee than "Dictation will succeed": it
  says the Engine can describe itself, not that ASR models are present. The CLI
  now validates the capabilities shape before reporting it, but the extension
  keeps its own check because it meets whatever CLI version is on the machine,
  including ones that predate that validation.
- The multi-channel guarantee of Idle auto-stop is verified by arithmetic and
  unit tests, not on hardware: no multi-channel input device was available. The
  single-channel path was measured on a real microphone (183 samples over 20 s,
  1/183 classified as speech in a quiet room, consistent with the 7/101 recorded
  in #648).
- "Loudest channel" is a heuristic for "the channel Maks is speaking into". On a
  device where a different input carries something louder than his voice — a line
  input fed by music, say — the meter follows that instead, and Idle auto-stop
  would not fire. This is the same direction of failure as a noisy room, which
  #670 accepted deliberately, but it is now reachable through a second route and
  nothing warns about it.
- `raycast/CHANGELOG.md` in this repository has no `[Silence auto-stop now
  works]` section at all: #670 backported the code from
  `raycast/extensions#29936` without the changelog entry, so neither the
  threshold fix nor the multi-channel one is recorded for Store users on this
  side of the mirror. The upstream copy carries both. Left unresolved rather than
  guessed at, because the two copies' changelogs are reconciled at mirror-sync
  time and the merge-date placeholder is upstream's convention.
