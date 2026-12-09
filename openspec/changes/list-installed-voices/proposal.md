## Why

On darwin-arm64, `kesha-engine say --list-voices` prints the whole FluidAudio Kokoro catalog, installed or not (`rust/src/cli/say.rs::list_kokoro_voices` returns `fluid_kokoro::available_voice_ids()`). After `kesha install --tts en`, `kesha status` and `kesha say --list-voices` list `es-em_alex`, `fr-ff_siwis`, `hi-hm_omega`, `it-im_nicola`, `ja-jm_kumo`, `pt-pm_alex` and `zh-zm_050`, and `kesha say --voice es-em_alex` fails with `E_MODEL_MISSING` (#1695). `kesha-engine models --json` already knows: `"aneVoices":{"en":true,"es":false,…}`. The diagnostics spec promises "the list of installed TTS Voice ids"; the tts-synthesis spec counts the whole catalog as installed. #1473 kept the catalog and changed only the help wording.

## What Changes

- On darwin-arm64 the Engine lists a FluidAudio Kokoro voice only when synthesis would find every file it needs: the files `missing_kokoro_assets` checks before synthesis refuses an uninstalled voice with `E_MODEL_MISSING`, read from directories resolved once; when a directory does not resolve (no `HOME`), none of its voices is listed. Vosk voices keep their own install gate; `macos-*` voices are unchanged.
- `kesha say --list-voices`, `kesha status`, `kesha status --json` and the MCP `list_voices` / `list_languages` tools read that list, so all of them follow with no CLI change.

## Non-goals

- Listing voices that can be installed. `kesha say --help` and docs/tts.md already name `kesha install --tts <lang>`.
- Changing the ONNX builds, which already list only cached `.bin` packs.

## Capabilities

### Modified Capabilities

- `tts-synthesis`: "List installed voices" lists only installed FluidAudio voices on darwin-arm64.

## Impact

- Engine: `rust/src/cli/say.rs` (`list_kokoro_voices`), `rust/src/models/staging.rs` (`missing_kokoro_assets`, reused).
- Docs: the `say --list-voices` help line and docs/tts.md, if they say the list includes voices that still need installing.
