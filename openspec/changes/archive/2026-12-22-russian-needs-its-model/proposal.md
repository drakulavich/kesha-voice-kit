Tracking issue: #1758 (it asked to keep Milena as the fallback; this change drops it)
Consult: none: the user chose the error over the fallback

## Examples

`kesha say` with no `--voice` unless the row names one. "Model" is the Russian GigaEdge model.

| # | Machine | Model | Command | Today | After |
|---|---|---|---|---|---|
| 1 | Mac | missing | `kesha say "Привет, это Кеша"` | Milena speaks, exit 0 | `E_MODEL_MISSING`, `voice 'ru-giga-m01' not installed. run: kesha install --tts ru`, exit 1 |
| 2 | Mac | missing | `kesha say "Да"` (detection calls it Bulgarian) | Milena speaks | as row 1 |
| 3 | Mac | missing | `kesha say --lang ru "Hello"` | Milena speaks | as row 1 |
| 4 | Mac | installed | `kesha say "Привет, это Кеша"` | `ru-giga-m01` speaks | the same |
| 5 | Mac | missing | `kesha say --voice macos-com.apple.voice.compact.ru-RU.Milena "Привет"` | Milena speaks | the same |
| 6 | Mac | missing | `kesha say --lang hi "नमस्ते दोस्त"` | Lekha speaks | the same |
| 7 | Mac | missing | `kesha say --lang uk "Привіт"` | `en-am_michael` | the same |
| 8 | Linux, Windows | missing | `kesha say "Привет, это Кеша"` | `E_MODEL_MISSING`, exit 1 | the same |

## Why

On a Mac without the Russian model, `kesha say` speaks Russian with Apple's Milena and says nothing about it. She is a female, notification-grade voice, so a person hears a bad voice and never learns that one command installs the good one. Linux and Windows already fail with that command.

## What Changes

- **BREAKING (Mac):** Russian routed without `--voice` always takes `ru-giga-m01`. Without its model the run fails with `E_MODEL_MISSING` and `kesha install --tts ru`, as on Linux and Windows.
- Voice routing no longer looks at whether the Russian model is installed.
- Milena leaves the list of female default voices.

## Non-goals

- `--voice macos-*`, Milena included: an explicit system voice works as before.
- The `hi`/`ja` routes to system voices.
- A new flag, an offer to install, or a warning before the error.

## Capabilities

### Modified Capabilities

- `tts-synthesis`: the `ru` route on macOS, the male-default exceptions, and the guillemets scenario, which now names its system voice.
- `installation`: what Russian does after a failed `--tts ru` download.
- `mcp-server`: the Technical Note on auto-routing.

## Impact

- Engine: `rust/src/tts/voices.rs`, `rust/src/cli/say.rs`, `rust/tests/tts_gigaedge.rs`.
- MCP: the `synthesize_speech` description in `src/mcp/tools.ts`.
- Docs: `docs/tts.md`, `docs/languages.md`, `docs/decision-log.md`, `SKILL.md`, `.claude/skills/tts-internals/SKILL.md`, CHANGELOG.
