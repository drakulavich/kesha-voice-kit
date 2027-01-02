Tracking issue: #2048
Consult: c-a1060981ab4f

## Why

`kesha <file>` sends a file to a running `kesha serve` only up to 2 MB. The limit keeps a dictation from Orca from waiting behind a long file, but it counts bytes, not time: a Raycast dictation (48 kHz WAV) passes it after about 22 s, while 11 minutes of Opus fit. A user cannot tell which files use the loaded models.

## What Changes

- A free `kesha serve` takes a file of any length up to 128 MB. A busy one refuses it at once, as today, and `kesha` runs an Engine of its own.
- An upload that arrives while a file from `kesha <file>` runs gets its text from a second Engine instead of waiting for the file.
- `kesha <file>` waits for the server's answer as long as it takes.

## Non-goals

- Progress lines through the server (#2052). `--no-server` shows them.
- A second Engine for an upload behind another upload.
- Windows, which has no `serve.sock`.

## Capabilities

### Modified Capabilities

- `local-server`: the 2 MB limit goes; an upload no longer waits for a file.

## Impact

- CLI: `src/engine.ts`, `src/serve/`. Engine: none. No new flag and no new Error code.
- Docs: `docs/serve.md`, `docs/product-positioning.md`, CHANGELOG.
