## Shape

The server keeps at most one Resident Engine. The queue, the keep-alive timer and cancellation live in the server. The Engine only answers the request it is given.

```mermaid
stateDiagram-v2
  [*] --> None
  None --> Busy: request (spawn transcribe --stdin-loop)
  Idle --> Busy: request
  Busy --> Idle: answer, queue empty (timer starts)
  Busy --> Busy: answer, next request waiting
  Idle --> None: keep-alive ran out, or kesha stop
  Busy --> None: client left, Engine crashed (request fails)
  Idle --> None: Engine binary replaced, Engine died
```

`--keep-alive 0` goes from Busy to None once the queue is empty. With `-1` there is no timer.

## Data

The Resident Engine holds its loaded models in memory between requests. Nothing is written to disk except the socket file.

Measured on Work Mac New (Apple M5 Max, installed `kesha-engine` 2.13.0-beta.1) with `/usr/bin/time -l kesha-engine transcribe --asr auto --lang-id`, three runs each:

| Fixture | Model | First run | Runs 2–3 | Peak RSS |
|---|---|---|---|---|
| `benchmark/01-poverkhnost-luny.ogg`, 7.5 s Russian | GigaAM | 3.48 s (Core ML compile, #1831) | 0.38–0.39 s | 1.83 GB |
| `benchmark-en/01-check-email.ogg`, 4.2 s English | Parakeet | 0.32 s | 0.27 s | 0.25 GB |

`KESHA_DEBUG=1` puts Parakeet's backend load at 111 ms of the 0.27 s run. For GigaAM it shows 3 ms, because its Core ML stages open lazily inside the first encode. The time saved on GigaAM is not measured yet: task 4 measures it.

What `--keep-alive` costs: up to 1.83 GB with GigaAM loaded, up to 0.25 GB with Parakeet alone, held for 5 minutes after the last request by default. The socket file is 0 bytes. Each `kesha ps` answer is under 200 bytes.

Task 4, measured on the implementation. One Resident Engine on Work Mac New, after Parakeet, lang-id and GigaAM have each answered, holds 1.9 GB RSS (`kesha ps`); with GigaAM and lang-id alone, 1.8 GB.

`scripts/serve-latency.ts`, 20 runs after one warm-up, upload end to answer. Cold is `kesha serve` on an Engine without `transcribe.stdin_loop`: on the Mac the installed 2.13.0-beta.1, on Linux the run of #1822. Resident is the Engine built from this branch (the Mac a darwin release build, Linux the nightly "Serve Latency" job, run [50883079756](https://github.com/drakulavich/kesha-voice-kit/actions/runs/50883079756) on `ubuntu-latest`):

| Machine | Audio | Model | Cold p50 / p95 | Resident p50 / p95 |
|---|---|---|---|---|
| Work Mac New | 10 s | GigaAM | 410 / 439 ms | 209 / 214 ms |
| Work Mac New | 60 s | GigaAM | 1402 / 1452 ms | 605 / 691 ms |
| Work Mac New | 10 s | Parakeet | 324 / 344 ms | 118 / 123 ms |
| Work Mac New | 60 s | Parakeet | 446 / 456 ms | 245 / 247 ms |
| Linux CI | 10 s | Parakeet | 2742 / 3282 ms | 969 / 1022 ms |
| Linux CI | 60 s | Parakeet | 6373 / 6430 ms | 4651 / 4741 ms |
| Linux CI | 10 s | GigaAM | 3306 / 3443 ms | 937 / 954 ms |
| Linux CI | 60 s | GigaAM | 5190 / 6788 ms | 3985 / 4018 ms |

On Linux the resident p95 for 10 s Parakeet, 1022 ms, is a third of the cold one but twice the 500 ms budget of #1822. What the remaining second is made of is not measured yet; ONNX inference on the runner's CPU is the likely part, and keeping the Engine does not shorten it. The 500 ms budget moves to #1833; this change is held to the measured 1100 ms on Linux and 250 ms on a Mac.

## Decisions

**D1. The Engine process exits when its keep-alive runs out.** Ollama does the same: the server stays and the runner exits. A process that exits returns all its memory, including what Core ML and ONNX Runtime allocators would keep in a live process. Unloading the models inside a process that stays would save one process start after each idle period, but both options reopen the models then, and that start is not measured apart from the 0.27–0.39 s cold run (c-280aa366a60a). Keeping the process would also keep a leak or a wedged Core ML state for days under `kesha serve --install`, and it needs an unload acknowledgement and reload tests for every cache of D6. A process that stays is reconsidered only if it saves 50 ms or more at p95 after idle, returns to within 20 MB of a bare process over 100 alternating unload cycles (`footprint`, `vmmap -summary`), and passes the wake and cancellation cases.

**D2. `--keep-alive` takes Ollama's durations.** `30s`, `5m`, `1h`, `1h30m`, or a bare number of seconds. `0` means stop once the queue empties. Any negative value means no timer. The flag outranks `KESHA_KEEP_ALIVE`, and the variable outranks the default `5m`; an empty `KESHA_KEEP_ALIVE` counts as unset, as the `KESHA_DIARIZE_*` variables do. Anything else exits 2 with `E_INVALID_ARG` before the server listens. The deadline is the wall-clock time of the last answer plus the keep-alive. A request that arrives after the deadline, for example after the Mac woke from sleep, first stops the expired Engine and waits for it to exit, then spawns a new one. The idle stop and an arriving request go through the same queue, so no request is written to an Engine whose stdin is closing.

**D3. The timer starts when the queue empties (c-6a922fedb54a).** A request that arrives in time takes the Resident Engine and cancels the timer. A request waiting in the queue keeps the Engine loaded.

**D4. The queue and cancellation stay in the server (c-6a922fedb54a, c-07a270d0ae2d).** A request that leaves while it waits only leaves the queue, as it does today. A request that leaves while it runs stops the Resident Engine's process tree through the existing abort. The next request in the queue starts a new Engine. No request is retried after the Engine has it: an Engine that crashes mid-request fails that request with the crash's Error code, and only the next request spawns again.

**D5. `transcribe --stdin-loop` is the wire (hidden, like `say --stdin-loop`).** One JSON line per request on stdin: `{"id":7,"args":["--asr","auto","--lang-id","/tmp/kesha-serve-x/upload.ogg"]}`. `args` is parsed with the same definition as `kesha-engine transcribe`, so the gates and errors match a cold run. The answer is one line on stdout that holds everything the server reads: `{"id":7,"ok":true,"text":"…","asr":{…the asr event…},"warnings":[{"code","message"}]}`, or `{"id":7,"ok":false,"error":{"code","message","hint"}}`. Stdout and stderr are two pipes with no order between them, and stderr never reaches EOF while the Engine stays up. `warnings` holds the Engine's own warnings, such as a segment it left out; a thread relays FluidAudio's lines, so an answer cannot wait for them, and the CLI logs them under `KESHA_DEBUG`. So nothing the answer needs travels on stderr, which carries only `progress` and `debug` events and a library's own log lines as `warn` events, as `say --stdin-loop` keeps its errors in its stdout frame. A failed request leaves the Engine up. The CLI uses the loop only when describe lists `transcribe.stdin_loop`. An older Engine keeps a cold Engine per request.

**D6. Each request starts from a clean state (c-571aef0a9e33, c-07a270d0ae2d, c-6a922fedb54a).** The loop caches only what is costly to open: the ONNX sessions and Core ML models of each model (Parakeet's `AsrManager`, GigaAM's preprocessor, decoder, joint and opened Core ML stages keyed by function and compute units, Cohere's model, the lang-id session); the VAD model still loads per long upload (#1835). Each request builds the thin backend that wraps them, with that request's `AsrChoice`. So the language (`GigaAm { hint }`, `Cohere { language }`), `long_audio`, the language row and any decoder or VAD state are new every time, and nothing has to remember to reset them. A short clip after a long one opens its stages with `stage_units(stage, false)`, so it runs on the CPU and the ANE again. If a backend's session ownership makes a fresh wrapper impractical, that backend instead takes per-request setters with a reset test of its own (Codex's fallback). Task 2's test checks the language and decoder state against a cold run with the same flags. It changes GigaAM's language (`--asr auto --lang be`, then `--lang ru`) and Cohere's (`--asr cohere --lang en`, then `--lang de`) between requests, because routing alone sends these fixtures to GigaAM in Russian only and never to Cohere. The compute units do not change the text, so a unit test of task 1.2 checks the stage key.

**D7. The Engine binary is checked before each request.** The server records the binary's identity when it spawns, with the key the describe cache uses: path, inode, size and `ctimeMs` (`src/engine.ts::fileIdentity`), since a replacement can restore `mtime` (#1256, #1258). If it differs at the next request, after `kesha install` replaced the binary, the idle Engine is stopped and a new one spawned. A model replaced under a loaded backend is not detected: `kesha stop` after a model install covers it (Open Issues).

**D8. One private Unix socket, for control now and for `kesha <file>` next.** `kesha serve` also listens with HTTP on `serve.sock`: one more location of the existing rule in `src/state-paths.ts`, beside the default Stats DB: `<KESHA_HOME>/serve.sock` when `KESHA_HOME` is set, otherwise `serve.sock` in the default Stats DB's directory (`~/Library/Application Support/kesha` on macOS, `$XDG_DATA_HOME/kesha` on Linux). It has no variable of its own. The socket is `0600`; a directory the server creates for it is `0700`, an existing one keeps its mode. `GET /api/ps` and `POST /api/stop` are answered on the socket only. Over TCP they get 404, since any local user can reach the TCP port. At start, a live socket that answers `/api/ps` means another `kesha serve`, and the start fails with `E_INVALID_ARG`. A socket file that refuses connections is left over and is removed. If the bind then fails with `EADDRINUSE`, another server won the race: the start fails with `E_INVALID_ARG`, and nothing is removed after a failed bind. A path over 103 bytes (macOS `sun_path`) fails with `E_INVALID_ARG` and names the path. The socket file is removed on SIGINT and SIGTERM. Windows sockets are a non-goal: `--keep-alive` works there, and `kesha ps` and `kesha stop` print that Windows has no `kesha serve` socket and exit 0.

**D9. `kesha ps` and `kesha stop` without a server.** Either one prints `kesha serve is not running` and exits 0. Nothing is loaded, so that is the true answer, and no Error code is needed. `kesha ps` prints one table row while an Engine runs:

```text
MODELS            MEMORY   UNTIL
gigaam, lang-id   1.9 GB   4m 12s from now
```

`UNTIL` reads `running` while a request runs, `stopping` once `kesha stop` asked a busy Engine to go, and `forever` with a negative keep-alive. `MEMORY` is the Engine process's RSS. `MODELS` lists the models its answers have used. With no Engine it prints `no model loaded`. `kesha stop` answers at once with `stopped` or `no model loaded`. An idle Engine exits then. A busy one exits after its running request, and requests still waiting start a new Engine, so a steady stream of uploads cannot keep it loaded. A second `kesha stop` before it is gone prints `stopped` again.

## Examples

| Input | Expected |
|---|---|
| `kesha serve`, then a 3 s Russian upload, then `kesha ps` | the upload gets its text; `ps` shows `gigaam, lang-id`, a MEMORY figure, and UNTIL between 4m 50s and 5m from now |
| a second upload within 5 min | the same Engine pid answers; no `loading the speech model` progress event |
| no request for 5 min | the Engine pid is gone, `kesha ps` prints `no model loaded`, the TCP port still answers |
| `kesha serve --keep-alive 0`, one upload | the Engine exits once the answer is sent; `kesha ps` prints `no model loaded` |
| `kesha serve --keep-alive 0`, a second upload while the first runs | the same Engine pid answers both, then exits |
| `KESHA_KEEP_ALIVE=10s kesha serve --keep-alive 1h` | the keep-alive is 1 h |
| `KESHA_KEEP_ALIVE=10s kesha serve`, one upload, 11 s idle | `kesha ps` prints `no model loaded` |
| `kesha serve --keep-alive -1`, one upload, then `kesha ps` | UNTIL `forever` |
| `kesha serve --keep-alive 5x` | exit 2, `E_INVALID_ARG` naming `--keep-alive`, nothing listens |
| `kesha stop` while idle | prints `stopped`; the Engine pid is gone; the next upload gets its text from a new Engine |
| `kesha stop` while a request runs | the request gets its text; then the Engine exits |
| `kesha ps` with no server | prints `kesha serve is not running`, exit 0 |
| `GET /api/ps` over TCP | 404 |
| `curl --unix-socket <serve.sock> http://kesha/api/ps` (`Host: kesha`) | 200 with JSON |
| a socket request with `Origin: https://example.com` | 403 |
| a client disconnects while its request runs, another waits | the Engine tree is stopped; the waiting request gets its text from a new Engine |
| a client disconnects while waiting | it leaves the queue; the Engine and the running request are untouched |
| client A disconnects just after its answer, while B runs in the same Engine | B gets its text: A's abort no longer reaches the Engine once A was answered |
| the Engine is killed by SIGKILL mid-request | that request gets 500 with `E_INTERNAL` naming the signal; the next request gets its text from a new Engine |
| the Engine dies while idle | the next request gets its text from a new Engine |
| `kesha install` replaces the Engine binary while an Engine is idle | the next request stops the old Engine and runs on the new binary |
| the binary is overwritten in place and its `mtime` restored with `utimes`, Engine idle | the next request still runs on a new Engine (the `ctimeMs` changed) |
| loop requests alternate: 7.5 s Russian, 4.2 s English, 60 s Russian (built from the fixtures, so GigaAM takes the GPU), 6 s Russian, 4.2 s English again (all `--asr auto --lang-id`), then the 8.7 s Russian `02-apia-stolitsa-samoa.ogg`, whose text changes with the language given, with `--asr auto --lang be` and again with `--asr auto --lang ru`, and on a Mac with `--asr cohere --lang en`, then `--asr cohere --lang de` | each text equals a cold `kesha-engine transcribe` of the same file with the same flags |
| an upload that is not audio, then a valid one | 400 `E_BAD_AUDIO`, then 200 with text from the same Engine pid |
| a second `kesha serve --port 9951` while one runs | exit 2, `E_INVALID_ARG` naming the socket path |
| `serve.sock` left over from a killed server | `kesha serve` removes it and listens |
| `KESHA_HOME` with a 110-byte socket path | exit 2, `E_INVALID_ARG` naming the path |
| an Engine without `transcribe.stdin_loop` | each request runs in a cold Engine, as today; `kesha ps` prints `no model loaded` between requests |
| Ctrl-C with an idle Resident Engine | the Engine is stopped, the socket file is removed, `kesha serve` exits 130 |

## Open Issues

- A model replaced by `kesha install` while a Resident Engine holds it is not detected (D7). `kesha install` could call `/api/stop` when the socket answers. That is not in this change.
- The memory with GigaAM, Parakeet and lang-id loaded together, and the warm GigaAM latency, are measured in task 4. If warm GigaAM saves under 100 ms on a Mac, the 5 min default holds 1.8 GB for little gain there. The Linux budget (#1822) still needs it.
- Windows: Bun's Unix sockets on Windows are not checked. This change leaves Windows without `ps` and `stop`.
- c-07a270d0ae2d advised against the socket in this change (startup races, stale sockets). The user chose the socket for `ps` and `stop`, and for `kesha <file>` next. D8 handles the races it named.
