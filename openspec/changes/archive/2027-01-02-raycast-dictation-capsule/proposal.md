Tracking issue: [#2039](https://github.com/drakulavich/kesha-voice-kit/issues/2039)
Consult: c-4c07d924e90b

## Why

Dictating from Raycast takes an extra step and hides the app Maks dictates into.
**Dictate to Clipboard** opens a Raycast window over it, shows the input level as a
percentage, and leaves the text on the clipboard: he still has to close the window
and paste. Raycast's own Dictation floats a small capsule with a waveform over the
app and puts the text into the field that was active. It is paid and sends the audio
to a cloud service.

## What Changes

- **BREAKING** The dictation command has no window. A capsule over the app shows a
  live waveform, the time and the microphone's name, and never takes the keyboard
  focus.
- The same hotkey or Enter stops the recording, Esc cancels.
- The transcript is pasted into the active field and stays on the clipboard.
- After 45 s of silence the recording stops by itself, and the text is only copied.
- **BREAKING** A Swift helper in the extension records the microphone. The extension
  no longer runs `kesha record`, in either form.
- **BREAKING** Live Transcription in the extension goes away. Every recording is
  transcribed after it ends, by the model `kesha <file>` picks, so an installed
  GigaAM or Cohere now applies to dictation.
- **BREAKING** The **Max Recording Seconds** preference goes away. A recording ends
  after 30 minutes, and its text is only copied.
- The result view, the input format, the signal percentage and the remaining time go
  away.
- A second command, with a window, lists the last 200 transcripts, to paste or copy one
  again. Errors open in it too, because a command without a window cannot show
  multi-line text or actions.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `raycast-extension`: how a Dictation session is started, shown, stopped and
  delivered, and who records.

## Impact

- `raycast/`: a new `swift/` package, `src/dictate-to-clipboard.ts` without a view, a
  new view command for the history and errors, the controller and its tests. Deleted with their
  tests: `signal-meter.ts`, `mic-info.ts`, `recording-monitor.ts`, `recording-view.ts`,
  `wav.ts`, the live half of `process-tasks.ts`, the view's state in the controller and
  the `@raycast/utils` dependency. The level parsing and the loudest-channel rule move
  out of `signal-meter.ts` with their tests.
- `openspec/specs/GLOSSARY.md` (Dictation session, Signal meter, Idle auto-stop),
  `docs/product-positioning.md` (lines about dictation to the clipboard and about
  Parakeet only), `README.md`, `raycast/README.md`, `raycast/CHANGELOG.md`.
- CI: a macOS job has to build the Swift package when `raycast/swift/` or the
  extension's manifest changes. Today the extension is checked on Linux only.
- No change to the CLI or the Engine. `kesha record --live` stays for the terminal.

## Non-goals

- Text appearing while Maks speaks.
- Push-to-talk, styles, vocabulary, automatic Enter after the paste.
- Keeping the sound of a dictation in the history, editing its texts, a setting for its
  length.
- Choosing a microphone in the extension: the macOS default is used, and the capsule
  names it.
- Transcription options in the extension.
