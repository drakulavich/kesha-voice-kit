## One process, one source of the language lists

```mermaid
sequenceDiagram
  participant C as kesha --json note.ogg
  participant E as kesha-engine
  Note over C,E: before
  C->>E: transcribe --asr auto
  C->>E: detect-lang note.ogg
  Note over C: warning from ASR_LANGUAGES / COHERE_ONLY_LANGUAGES
  Note over C,E: after
  C->>E: transcribe --asr auto --lang-id
  E-->>C: stderr {"kind":"asr","model":"parakeet","language":{"code":"ru","confidence":0.97},"cohere":"missing"}
  Note over C: warning from describe asr.models
```

## `--lang-id`

`transcribe --lang-id` runs the same VoxLingua107 check `detect-lang` runs, after the Transcription, on a second decode that stops after the first ~11 s of the file, and puts the result in the `asr` event. When `--asr auto` routing has already run detection, the Engine reuses that result and does not detect twice. `--lang-id` without `--asr` makes the Engine write the `asr` event anyway, since the flag is the CLI's opt-in to that event. A plain `kesha note.ogg` passes no `--lang-id`, so `--lang-id` adds no detection there; a CoreML Engine with Cohere installed still runs the detection its `--asr auto` routing needs. The long-transcript skip (600 s) existed because `detect-lang` decoded the whole file a second time. The truncated decode costs the same for any duration, so the skip applies only when the CLI falls back to `detect-lang`. When the detection `--lang-id` asked for fails, the Engine writes a `W_GENERIC` warning with the remedy `detect-lang` gave, and still returns the transcript.

## The warning

`unsupportedAudioLanguageWarning` keeps its gates as they are: no warning below 0.95 audio confidence, and none when text detection finds a supported language at 0.5 or more. Only the sets change: they come from `describe`, as Parakeet's list plus Cohere's when the `asr` event says Cohere ran. The `kesha install --cohere` hint fires when the audio language is in Cohere's list, the event says `cohere: "missing"`, and Parakeet's list lacks the language. These are the same conditions as today, written against data the Engine owns.

## Open Issues

- The cost of `--lang-id` inside `transcribe` has not been measured. The VoxLingua model loads once per process either way. A reviewer may ask for timings of `kesha --json` on a 30 s note before and after.
