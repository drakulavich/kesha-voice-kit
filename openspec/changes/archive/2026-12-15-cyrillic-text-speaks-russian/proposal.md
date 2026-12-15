## Why

With no `--voice` or `--lang`, the Engine asks macOS text-language detection first and falls back to Russian for mostly Cyrillic text only when detection is below 0.5. Detection is unreliable on short text: `kesha say "Привет"` and `kesha say "Да"` are detected as Bulgarian (0.53 and 0.91), Bulgarian has no voice, the English default voice gets Cyrillic text and the run fails with `E_SCRIPT_UNSUPPORTED` (exit 4). `kesha say "Спасибо"` works because detection happens to say `ru`. Found in the 2.8.0-beta.1 exploratory run; 2.7.0 behaves the same. Whether a Cyrillic word speaks depends on what the detector guesses about it, and the maintainer wants it to be predictable.

## What Changes

- With no `--voice` and no `--lang`, text whose words are mostly Cyrillic (`mostly_cyrillic_words`, the rule #1387 already uses) routes to the `ru` voice before any detection runs: Milena on macOS, `ru-vosk-m02` on Linux and Windows.
- Ukrainian, Bulgarian, Serbian and other Cyrillic text is read by the Russian voice. This reverses the case `route_voice_keeps_the_default_voice_unless_most_words_are_cyrillic` pins today (Ukrainian at 0.9 gets no voice); the maintainer accepted that trade-off on 2026-12-09.
- `--voice` and `--lang` keep their precedence: `--lang uk` still means "Ukrainian", which has no voice, so the Engine default applies.

## Non-goals

- Voices for other Cyrillic languages.
- Changing detection for non-Cyrillic text, the native-script `ja`/`hi` override, or the routing table.

## Capabilities

### Modified Capabilities

- `tts-synthesis`: voice routing checks the script before detection.

## Impact

- Engine: `rust/src/cli/say.rs::route_auto_voice`, `rust/src/tts/voices.rs` (`mostly_cyrillic_words` made public, routing tests).
- Docs: the precedence line in docs/tts.md, docs/languages.md, README.md and `.claude/skills/tts-internals/SKILL.md`.
