Tracking issues: #1868, #1870
Consult: none: both restore the rule of #1860 (no silent substitution) where it did not reach

## Examples

| # | Engine | Call | Today | After |
|---|---|---|---|---|
| 1 | any | `say({ text: "Bonjour", lang: "fr" })` | `en-am_michael` reads it, no sign | `fr-ff_siwis` reads it |
| 2 | any | `say({ text: "Привет" })` | `E_SCRIPT_UNSUPPORTED` from `en-am_michael` | `ru-giga-m01` reads it |
| 3 | any | `say({ text: "Guten Tag", lang: "de" })` | `en-am_michael` reads it | `E_VOICE_UNKNOWN` |
| 4 | any | `say({ text: "Hello", voice: "en-am_michael" })` | that voice | the same |
| 5 | without `tts.voice_routing` | `say({ text: "Hola" })` | the Engine's default voice | the same |
| 6 | portable, on an Apple Silicon Mac | `say --voice auto --lang hi "namaste"` | `language 'hi' not supported`, no hint | `E_VOICE_UNKNOWN` with the hint Linux gives |
| 7 | portable | `say --voice en-am_michael "東京都庁"` | the hint offers `zh-zm_050` | the hint offers no voice |
| 8 | darwin-arm64 | rows 6 and 7 | `hi-hm_omega` speaks; the hint offers `zh-zm_050` | the same |

## Why

#1860 made an explicit language that cannot be served an error. The Core API's `say` still drops `lang` and speaks English, and a portable Engine names voices it does not have, because it asks which machine it runs on instead of how it was built.

## What Changes

- **BREAKING (Core API):** `say` without `voice` picks the voice as `kesha say` does.
- Voice routing and the script hint name only voices this build has.

## Non-goals

- `hi`, `ja` and `zh` voices in a portable build.
- An older Engine without `tts.voice_routing`.

## Capabilities

### Modified Capabilities

- `programmatic-api`: the voice of `say` without `voice`.
- `tts-synthesis`: the routing table by build, and the hints.

## Impact

- `src/synth.ts`, `rust/src/tts/voices.rs`, `rust/src/tts/script.rs`, `rust/src/cli/say.rs`, `docs/api.md`, CHANGELOG.
