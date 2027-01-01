## 1. Helper

- [ ] 1.1 Swift package in `raycast/swift/`: capsule, keys, pid file and lock, taken from the prototype
- [ ] 1.2 Record the default input device to the WAV and draw the waveform from its levels
- [ ] 1.3 Report levels and the end of the recording; obey `warn`, the signal and the end of input
- [ ] 1.4 Check whether a missing microphone permission can be told from silence
- [ ] 1.5 Build it in a macOS CI job when `raycast/swift/` or the manifest changes

## 2. Session

- [ ] 2.1 Tests first: second launch, Esc, silence, limit, lost device, lost helper
- [ ] 2.2 The command without a window: probe, helper, Transcription, copy, paste
- [ ] 2.3 Measure the time from stop to text, against the live path
- [ ] 2.4 Move the level parsing and its tests, then delete what the proposal's Impact lists

## 3. History and errors

- [ ] 3.1 The view command shows the error it is given
- [ ] 3.2 Save each transcript before the delivery, and list, paste, copy and delete them in the view command

## 4. Documents

- [ ] 4.1 Spec: fold the delta, rewrite Purpose, Non-Goals and Open Issues and the setup scenario's "recording toast" by hand
- [ ] 4.2 Glossary, product positioning, READMEs, `raycast/CHANGELOG.md`, Store screenshot

## 5. Checks

- [ ] 5.1 Run the Examples by hand on a Mac with Raycast
- [ ] 5.2 #2041 is fixed and released
- [ ] 5.3 Mirror the extension to `raycast/extensions` once the owner says so
