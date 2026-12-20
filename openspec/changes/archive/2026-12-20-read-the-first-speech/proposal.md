Tracking issue: #1774
Consult: c-98d3f8fc7ac3

## Why

Detection hears the first 10 seconds of a file, and so does the second look, where Parakeet's text decides. When speech starts later, both judge silence or music, and Russian goes to Parakeet. A podcast with its first word at 17.3 s was called Icelandic at 0.07; Parakeet made 16.12% word errors on it, GigaAM makes 12.36%. With 12 s of silence, noise or tones in front, ten Russian FLEURS clips all went to Parakeet, 30 of 30; without it all ten go to GigaAM.

## What Changes

- The second look reads the 10 seconds from the first speech, when the VAD model finds it between 5 and 60 seconds. Otherwise it reads the first 10 seconds, as today.

## Non-goals

- Languages other than Russian: the text decides for Russian alone, so Kazakh, Georgian or, with Cohere, Japanese after a long opening stay as they are. A second language detection from the first speech would cover them; it gave the same 26 of 30 on Russian, and nobody has reported the others.
- What detection hears, `audioLanguage` and `kesha-engine detect-lang`.

## Capabilities

### Modified Capabilities

- `transcription`: which 10 seconds the second look reads.

## Impact

- Engine: `opening_text` in `rust/src/transcribe/mod.rs`. `route` and the CLI do not change.
