## One check, owned by the code that loads the model

```mermaid
flowchart LR
  S[kesha status --check / doctor / install --plan] --> Q{Engine answers describe<br/>with the models feature?}
  Q -- yes --> M[kesha-engine models --json<br/>is_cached_in per kind]
  Q -- no --> F[today's file lists and sizes]
```

`models --json` answers per `model-plan.json` key, because that is the unit `install --plan` marks `cached` and `doctor` lists. `ModelKind` alone does not cover the TTS parts. Each entry comes from the manifest the Engine loads that part from: `is_cached_in` for the `ModelKind` parts, and `has_manifest_layout` over `ANE_EN_FILES`, `KOKORO_G2P_FILES`, `ANE_ZH_FILES`, `G2P_CHARSIU_FILES` and the per-language voice files for the rest. Voice packs report per language, so the ANE chain can be installed while `es` is missing, which is how `doctor` fills "Languages missing a voice pack".

The command is not cached: it stats a few dozen files and returns in milliseconds (estimate, to be measured in the implementation PR), and it runs only for `status`, `doctor` and `install --plan`.

## Fallback without an Engine

With no Engine, or with an older Engine whose `describe` lacks `models`, `status`, `doctor` and `install --plan` keep today's checks unchanged: the TS file lists and `filesCached`. The lists can still drift, but only on a machine that has no Engine to run a model with, and there `status` already reports the Engine as missing. `install --plan` keeps marking a staged component `cached` (the `installation` spec's plan requirement holds). With an Engine it takes `cached` versus to-download for each model component from `models --json`.
