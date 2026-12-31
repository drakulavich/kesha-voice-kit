Tracking issue: #1843
Consult: c-d3b539e42bce

## Why

`kesha <file>` starts an Engine of its own and loads the models again, even while the Resident Engine of `kesha serve` holds them. On the workstation (Apple M5 Max, kesha 2.13.0-beta.1) `kesha <file>` takes 403 ms on 4.2 s of English and 558 ms on 7.5 s of Russian (medians of five). A 10 s upload to the Resident Engine takes 118 ms on Parakeet and 209 ms on GigaAM. On Linux CI a cold 10 s request takes 1.8 s longer than a warm one (#1833).

## What Changes

- When `kesha serve` runs, `kesha <file>` sends the audio over `serve.sock` and prints what the Resident Engine answers.
- Anything but a success, `kesha` does itself: it runs an Engine of its own, as it does today.
- `--no-server` keeps a run off the server.
- `kesha install` stops the Resident Engine when it is done, so the next request loads the models now on disk.

## Non-goals

- Starting `kesha serve` on demand.
- MCP, the Core API and `kesha say` through the server.
- Guarding against another program on the user's own `0600` socket, or files of the installation changed by hand while a server runs. `--no-server` and `kesha stop` are the way out.
- Windows, which has no `serve.sock`.

## Capabilities

### Modified Capabilities

- `local-server`: the socket also answers `kesha <file>`; a busy server refuses it instead of queueing it.

## Impact

- CLI: `src/engine.ts`, `src/serve/`, `src/cli/main.ts` (`--no-server`), `src/cli/install.ts`, completions and the man page. Engine: none. No new Error code.
- Docs: `docs/serve.md`, README, CHANGELOG.
