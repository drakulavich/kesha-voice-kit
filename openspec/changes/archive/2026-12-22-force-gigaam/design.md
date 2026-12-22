## Shape

```mermaid
flowchart LR
  A["--asr"] -- "not given" --> B["KESHA_ASR"]
  B -- "unset or empty" --> D["detect the language,<br/>pick the model (as today)"]
  A -- gigaam --> G["GigaAM, hint auto,<br/>no detection"]
  B -- gigaam --> G
```

`parakeet` and `cohere` in `KESHA_ASR` do what they do in `--asr` today.

## Data

Nothing is stored. The one new value travels in the argv the CLI already sends, `--asr gigaam` in place of `--asr auto --lang-id`, to a cold Engine, to the loop and to `POST /api/transcribe` alike.

## Decisions

**D1. `KESHA_ASR` is the default value of `--asr` (c-b501d99a9b5c, 1A).** One function in `src/asr-routing.ts` resolves the flag, then the variable, then nothing, and refuses an unknown value with `E_INVALID_ARG`, as `src/serve/keep-alive.ts::resolveKeepAlive` does. `kesha <file>` and `kesha serve` both call it. `kesha serve` calls it at the start, so a wrong value ends it there, `--install` included.

**D2. A named GigaAM keeps its own `auto` hint, whatever `--lang` says (2B).** `--asr parakeet` ignores `--lang` the same way, and no language needs a refusal. `--lang` still gives the mismatch warning, from the text. Who wants the hint of one language runs `KESHA_ASR= kesha --lang kk note.ogg`, which skips the detection for routing too.

**D3. One predicate says whether to ask for the audio language (3A):** the model named is not GigaAM. `kesha <file>` uses it for `--lang-id` and for the `detect-lang` fallback; `kesha serve` for `--lang-id`. The text detection does not depend on it.

**D4. The Engine makes every other refusal (4A).** `route` refuses `--asr gigaam` without GigaAM (`E_MODEL_MISSING`, as for Cohere) and with `--speakers` (`E_INVALID_ARG`). The CLI prints them as they come, and `kesha serve` starts and answers each request with them. An Engine from 2.11.0 on that is older than this change refuses the value itself; one before 2.11.0 cannot have GigaAM installed and runs Parakeet, as it does for every file, and the output names that model.

**D5. `AsrModel` and `RanAsrModel` in `src/asr-routing.ts` become one type,** since `--asr` now takes every model that can run. `TranscribeEngineOptions.asr` in `src/engine.ts` is that type or `auto`, and `src/cli/main.ts` passes the resolved model instead of naming the two.

## Examples

`ru` is `benchmark/01-poverkhnost-luny.ogg`; GigaAM is installed unless said otherwise.

| Input | Expected |
|---|---|
| `kesha --json --asr gigaam ru` | the text of `kesha ru`; `asr` is `gigaam`, `asked`; `lang` is `ru`; no `audioLanguage`; argv has `--asr gigaam` and no `--lang-id`; no `detect-lang` process |
| `KESHA_ASR=gigaam kesha --json ru` | the same |
| `KESHA_ASR=gigaam kesha --json --asr parakeet ru` | `asr` is `parakeet`, `asked`; `audioLanguage` as today |
| `KESHA_ASR= kesha --json ru` | as without the variable |
| `KESHA_ASR=whisper kesha ru`, and the same with `kesha serve` | `E_INVALID_ARG` naming `KESHA_ASR` and the three values, exit 2 |
| `kesha --asr gigaam --lang en ru` | the text; the mismatch warning from the text; exit 0 |
| `kesha --json --asr gigaam --speakers ru` on darwin-arm64 with diarization | `E_INVALID_ARG` naming `--speakers`, hint `--asr parakeet`, exit 2 |
| `kesha --asr gigaam ru`, GigaAM not installed | `E_MODEL_MISSING`, `kesha install --gigaam`, exit 1 |
| `KESHA_ASR=gigaam kesha serve`, an upload as the first request | 200 with the text; the log line has `model=gigaam reason=asked` and no `lang=`; `kesha ps` lists `gigaam` without `lang-id` |
| `KESHA_ASR=gigaam kesha serve`, then `kesha ru` without the variable | routed by language: the file brings its own flags |

## Open Issues

- Speech outside GigaAM's languages gets an unreliable text with a named GigaAM and no warning from the audio, since nothing listens for the language. `docs/languages.md` says so.
