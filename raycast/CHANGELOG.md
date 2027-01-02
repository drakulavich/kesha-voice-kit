# Kesha Voice Kit Changelog

## [Dictate into any app] - {PR_MERGE_DATE}

- Dictate without a Raycast window: a small capsule with a live waveform, the time and the microphone's name floats over the app you are in, which keeps the keyboard focus.
- Stop with the same hotkey or Enter, cancel with Esc.
- Paste the text into the active field and leave it on the clipboard. When the recording stops by itself, after 45 s of silence or 30 minutes, the text is only copied.
- Add **Dictation History**: the last 200 transcripts, kept in Raycast's encrypted storage on your Mac, with a search that marks the found words. Errors open there too.
- Use the speech model that `kesha <file>` picks, so an installed GigaAM or Cohere now applies to dictation.
- Say at once when Raycast has no microphone permission, instead of after the recording.
- Show a short message that names the microphone, not an error, when a recording under 3 s holds no speech, as after an accidental double press.
- Record for up to 30 minutes instead of 5, and remove the **Max Recording Seconds** preference.
- Rename **Dictate to Clipboard** to **Dictate**.
- Remove the recording window with its signal percentage, input format and remaining time, and the transcription during recording on Apple Silicon: a recording is transcribed once you stop.

## [Transcribe while you speak on Apple Silicon] - 2026-09-01

- Transcribe during recording on Macs whose engine supports it, so the transcript is ready the moment you stop instead of after a separate wait. The session now runs one process rather than two, and no audio file is written or cleaned up.
- Keep the previous record-then-transcribe flow everywhere else, including Intel Macs and older CLI versions, with no change in behaviour.
- Tell you to check macOS Microphone permission when a session produces no text, on both flows.

## [Sturdier setup detection] - 2026-08-03

- Detect whether the engine is installed from the CLI's machine-readable status output instead of matching its wording, so a reworded CLI message can no longer be mistaken for a broken install. Older CLIs keep working through the previous check.
- Refuse to start a session when the engine is installed but cannot run, instead of recording audio that could never be transcribed, and say how to repair it.
- Tell a CLI/extension version mismatch apart from a broken engine, so the suggested fix matches the actual problem.

## [Setup guidance and faster failure feedback] - 2026-07-27

- Rewrite the "kesha CLI not found" message as numbered setup steps, leading with Homebrew so the guidance works without knowing about bun, and include the required `kesha install` step.
- Add actions to the error view: copy the error text, open extension preferences, or open the setup guide.
- Check the CLI and engine before recording starts, so an unfinished setup shows the exact remaining command instead of a recording that cannot produce a transcript.
- Warn within ~8 s when the microphone delivers no signal, pointing at the macOS Microphone permission, instead of leaving the session silent until it times out.
- Stop recording after the silence auto-stop even when the level meter never starts, so a session with a dead meter no longer runs to the full duration.

## [Initial Version] - 2026-07-24

- Add **Dictate to Clipboard** command: records from the default microphone, transcribes locally with Kesha Voice Kit, and copies the transcript to the clipboard.
- Auto-detect the `kesha` binary across common global install locations so Raycast's GUI environment does not require manual PATH setup.
- Add a max recording duration preference to prevent runaway microphone sessions.
