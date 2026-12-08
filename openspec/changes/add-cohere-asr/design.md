## Routing

```mermaid
flowchart TD
  A[transcribe file] --> B{darwin-arm64 and Cohere installed?}
  B -- no --> P[Parakeet]
  B -- yes --> C{--lang given?}
  C -- yes --> L[language = --lang primary subtag]
  C -- no --> D[Audio language detection, first 10 s]
  D --> E{confidence >= 0.8?}
  E -- no --> U[language unknown]
  E -- yes --> L
  L --> F{which set?}
  F -- ar ja ko vi zh --> K[Cohere]
  F -- de el en es fr it nl pl pt --> G{--asr cohere?}
  G -- yes --> K
  G -- no --> P
  F -- other --> P
  U --> H{--asr cohere?}
  H -- yes --> K2[Cohere, model detects]
  H -- no --> P
```

`--asr parakeet` always wins and skips the pre-detection. `--asr cohere` with a `--lang` Cohere does not support is a usage error (exit 2); with a detected language Cohere does not support it runs Parakeet and warns.

The detection result is reused for the output's `audioLanguage`, so a routed file runs lang-id once.

Routing lives in the CLI (`src/asr-routing.ts`), not the Engine: the CLI already owns `--lang`, lang-id and the install state, and the Engine only obeys `--asr`/`--lang`. The programmatic `transcribe()` and the MCP tool get it through `transcribeWithSegments`.

## Transcript mode

Cohere runs in `clean` mode (drops fillers and false starts), the closest to Parakeet's output style for voice notes. No flag exposes `verbatim` yet.

## Open Issues

- VAD-windowed Segments are joined with a space (`join_segment_texts`); Japanese and Chinese text gets spaces between windows that the language does not use.
- 0.8 is the threshold the mismatch warning already uses (`src/cli/main.ts`), not a measured one for routing.
