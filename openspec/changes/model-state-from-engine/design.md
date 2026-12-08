## One check, owned by the code that loads the model

```mermaid
flowchart LR
  S[kesha status / doctor / install --plan] --> Q{Engine answers describe<br/>with the models feature?}
  Q -- yes --> M[kesha-engine models --json<br/>is_cached_in per kind]
  Q -- no --> F[directory exists and is non-empty]
```

`models --json` calls the same `is_cached_in` the Engine calls before it loads a model, so the answer cannot disagree with what `transcribe` or `say` will do. For the FluidAudio Kokoro chain it also lists the languages whose voice pack is missing, which `doctor` needs for "Languages missing a voice pack".

The command is not cached: it stats a few dozen files and returns in milliseconds (estimate, to be measured in the implementation PR), and it runs only for `status`, `doctor` and `install --plan`.

## Fallback without an Engine

With no Engine there is nothing to transcribe with, so `status` already reports the Engine as missing. For the model rows it says whether each model's directory holds anything, so the user still sees where the state lives, and it makes no claim that the model is ready.

## Open Issues

- `install --plan` uses `filesCached` to tell `cached` from `refresh` per component. With an Engine, that answer comes from `models --json`. With no Engine, every model component counts as to be downloaded, since the plan installs an Engine first anyway.
