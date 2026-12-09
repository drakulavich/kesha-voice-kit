## Routing

```mermaid
flowchart TD
  A[kesha-engine transcribe] --> S{--asr}
  S -- parakeet --> P[Parakeet]
  S -- cohere --> K2[Cohere, told --lang if given, else it detects]
  S -- auto, the default --> B{Cohere installed?}
  B -- no --> P
  B -- yes --> C{--lang given?}
  C -- yes --> L[language = --lang primary subtag]
  C -- no --> D[Audio language detection, first 10 s]
  D --> E{confidence >= 0.8?}
  E -- no --> P
  E -- yes --> L
  L --> F{which set?}
  F -- ar ja ko vi zh --> K[Cohere]
  F -- other --> P
```

The Engine picks the model. It already holds the lang-id model, knows whether Cohere's files are in place (`has_manifest_layout`) and loads the model, so the choice sits next to what it depends on, in one pure function (`route` in `rust/src/cli/transcribe.rs`) with table tests. The Engine holds the only list of Cohere's languages and refuses `--asr cohere --lang <code>` outside it with `E_INVALID_ARG`.

When the CLI passed `--asr` (an older CLI never does, and rejects event kinds it does not know), the Engine writes one `asr` event to stderr after a successful transcription, so a failed run's stderr stays one error event: `{"kind":"asr","model":"cohere","language":{"code":"ja","confidence":0.93},"cohere":"installed"}`. `language` is there only when the Engine's own detection found one; `cohere` is `installed`, `missing` or `unsupported`.

To an Engine that advertises `transcribe.cohere`, the CLI passes `--asr` (the user’s choice, else `auto`) and `--lang` when given; an older Engine gets the argv it knows. From the `asr` event it takes the model for the unsupported-language warning and the language for `audioLanguage`, so a routed file runs lang-id once; without a `language` in the event the CLI runs its own lang-id as before. The CLI keeps two checks of its own: `--asr` names `parakeet` or `cohere`, and `--asr cohere` on an Engine without `transcribe.cohere` is `E_UNSUPPORTED_PLATFORM` before that Engine refuses the flag. The Engine exits 2 when `route` refuses a request, and the CLI keeps exit 2 for that exit only. The `kesha install --cohere` hint in the warning needs Cohere's five extra languages on the CLI side too.

## Long audio

Cohere never takes the fixed-window chunked path: `CoherePipeline.transcribeLong` windows long audio itself, and the chunked path's overlap trim needs whitespace-separated words that Japanese and Chinese lack. Without VAD, long audio goes to Cohere whole, with the `kesha install --vad` hint.

## Transcript mode

Cohere runs in `clean` mode (drops fillers and false starts), the closest to Parakeet's output style for voice notes. No flag exposes `verbatim` yet.

## Open Issues

- VAD-windowed Segments are joined with a space (`join_segment_texts`); Japanese and Chinese text gets spaces between windows that the language does not use.
- 0.8 is the threshold the mismatch warning already uses (`src/cli/main.ts`), not a measured one for routing.
