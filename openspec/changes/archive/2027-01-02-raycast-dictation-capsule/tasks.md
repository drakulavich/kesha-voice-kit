## 1. Helper

- [x] 1.1 Swift package in `raycast/swift/`: capsule, keys, pid file and lock, taken from the prototype
- [x] 1.2 Record the default input device to the WAV and draw the waveform from its levels
- [x] 1.3 Report levels and the end of the recording; obey `warn`, the signal and the end of input
- [x] 1.4 Check whether a missing microphone permission can be told from silence
- [x] 1.5 Build it in a macOS CI job when `raycast/swift/` or the manifest changes

## 2. Session

- [x] 2.1 Tests first: second launch, Esc, silence, limit, lost device, lost helper
- [x] 2.2 The command without a window: probe, helper, Transcription, copy, paste
- [x] 2.3 Move the level parsing and its tests, then delete what the proposal's Impact lists

## 3. History and errors

- [x] 3.1 The view command shows the error it is given, with the actions to copy it, open the preferences and open the setup guide
- [x] 3.2 Save each transcript before the delivery, and list, paste, copy and delete them in the view command

## 4. Documents

- [x] 4.1 Spec: fold the delta, rewrite Purpose, Non-Goals and Open Issues by hand
- [ ] 4.2 Glossary, product positioning, READMEs, `raycast/CHANGELOG.md`, Store screenshot

## 5. Checks

- [ ] 5.1 Run the Examples by hand on a Mac with Raycast, and time a phrase of about 8 s
- [ ] 5.2 #2041 is fixed and released
- [ ] 5.3 Mirror the extension to `raycast/extensions` once the owner says so
