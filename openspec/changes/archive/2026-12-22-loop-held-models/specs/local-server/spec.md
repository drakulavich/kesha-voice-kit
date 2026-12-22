## MODIFIED Requirements

### Requirement: A private socket serves `kesha ps` and `kesha stop`

`kesha serve` SHALL also listen on `serve.sock`, a `0600` socket, and remove the file on SIGINT or SIGTERM. `kesha ps` SHALL show every model the Resident Engine holds, its memory and time left, or `no model loaded`. `kesha stop` SHALL stop it after its running request, and the server keeps listening. With no server, both SHALL print `kesha serve is not running` and exit 0. A live socket, or a path too long for one, SHALL fail the start with `E_INVALID_ARG`. A stale one SHALL be removed.

#### Scenario: Maks checks what is loaded

- GIVEN `kesha serve` answered a 3 s Russian upload a minute ago
- WHEN Maks runs `kesha ps`
- THEN it prints a row with `gigaam, lang-id`, the Engine's memory, and UNTIL near 4m from now

#### Scenario: A model that only helped to route

- GIVEN `kesha serve` answered a short Russian upload whose language detection was unsure, so Parakeet read its opening and GigaAM transcribed it
- WHEN Maks runs `kesha ps`
- THEN the row shows `parakeet, gigaam, lang-id`

#### Scenario: An Engine that does not name its models

- GIVEN the Resident Engine's answers have no `loaded` field
- WHEN Maks runs `kesha ps` after a Russian upload
- THEN the row shows `gigaam, lang-id`, taken from the answer's `asr` event

#### Scenario: Maks frees the memory

- GIVEN a Resident Engine is idle
- WHEN Maks runs `kesha stop`
- THEN it prints `stopped`, the Engine process is gone, and the next upload still gets its text

#### Scenario: No server

- GIVEN no `kesha serve` runs
- WHEN Ira runs `kesha ps`
- THEN it prints `kesha serve is not running` and exits 0

#### Scenario: Control stays off TCP

- WHEN Sona sends `GET /api/ps` to `127.0.0.1:9950`
- THEN the answer is 404

#### Scenario: Maks stops a busy Engine

- GIVEN Orca's upload runs in the Resident Engine
- WHEN Maks runs `kesha stop`, then `kesha ps`, then `kesha stop` again
- THEN each `kesha stop` prints `stopped` at once, and `kesha ps` shows UNTIL `stopping`
- AND Orca's upload gets its text, after which the Engine process is gone

#### Scenario: Ctrl-C with an idle Engine

- GIVEN a Resident Engine is idle
- WHEN Maks presses Ctrl-C
- THEN the Engine is stopped, `serve.sock` is removed, and `kesha serve` exits 130

#### Scenario: A socket left by a killed server

- GIVEN `kesha serve` was killed with SIGKILL and its `serve.sock` remains
- WHEN Maks runs `kesha serve`
- THEN it removes the old file and listens

#### Scenario: A second server

- GIVEN `kesha serve` runs
- WHEN Maks runs `kesha serve --port 9951`
- THEN it exits 2 with `E_INVALID_ARG` naming the socket path

#### Scenario: A socket path too long

- GIVEN `KESHA_HOME` makes the socket path 110 bytes long
- WHEN Ira runs `kesha serve`
- THEN it exits 2 with `E_INVALID_ARG` naming the path, and listens on nothing

> *Technical Note — the models come from `loaded` in the last answer (`src/serve/resident.ts`, engine-contract); `Bun.serve({ unix })` beside the TCP listener in `src/serve/server.ts`; the path resolves through `src/state-paths.ts` (design D8); `ps` and `stop` are new commands in `src/cli/dispatch.ts`. Windows has no socket in this change.*
