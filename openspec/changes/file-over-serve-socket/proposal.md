Tracking issue: #1843
Consult: c-d3b539e42bce, c-0ef1f4f3cc53

## Why

`kesha <file>` starts an Engine of its own and loads the models again, even while the Resident Engine of `kesha serve` holds them. On Work Mac New (Apple M5 Max, kesha 2.13.0-beta.1) `kesha <file>` takes 403 ms on 4.2 s of English and 558 ms on 7.5 s of Russian (medians of five). Of the 403 ms, 326 ms are the Engine's run. A 10 s upload to the Resident Engine takes 118 ms on Parakeet and 209 ms on GigaAM.

## What Changes

- When `kesha serve` runs, `kesha <file>` sends the audio over `serve.sock` and prints what the Resident Engine answers. The output is the one a run without the server gives.
- The CLI takes only a success from the server. In every other case it runs an Engine of its own, as it does today: no server, a busy one, one on another Engine or Model cache, a failed request, a broken connection.
- `--no-server` keeps a run off the server.
- `kesha install` stops the Resident Engine when it is done, so the next request loads the models now on disk.

## Non-goals

- Starting `kesha serve` on demand.
- `--speakers` through the server: `transcribe --stdin-loop` refuses it.
- MCP, the Core API and `kesha say` through the server.
- Interrupting a running file for a dictation, or a second Resident Engine.
- An environment variable for `--no-server`.
- Windows, which has no `serve.sock`.

## Capabilities

### Modified Capabilities

- `local-server`: the socket also answers `kesha <file>`; a busy server refuses it instead of queueing it.

## Impact

- CLI: `src/engine.ts` (the one place that runs `transcribe`), `src/serve/` (the socket route, the caller's argv in `ResidentEngine.transcribe`), `src/cli/main.ts` (`--no-server`), `src/cli/install.ts` (the stop), completions and the man page.
- Engine: none.
- Docs: `docs/serve.md`, README, CHANGELOG.
- No new Error code.
