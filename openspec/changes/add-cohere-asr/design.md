## Routing

```mermaid
flowchart TD
  A[transcribe file] --> S{--asr?}
  S -- parakeet --> P[Parakeet]
  S -- cohere --> K2[Cohere, told --lang if given, else it detects]
  S -- absent --> B{darwin-arm64 and Cohere installed?}
  B -- no --> P
  B -- yes --> C{--lang given?}
  C -- yes --> L[language = --lang primary subtag]
  C -- no --> D[Audio language detection, first 10 s]
  D --> E{confidence >= 0.8?}
  E -- no --> U[language unknown]
  E -- yes --> L
  L --> F{which set?}
  F -- ar ja ko vi zh --> K[Cohere]
  F -- other --> P
  U --> P
```

`--asr` skips the pre-detection: `parakeet` runs Parakeet, `cohere` runs Cohere and lets it detect the language unless `--lang` names one. `--asr cohere` with a `--lang` Cohere does not support is a usage error (exit 2). The CLI holds the only list of Cohere's languages; the Engine passes `--lang` to the model as given.

The detection result is reused for the output's `audioLanguage`, so a routed file runs lang-id once.

Routing lives in the CLI (`src/asr-routing.ts`), not the Engine: the CLI already owns `--lang`, lang-id and the install state, and the Engine only obeys `--asr`/`--lang`. The programmatic `transcribe()` and the MCP tool get it through `transcribeWithSegments`.

## Long audio

Cohere never takes the fixed-window chunked path: `CoherePipeline.transcribeLong` windows long audio itself, and the chunked path's overlap trim needs whitespace-separated words that Japanese and Chinese lack. Without VAD, long audio goes to Cohere whole, with the `kesha install --vad` hint.

## Transcript mode

Cohere runs in `clean` mode (drops fillers and false starts), the closest to Parakeet's output style for voice notes. No flag exposes `verbatim` yet.

## Open Issues

- VAD-windowed Segments are joined with a space (`join_segment_texts`); Japanese and Chinese text gets spaces between windows that the language does not use.
- 0.8 is the threshold the mismatch warning already uses (`src/cli/main.ts`), not a measured one for routing.
