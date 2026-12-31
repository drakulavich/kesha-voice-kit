## 1. Engine: the transcribe loop

- [x] 1.1 `kesha-engine transcribe --stdin-loop` (hidden): requests and one stdout answer line as design D5, `transcribe.stdin_loop` in describe, a backend cache over `create_timed_backend`, the lang-id session kept
- [x] 1.2 Per-request state as design D6: a cache of the costly sessions and stages per model, and a backend built per request from them with that request's `AsrChoice` (GigaAM's language row and portable `language_vector`, Cohere's `language`, `long_audio`, VAD and decoder state); a unit test in `gigaam.rs` that a short clip after a long one opens its stages with `stage_units(stage, false)`, since the text does not show compute units

## 2. Engine: the oracle test

- [x] 2.1 A test that runs the alternating sequence of design Examples, GigaAM given Belarusian then Russian and Cohere English then German included, through one loop and compares each text with a cold `kesha-engine transcribe` of the same file with the same flags. It runs on the workstation (Core ML: `just ane-tests`) and in Linux CI (ONNX)

## 3. Server

- [x] 3.1 The Resident Engine in `src/serve/`: spawn on the first request, one request at a time over the loop, the binary check of D7, crash and idle-exit handling of the requirement "A failed request on the Resident Engine fails alone"
- [x] 3.2 `--keep-alive` and `KESHA_KEEP_ALIVE` (D2), the timer that starts when the queue empties (D3), the wall-clock deadline
- [x] 3.3 The socket (D8) with `/api/ps` and `/api/stop`, the live and stale socket checks, removal on SIGINT and SIGTERM; `kesha ps` and `kesha stop` (D9)
- [x] 3.4 A table test that holds every row of design Examples, with a fake Engine typed against the D5 wire and a clock the test sets

## 4. Measure

- [x] 4.1 On the workstation: RSS of one Resident Engine after GigaAM, Parakeet and lang-id have each answered, and warm p50 and p95 of 10 s Russian and English uploads against the cold figures in design Data; the numbers go into design Data
- [x] 4.2 `scripts/serve-latency.ts` in the Linux CI job "Serve Latency" with the Resident Engine; its table goes into design Data

## 5. Docs

- [x] 5.1 `docs/serve.md` (keep-alive, `ps`, `stop`, the socket), README, CHANGELOG, completions, man page, the `KESHA_KEEP_ALIVE` row in engine-contract's `KESHA_*` table, GLOSSARY entries for Resident Engine and Keep-alive

## 6. Definition of Done

What each command prints today is in brackets.

- [x] 6.1 With `kesha serve --port 9951` running, `kesha ps` prints `no model loaded` (`error [E_INVALID_ARG]: unknown command 'ps'`)
- [x] 6.2 After `curl -s -F file=@tests/fixtures/benchmark/02-apia-stolitsa-samoa.ogg http://127.0.0.1:9951/v1/audio/transcriptions`, `kesha ps` prints a row with `gigaam`, a MEMORY figure and UNTIL between 4m and 5m from now (`unknown command 'ps'`)
- [x] 6.3 Then `kesha stop` prints `stopped`, `kesha ps` prints `no model loaded`, and the same `curl` still prints the Russian text (`unknown command 'stop'`)
- [x] 6.4 `KESHA_KEEP_ALIVE=10s kesha serve --port 9951`, one upload, `sleep 11`, then `kesha ps` prints `no model loaded` (`unknown command 'ps'`)
- [x] 6.5 `kesha serve --keep-alive 5x` exits 2 with `E_INVALID_ARG` whose message names `5x`, and `kesha serve --keep-alive 30s --port 9951` prints its listening line (today `unknown option --keep-alive` for both)
- [x] 6.6 With no server running, `kesha ps` prints `kesha serve is not running` and exits 0 (`unknown command 'ps'`, exit 2)
- [x] 6.7 `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:9951/api/ps` prints `404`, and `curl -s --unix-socket <serve.sock> http://kesha/api/ps` answers JSON (today the first prints `404` and the second fails to connect; the second is the check)
- [x] 6.8 The oracle test of 2.1 passes on the workstation and in Linux CI, and goes red under `just mutate` of each: the GigaAM language row kept from the previous request, the Cohere language kept from the previous request; and the unit test of 1.2 goes red under `just mutate` of the stage key without compute units. Parakeet decoder state has no line to mutate: ONNX builds it per call, and Core ML's is held by the #592 test `transcribe_samples_is_stateless_across_calls`
- [x] 6.9 The table test of 3.4 passes, and goes red under `just mutate` of each: the timer started at the answer instead of at an empty queue, the abort that stops the running Engine, the release of a request's abort when its answer arrives, the stale-socket removal, the binary check
- [x] 6.10 "Serve Latency": 10 s Parakeet p95 under 1100 ms in Linux CI (cold 3282 ms, #1822) and under 250 ms on the workstation; the 500 ms budget moves to #1833
- [x] 6.11 Task 4.1's figures are in design Data
- [x] 6.12 `bunx openspec validate serve-keep-alive --strict` passes, and the spec is synced and archived
