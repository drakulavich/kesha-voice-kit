# Kesha Voice Kit - Raycast extension

Offline microphone dictation for Raycast, powered by the [Kesha Voice Kit](https://github.com/drakulavich/kesha-voice-kit) CLI. Recording and transcription stay local; no API keys, no cloud roundtrips.

[![Install from the Raycast Store](https://www.raycast.com/drakulavich/kesha-voice-kit/install_button@2x.png)](https://www.raycast.com/drakulavich/kesha-voice-kit)

## Commands

### Dictate

Give it a hotkey, for example `⌃⌥D`, in Raycast's settings. Put the cursor where you want the text, press the hotkey and speak. A small capsule floats over the app while you do, and the app keeps the keyboard focus.

- **Stop** — press the hotkey again, or Enter. The recording is transcribed on your Mac, and the text goes into the active field and on the clipboard.
- **Cancel** — press Esc, also while the text is being transcribed. The recording is deleted.
- **The capsule** shows a live waveform, the time and, beside a microphone icon, the name of the microphone, so you can tell at a glance whether the right device records.
- **Silence** — after 30 s without speech the capsule warns, and 15 s later the recording stops on its own. The text is then only copied, never typed into whatever window is in front.
- **Nothing said** — a recording under 3 s without speech ends with a short message that names the microphone. A longer one opens the error window.
- **Length** — a recording ends after 30 minutes, and its text is only copied too.

Pasting needs the Accessibility permission for Raycast. Without it the text is only copied, and a message says so.

### Dictation History

Lists the last 200 transcripts, newest first, with how long ago you dictated each. Type to search: the found words stand in 【】. Press Enter to read one in full, with its date and the found words marked, and Enter again to paste it. `⌘↵` pastes straight from the list; copy and delete are in the action panel. The texts stay in Raycast's encrypted storage on your Mac, and no sound is kept with them.

Errors of a dictation open here too, with actions to copy the text, open the preferences and open this guide.

### Languages

Dictation uses the model that `kesha <file>` picks: Parakeet with its [25 languages](https://github.com/drakulavich/kesha-voice-kit/blob/main/docs/languages.md#speech-to-text), or GigaAM and Cohere for their languages once you install them.

If a model is missing, the extension shows the CLI's error with the `kesha install …` command to run.

## Prerequisites

Install the Kesha Voice Kit CLI, then fetch the local engine + ASR models:

```bash
brew install drakulavich/tap/kesha-voice-kit
kesha install
```

Prefer bun? `bun add -g @drakulavich/kesha-voice-kit@latest` installs the same CLI.

The extension needs Apple Silicon: no engine is published for Intel Macs. `kesha install` downloads ~0.6 GB of engine and speech-to-text models on first
run, so give it a few minutes. Verify the result before using the extension:

```bash
kesha status
```

macOS asks for microphone permission the first time you dictate. Grant it to Raycast.

## Preferences

| Preference            |             Default | When to set                                            |
| --------------------- | ------------------: | ------------------------------------------------------ |
| `kesha` binary path   | empty (auto-detect) | If `kesha` is installed somewhere Raycast cannot find. |

## Source and contributions

The extension source lives alongside the main CLI at <https://github.com/drakulavich/kesha-voice-kit/tree/main/raycast>. Issues and feature requests go in the main repo's [issue tracker](https://github.com/drakulavich/kesha-voice-kit/issues).
