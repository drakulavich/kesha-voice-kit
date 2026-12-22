Tracking issue: #1848
Consult: c-b084361237f0

## Why

`KESHA_ASR=gigaam` (#1846) is described only in `docs/languages.md` and `docs/serve.md`. The person it is for, someone who only speaks GigaAM's languages and dictates through `kesha serve --install`, never opens those pages. They keep paying for language detection (225 ms of 569 ms on a warm server on Linux CI, 94 ms of 400 ms on an Apple M5 Max), and 1.8% of real Russian notes still go to Parakeet (#1784).

## What Changes

- `kesha install --gigaam` ends with one line about `KESHA_ASR=gigaam` and what it costs.
- `kesha init` offers GigaAM and prints the same line when it was chosen.
- `kesha serve --install` prints the speech model the service will use, when GigaAM is installed.

Kesha says it at the moment of the choice and never sets the variable: only the user knows which languages they speak.

## Non-goals

- A settings file instead of the variable.
- Skipping the detection on Kesha's own guess.
- Any change for a user without GigaAM (only Parakeet, or Parakeet with Cohere), other than the new question in `kesha init`: routing, detection and the output of `kesha install` and `kesha serve --install` stay as they are.
- A `--gigaam` flag for `kesha init`; `kesha install --gigaam` is the way without prompts.

## Capabilities

### Modified Capabilities

- `installation`: the line after a GigaAM install, and GigaAM in `kesha init`.
- `local-server`: the model line of `kesha serve --install`.

## Impact

- CLI only: `src/cli/install.ts`, `src/cli/init.ts`, `src/cli/serve.ts`. No Engine change, no new Error code, nothing stored.
- Docs: `docs/languages.md`, `docs/serve.md`, README, CHANGELOG.
