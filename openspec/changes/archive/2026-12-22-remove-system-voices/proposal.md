Tracking issue: #1863
Consult: none: the user decided to remove the feature

## Examples

"Today" is 2.12.0 on an Apple Silicon Mac, run on 2026-12-22, unless the row names Linux, which is read from the code. The Kokoro voices for Hindi and Japanese were not installed on it.

| # | Command | Today | After |
|---|---|---|---|
| 1 | `kesha say --voice macos-ru-RU "Привет"` | speaks, exit 0 | `error [E_VOICE_UNKNOWN]: macOS system voices were removed in 2.13.0 (got 'macos-ru-RU'). run: kesha say --list-voices`, exit 1 |
| 2 | `kesha say --voice macos- "Hi"` | `E_VOICE_UNKNOWN`, a suffix is required, exit 1 | as row 1, `got 'macos-'` |
| 3 | row 1 on Linux | `E_UNSUPPORTED_PLATFORM`, exit 1 | as row 1 |
| 4 | `kesha say --list-voices` | 181 `macos-*` ids among the rest | Kokoro and GigaEdge voices only |
| 5 | `kesha say "नमस्ते दुनिया"` | the system voice Lekha speaks | `E_SCRIPT_UNSUPPORTED`, exit 4: `fluid-kokoro: the text is mostly Devanagari script, which voice 'hi-hm_omega' cannot phonemize (it handles Latin). Transliterate the text into Latin script; no Kesha voice speaks it as written. See …/issues/492` |
| 6 | `kesha say "こんにちは世界"` | the system voice Kyoko speaks | as row 5, with `Japanese kana` and `ja-jm_kumo` |
| 7 | `kesha say "水を飲む"`, two kanji and two kana | Kyoko speaks | as row 5, with `Han (Chinese characters)` and `ja-jm_kumo` |
| 8 | `kesha say --voice ja-jm_kumo "水を飲む"` | warns that both words cannot be pronounced, then goes on to synthesis | as row 7 |
| 9 | `kesha say --voice ja-jm_kumo "東京都庁"` | `E_SCRIPT_UNSUPPORTED`; the hint names `zh-zm_050` and five system voices | the same code; the hint names `zh-zm_050` |
| 10 | `kesha say --lang ja "こんにちは"` on Linux after `kesha install --tts en` | `E_SCRIPT_UNSUPPORTED` about `en-am_michael`, exit 4 | the same, with the hint of row 5; without the English model `E_MODEL_MISSING`, exit 1, as today |
| 11 | `kesha say --lang hi "Namaste dost"` | `hi-hm_omega`, or `E_MODEL_MISSING` without its model | the same |
| 12 | `kesha install` over 2.12.0 | keeps `say-avspeech` beside the Engine | deletes it: `Removed retired sidecars: say-avspeech, say-avspeech.signed-sha256.` |
| 13 | `kesha say "Привет"` without the Russian model | `E_MODEL_MISSING` in main (#1852) | the same |

## Why

Kesha is the ears and the voice of an agent, and that voice is one of Kesha's own (the maintainer's decision, 2026-12-22). The macOS system voices are notification quality, and since #1852 Kesha no longer picks one for Russian. They still cost a Swift Sidecar with its own release asset, 303 lines of Rust and 189 of Swift, a `doctor` line, a fourth engine in the routing, and a rule that sends Hindi and Japanese to a different engine by their script.

## What Changes

- **BREAKING**: `--voice macos-*` is an error on every platform, and no voice list has a system voice.
- **BREAKING**: text that is mostly in Devanagari, kana or kanji and routes as Hindi or Japanese is refused with `E_SCRIPT_UNSUPPORTED`. In Latin letters it speaks as before.
- **BREAKING**: the Error codes `E_SIDECAR_MISSING` and `E_SSML_UNSUPPORTED`, which only system voices raised, leave the describe document. The MCP `list_voices` tool loses the `avspeech` model id.
- The script gate counts every letter the voice cannot pronounce together, so text half in kanji and half in kana is refused (rows 7 and 8).
- The release has no `say-avspeech-darwin-arm64`, and the next `kesha install` deletes the installed copy.

## Non-goals

- A deprecation period, a hidden flag or another voice for Hindi and Japanese in native script.
- The `kesha-textlang` Sidecar and Language detection (text) on macOS.
- The Kokoro and GigaEdge voices, their routing by language, and speech to text.
- The published Engines' recorded capabilities in `tests/fixtures/capabilities/`: the nightly job records them after the release.

## Capabilities

### Modified Capabilities

- `tts-synthesis`: the removed voices, the native-script error, the script gate, the routing.
- `installation`: the old Sidecar is deleted; Windows no longer lists `macos-*` among what it lacks.
- `diagnostics`, `mcp-server`, `process-lifecycle`, `cli-distribution`: the Sidecar, the model id and the Nix build feature go.

Four requirements only lose scenarios, which OpenSpec does not allow in a MODIFIED block, so each is replaced by one with a new name and is otherwise unchanged. Technical Notes that name AVSpeech in requirements this change does not touch, the Purpose of `tts-synthesis` and the glossary are edited in the main specs when the delta is synced.

## Impact

- Engine: `rust/src/tts/avspeech.rs`, `rust/swift/say-avspeech.swift`, the Cargo feature and cfg `system_tts`, and their arms in `tts/`, `cli/say.rs`, `say_loop.rs`, `errors.rs`, `build.rs`.
- CLI: `src/engine-targets.ts`, `src/engine-install.ts`, `src/cache-layout.ts`, `src/doctor.ts`, `src/mcp/`, `src/synth.ts`, `src/cli/say.ts`, completions, the man page.
- CI: the Sidecar's build, upload and smoke steps in `release.yml`, `check-workflows.ts`, `release-manifest.mjs`, `flake.nix`.
- Docs: README, `SKILL.md`, `CONTRIBUTING.md`, `docs/`, `.claude/skills/tts-internals`, CHANGELOG.
