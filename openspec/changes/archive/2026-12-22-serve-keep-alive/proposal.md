Tracking issue: #1822
Consult: c-571aef0a9e33

## Why

`kesha serve` starts a cold Engine for every request (kesha-serve D2), so each dictation pays for the Engine's start and for loading its models again. On Linux ONNX a 10 s dictation takes 3.3 s at p95 against a budget of 500 ms (#1822). On a Mac it fits the budget, but every request still loads the speech model and the language model from disk. Ollama has the same problem and keeps a model loaded for `--keep-alive` (5 minutes by default) after its last request. `kesha serve` should do the same.

## What Changes

- `kesha serve` keeps one Resident Engine: a `kesha-engine` process that serves request after request with its models loaded.
- `--keep-alive <duration>` (`KESHA_KEEP_ALIVE`, default `5m`) is how long the Resident Engine stays after the last request: `0` stops it after each request, `-1` keeps it until the server stops. When the time runs out, the Engine exits and frees its models. The server keeps listening, and the next request starts a new Engine.
- `kesha serve` also listens on a private Unix socket. `kesha ps` shows what the Resident Engine holds and until when. `kesha stop` stops it now and leaves the server running.
- The queue and cancellation stay in the server (Bun). A client that leaves while its request runs stops the Resident Engine. Requests waiting behind it keep their places and start a new one.
- Each request on the Resident Engine gives the same text a cold Engine gives for that file. GigaAM drops the language and compute settings of the previous request.
- The Engine gains a hidden `transcribe --stdin-loop` mode for this, as `say --stdin-loop` already does for TTS (#213). An Engine without it keeps the cold path.

## Non-goals

- `kesha <file>` through the socket and `--no-server`: the next change, on this socket.
- Starting `kesha serve` on demand from `kesha` or the MCP server: no auto-start.
- More than one Resident Engine, or Engines per model: one Engine holds every model it has loaded.
- Unloading one model while keeping another: `kesha stop` stops the whole Engine.
- Compiling GigaAM's Core ML stages at install time: #1831.
- TTS through the server, Windows sockets.

## Capabilities

### Modified Capabilities

- `local-server`: one request at a time now runs in the Resident Engine, kept for `--keep-alive`. A Unix socket serves `kesha ps` and `kesha stop`.
- `engine-contract`: `kesha-engine transcribe --stdin-loop` answers requests one after another, each as a fresh run would.

## Impact

- CLI: `src/serve/` (the Resident Engine, the keep-alive timer, the socket), `src/cli/` (`ps`, `stop`, `--keep-alive`), completions and the man page.
- Engine: `rust/src/cli/transcribe.rs` (`--stdin-loop`), a backend cache in `rust/src/transcribe/mod.rs`, per-request language and compute state in `rust/src/backend/gigaam.rs`, lang-id session reuse in `rust/src/lang_id.rs`, the `transcribe.stdin_loop` feature in describe.
- Docs: `docs/serve.md`, README, CHANGELOG, the `KESHA_*` table in engine-contract, GLOSSARY (Resident Engine, Keep-alive).
- No new Error code.
