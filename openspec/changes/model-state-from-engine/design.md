## One check, owned by the code that loads the model

```mermaid
flowchart LR
  S[kesha status / doctor / install --plan] --> Q{Engine answers describe<br/>with the models feature?}
  Q -- yes --> M[kesha-engine models --json<br/>is_cached_in per kind]
  Q -- no --> F[today's file lists and sizes]
```

`models --json` calls the same `is_cached_in` the Engine calls before it loads a model, so the answer cannot disagree with what `transcribe` or `say` will do. For the FluidAudio Kokoro chain it also lists the languages whose voice pack is missing, which `doctor` needs for "Languages missing a voice pack".

The command is not cached: it stats a few dozen files and returns in milliseconds (estimate, to be measured in the implementation PR), and it runs only for `status`, `doctor` and `install --plan`.

## Fallback without an Engine

With no Engine, `status`, `doctor` and `install --plan` keep today's checks unchanged: the TS file lists and `filesCached`. The lists can still drift, but only on a machine that has no Engine to run a model with, and there `status` already reports the Engine as missing. `install --plan` keeps marking a staged component `cached` (the `installation` spec's plan requirement holds). With an Engine it takes `cached` versus to-download for each model component from `models --json`.
