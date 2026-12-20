Tracking issue: #1774
Consult: c-98d3f8fc7ac3

## Why

Audio language detection hears the first 10 seconds of a file. When speech starts later, it judges silence or music, and the file goes to Parakeet whatever its language. A podcast with its first word at 17.3 s was called Icelandic at 0.07; Parakeet made 16.12% word errors on it, GigaAM makes 12.36%. With 12 s of silence, noise or tones in front, ten Russian FLEURS clips all went to Parakeet, 30 of 30; without it all ten go to GigaAM.

## What Changes

- When the first 10 seconds leave detection unsure, the Engine looks for the first speech in the first 60 seconds. If it starts at 5 s or later, detection runs again on the 10 seconds from there, and that answer picks the model.
- The second look reads the same 10 seconds.
- `audioLanguage` gives the answer that picked the model.

## Non-goals

- A file whose first 10 seconds already decide: it is not searched, and nothing about it changes.
- Cohere installed without the VAD model: such a file stays as it is today. `kesha install --vad` turns the search on.
- `kesha-engine detect-lang`, and detection that picks no model because neither GigaAM nor Cohere is installed.
- Languages that change later in a recording.

## Capabilities

### Modified Capabilities

- `transcription`: which 10 seconds pick the model when a file opens without speech.

## Impact

- Engine: `rust/src/lang_id.rs`, `rust/src/main.rs`, `rust/src/cli/transcribe.rs`, `rust/src/transcribe/mod.rs`. The CLI does not change.
