Tracking issues: #1854, #1855, #1856 (which covers #1851)
Consult: c-bd83d3a5dfeb

## Why

Kesha replaces what it was asked for and does not say so. `--lang kk` without GigaAM gives Parakeet's text, which is unreliable in Kazakh. `kesha say --lang de` reads German with the English voice. `--speakers` moves a Russian file from GigaAM to Parakeet. And whether Kesha listens for the language depends on the output format, not on whether anything needs the answer.

## The rule

Kesha makes no silent substitution. Automation stays where it improves the result, and it says what it chose and why.

1. Something named explicitly that Kesha cannot do is an error with a hint.
2. Kesha's own choice with a usable result is a warning, and the run goes on.
3. A substitution with something known to be bad is an error.

It serves the maintainer and his agents first (dictation through `kesha serve`, Hermes). It holds when, for any run, one can say beforehand which model or voice will work.

## What Changes

- **BREAKING** `--lang` is final (#1854). `kesha <file>` runs no Language detection (audio) to check it and prints no mismatch warning. A language that no model of the run transcribes is an error, and so is a `--lang` that the model named by `--asr` or `KESHA_ASR` lacks.
- **BREAKING** `kesha say --lang <code>` with no voice for the language on the platform fails with `E_VOICE_UNKNOWN` (#1854).
- `--speakers` warns when it takes a file away from GigaAM, and refuses a `--lang` that only GigaAM transcribes (#1855).
- **BREAKING** Language detection (audio) runs when picking the model needs it or when `--verbose` asks, the same in `kesha <file>` and `kesha serve`, and never because of the output format (#1856, #1851).
- A detection that the routing needed and that failed is a warning in every run. Today only a run with `--lang-id` says it.

## Non-goals

- The three routing steps: the 0.6 sum, Cohere at 0.8, the Parakeet draft with Russian letters. They stay as they are.
- Another way to pick the model, one threshold instead of five, a settings file, speaker labels on GigaAM.
- The Language detection (text) after a Transcription, so plain text output still judges the unsupported-language warning by the audio alone.
- The voice for text without `--lang`: #1857 follows the same rule as its own change.
- `kesha say --voice X --lang Y`, where `--lang` is the G2P override.

## Capabilities

### Modified Capabilities

- `transcription`: the rule, `--lang`, `--asr` with `--lang`, `--speakers`, the unsupported-language warning.
- `language-detection`: when the audio is listened to; the mismatch comparison goes.
- `local-server`: an upload asks for no detection of its own.
- `tts-synthesis`: `--lang` without a voice.
- `cli-shell-integration`: the warning `--quiet` keeps is another one, since the mismatch warning goes.

## Impact

- Engine: `route` and `execute` in `rust/src/cli/transcribe.rs`, `route_auto_voice` in `rust/src/cli/say.rs`. No new Error code, event kind, flag or feature.
- CLI: `src/cli/main.ts`, `src/asr-routing.ts`, `src/language-routing.ts`, `src/serve/resident.ts`, `src/serve/server.ts`. `checkLanguageMismatch` and `wantsAudioLanguage` go.
- The Core API gets the refusals through the Engine: `transcribe({ expectedLang })` and `say({ lang })` reject.
- Docs: `docs/languages.md`, `docs/stt.md`, `docs/tts.md`, `docs/serve.md`, `docs/api.md`, `docs/errors.md`, `docs/use-cases.md`, `docs/product-positioning.md`, `SKILL.md`, README, CHANGELOG.
