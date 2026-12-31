Tracking issue: #1834
Consult: c-ff66a35696d1

## Why

`kesha ps` can leave out a model that is loaded. The CLI infers the list from the `asr` event of each answer, which names the model that transcribed and the language found, not what was opened on the way. Two cases, both reproduced on the workstation with fixtures from this repo and an Engine built from b2d6bdcd:

- Detection is unsure, so routing reads the opening with Parakeet and then picks GigaAM. The `asr` event names `gigaam`; Parakeet stays loaded, and `kesha ps` prints `gigaam, lang-id`.
- The lang-id model runs and fails, for example on a 10 ms file. The `asr` event has no `language`, so `kesha ps` omits `lang-id`.

A failed request has no `asr` event at all, so whatever it loaded is missing too. The wire has not been released yet, so changing it now needs no migration.

## What Changes

- Every `transcribe --stdin-loop` answer, `ok` or not, carries `loaded`: the names of the models the Engine holds after that request.
- `kesha ps` shows the `loaded` list of the last answer. When an answer has no `loaded`, the CLI infers the models from `asr`, as it does now.

## Non-goals

- The VAD model: it is opened per long upload and not kept, so it is not listed (#1835).
- Memory per model, and the models a running request is opening: `kesha ps` shows the last answer's list until the next one arrives.
- Unloading a single model.
- A describe feature for `loaded`: the field's presence is the signal.

## Capabilities

### Modified Capabilities

- `engine-contract`: the loop's answer gains `loaded`.
- `local-server`: `kesha ps` lists every model the Resident Engine holds.

## Impact

- Engine: `rust/src/backend/resident.rs` (names of the filled slots), `rust/src/transcribe_loop.rs` (the field on every answer).
- CLI: `src/serve/resident.ts`. `src/cli/ps.ts` and `/api/ps` keep their shape.
- Tests: `rust/tests/transcribe_stdin_loop.rs`, `tests/helpers/loop-engine.ts`, `tests/integration/serve-keep-alive.test.ts`.
- CHANGELOG: no line of its own; `kesha ps` is still under Unreleased.
