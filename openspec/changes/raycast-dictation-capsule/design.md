## Context

A prototype without sound answered what the Raycast documentation leaves open
(Raycast 2.18.1, macOS 27.3, five sessions started by hand):

| Question | Result |
|---|---|
| Does a second launch reach the first? | Yes: it found the running helper and ended the session. |
| Is a long `no-view` command cut off? | Not in 200 s. |
| Do Enter and Esc work? | Yes, as Carbon hotkeys. The helper needed no permission of its own; started by Raycast, it has Raycast's. |
| Does `Clipboard.paste` keep the clipboard? | It restores what was there before. |
| Does the field keep the focus? | Yes, the text landed in it. |

Transcribing after the recording is fast enough to drop the live path. `kesha <file>`
on an M6, 2.15.0, read Russian speech, the whole process included, seconds:

| Recording | Model picked by default (GigaAM) | Parakeet |
|---|---|---|
| 8.7 s | 0.34 to 0.35, first run 4.7 | 0.15 to 0.17 |
| 300 s | 3.3, first run 7.8 | 1.6 |

The first run reads the model from disk. Not measured, by the owner's choice: an M2, and
the live path's own time from stop to text.

## One session

```mermaid
sequenceDiagram
    participant M as Maks
    participant C as Command (no window)
    participant H as Helper (capsule, microphone)
    participant K as kesha CLI
    M->>C: hotkey
    C->>K: status --json
    C->>H: start
    H-->>C: levels
    M->>C: hotkey again (or Enter in H)
    C->>H: signal
    H-->>C: recorded
    C->>K: kesha dictation.wav
    K-->>C: text
    C->>H: end of input
    C->>M: copy, then paste into the field
```

## Decisions

**1. The helper records and draws, TypeScript decides.** The helper writes the WAV,
draws the capsule from the levels it measures, and owns the keys. It reports levels
to the command, which keeps the silence rules, the timeouts and the delivery, where
vitest reaches them. Alternative: `kesha record` reports levels and the helper only
draws. Rejected by the owner: it needs an Engine and CLI release, and an older CLI
would have no waveform.

**2. Copy first, then paste.** `Clipboard.paste` restores the previous clipboard, so
copying first leaves the transcript there, and a paste that fails has lost nothing.
Pasting needs Raycast's Accessibility permission. The helper inherits it, so it can tell
before the paste whether there is one, as the prototype did.

**3. A recording that ends by itself is only copied.** Chosen by the owner: a forgotten session must
not type a conversation in the room into whatever window is in front. The same goes for
the limit of 30 minutes, which a television reaches sooner than a dictation.

**4. Errors open a second command with a window** (`launchCommand` with the error in
its context). A toast has no room for the CLI's multi-line text or for the setup
steps. Opened by hand, the same command shows the history of transcripts.

**5. One microphone for a whole recording.** The helper opens one device and keeps it,
also when the macOS default changes meanwhile. If the device goes away, the recording
ends and what was captured is transcribed, so the name in the capsule is always the
device that recorded.

**6. Esc discards, at every stage.** Today a cancelled Transcription keeps its
recording and shows the path. Without a window, Maks would not see it. A recording
is still kept when a Transcription fails.

**7. The Swift package goes in `raycast/swift/` and `ray build` compiles it** through
`raycast/extensions-swift-tools`. The store forbids committed binaries, and its own
CI builds on macOS with Xcode. The generated wrapper returns one value when the
function ends, and a session needs messages both ways, so the command starts the
compiled program itself, by its path in the assets folder and with the function's name
as the first argument. XDR Boost in the Store does the same. An import from
`swift:../swift` stays, because without one `ray build` compiles no Swift and still
succeeds. The helper outlives no session, so it stays a child of the command and needs
no detached process.

**8. The command keeps its name `dictate-to-clipboard`** and only its title changes,
so that hotkeys and aliases already set have a chance to survive the update.

**9. The history lives in Raycast's `LocalStorage`,** asked for by the owner, as were a
list over the full width and Enter to open a text in full. Raycast can show a text only
beside the list, not below it, so the full text takes the whole window. Raycast
keeps it in its encrypted database on the Mac and shares it between the commands of one
extension. A plain file in the support folder would leave everything Maks ever dictated
readable on disk. The text is saved before it is pasted, so a paste into the wrong
window loses nothing.

## Data

- One WAV per session in the private temp directory: 16-bit PCM at the device's rate
  and channels. One channel at 48 kHz is 5.8 MB a minute, 173 MB at the limit
  of 30 minutes. `kesha record` writes 32-bit float today, twice that.
- Helper to command, one JSON line each on stdout: `opening` once macOS has granted the
  microphone, from which silence and the limit are counted, `level` (`channelRms`, as the meter
  reports today) ten times a second, `recorded` with the peak of the whole recording,
  the microphone's name and whether Raycast has the Accessibility permission,
  `cancelled`. A failure is a message on stderr and a non-zero exit code.
- Command to helper: `warn`, on or off, on stdin; speech after the warning turns it off.
  End of file means that the session is over or the
  command is gone, and the helper exits. One signal stops the recording, whoever sends
  it: a second launch, the silence rule or the time limit. After `recorded` the helper
  ignores it.
- The peak in `recorded` replaces reading the WAV back: the command compares it with the
  silence threshold it has today.
- A file with the helper's pid, locked by the helper, tells a second launch which
  process to signal. When two launches start a helper at once, the one that does not get
  the lock exits with a code of its own, and its command ends without an error.
  Nothing else is stored in files.
- One `LocalStorage` item per transcript: the key is `transcript:` and the time, the value
  is the text. With an item each, a delete in the window and a new dictation cannot
  overwrite one another. Russian speech measured above gives about 0.2 KB for 9 s and
  6 KB for 300 s, so 200 items take 40 KB of short phrases and about 7 MB if each is
  30 minutes long. Raycast advises files for large data; 200 is the limit for that reason.

## Examples

| Situation | Result |
|---|---|
| Speak, hotkey | Text in the field and on the clipboard |
| Speak, Enter | The same; Enter does not reach the app |
| Esc while recording or transcribing | Nothing pasted, clipboard untouched, WAV deleted |
| Hotkey or Enter while transcribing | Ignored, the session goes on; Enter does not reach the app |
| Hotkey twice within the start | One session |
| Stopped before the microphone gave any sound | The session ends without an error |
| 29 s of silence, then speech | No warning, recording goes on |
| 30 s of silence | The capsule warns |
| 35 s of silence, then speech | The warning goes away, recording goes on |
| 45 s of silence after speech | Stops, text copied, not pasted |
| 45 s with a muted microphone from the start | Stops, the silent-recording error, WAV deleted, clipboard untouched |
| 45 s of room noise from the start, no speech | Stops, `No speech was detected`, with the path of the kept WAV, clipboard untouched |
| 30 minutes of speech | Stops at the limit, text copied, not pasted |
| Raycast has no Accessibility permission | Text copied, and a message names the permission |
| No text field is active | Nothing visible is pasted, the text is on the clipboard |
| Type a word in the history | Only transcripts that hold it, each row near the word, in 【】 |
| Enter on a found transcript | The full text over the window, its date and time above, the word marked |
| Esc in the full text | Back to the list, with the same query |
| Dictate, then open the history | The new text is first, `Just now`; Cmd+Enter pastes it |
| The 201st transcript | Saved, and the oldest one goes |
| Dictation ends without a text | No new item in the history |
| Microphone unplugged while speaking | Stops, what was captured is pasted |
| Microphone permission missing | The window names the permission at once, nothing is recorded |
| CLI or Engine missing | The setup steps in the window, no capsule |
| Transcription fails | The CLI's text in the window, with the path of the kept WAV |
| Transcription returns no text | `No speech was detected`, with the path of the kept WAV |
| Raycast quits while recording | The capsule closes, the microphone is released |
| Raycast quits while transcribing | The capsule closes, nothing is pasted, the CLI ends when it is done |

## Risks

- `Clipboard.paste` goes to the app in front at that moment. If Maks switches apps
  while the text is being transcribed, it lands there. Raycast's Dictation documents
  the same target, the active app.
- While the capsule is open, Enter and Esc are taken from every app.
- The model picked by default is GigaAM when it is installed, and it drops whole
  sentences of some longer recordings
  ([#2041](https://github.com/drakulavich/kesha-voice-kit/issues/2041)). Dictation uses
  Parakeet today, so this has to be fixed before the change ships.
- The first dictation after a pause can wait about 5 s for the model. The capsule says
  that it is transcribing.
- Raycast's handling of a second launch is its internal behaviour and is not
  documented. The manual check of a release covers it.
- The path of the compiled program and the form of its arguments are not documented
  either
  ([extensions-swift-tools#14](https://github.com/raycast/extensions-swift-tools/issues/14)).
  The build check in the Definition of Done notices a moved path.
- The prototype ran for 200 s. A 30-minute file, a 300 s recording repeated,
  took GigaAM 24 s on the workstation; recording that long is not checked.

## Open questions

- Does a hotkey set for the command survive its change from `view` to `no-view`?

## Definition of Done

1. `cd raycast && npm test` passes, with a test for each row of Examples that
   TypeScript decides.
2. `cd raycast && npm run build` compiles the Swift package in a macOS CI job,
   and the job fails when the compiled helper is missing from the build.
3. `jq -r '.commands[].mode' raycast/package.json` prints `no-view` and `view`.
4. `grep -rnE '"--live"|"record"|/usr/bin/swift' raycast/src` prints nothing.
5. `bun run check:specs` passes with the change folded into the spec, and the spec's
   Purpose and Non-Goals say who records and where the text goes.
6. On a Mac with Raycast, each row of Examples is run by hand, and the table with the
   results is in the PR.
7. The time from stop to text is in the PR for a live Russian phrase of about 8 s.
8. `grep -rn 'Parakeet' docs/product-positioning.md` no longer ties dictation to
   Parakeet, and `raycast/CHANGELOG.md` names what was removed.
