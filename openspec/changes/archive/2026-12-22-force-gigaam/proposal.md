Tracking issue: #1846
Consult: c-b501d99a9b5c

## Why

Every Transcription first detects the audio language to choose a model. For a user who only speaks GigaAM's twelve languages the answer is always GigaAM, and the detection costs 225 ms of 569 ms on a warm `kesha serve` on Linux CI (10 s of Russian, p50) and about 100 ms of a cold Engine run on Apple M5 Max (454 ms against 349 ms, 7.5 s, medians of five). Nothing turns it off everywhere: `--asr` does not take `gigaam`, and `kesha serve` always detects.

## What Changes

- `--asr gigaam` runs GigaAM without Language detection (audio), so `--json` has no `audioLanguage`.
- `KESHA_ASR` is the default of `--asr` for `kesha <file>` and `kesha serve`, with the same values.
- Without either, nothing changes.

## Non-goals

- `KESHA_ASR` in MCP and the Core API; the Core API's `asr` option takes `gigaam`.
- An `--asr` flag for `kesha serve`.
- Skipping the detection when Parakeet or Cohere is named: `--json` keeps its `audioLanguage`.
- `--asr auto`; `KESHA_ASR= kesha note.ogg` routes one run by language.

## Capabilities

### Modified Capabilities

- `transcription`: `--asr gigaam`, and `KESHA_ASR` as its default.
- `language-detection`: no detection from audio when GigaAM is named.
- `local-server`: the endpoint runs the model `KESHA_ASR` names.
- `engine-contract`: `KESHA_ASR` in the table of variables.

## Impact

- Engine: one value of `--asr` and its branch in `route`. No new Error code, event or feature.
- CLI: `src/asr-routing.ts`, `src/cli/main.ts`, `src/cli/serve.ts`, `src/serve/`, completions and the man page.
- Docs: `docs/languages.md`, `docs/stt.md`, `docs/serve.md`, `docs/errors.md`, README, CHANGELOG.
