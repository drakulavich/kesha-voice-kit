## MODIFIED Requirements

### Requirement: `KESHA_*` environment variables configure both CLI and Engine

Both the CLI and the Engine SHALL honour the `KESHA_*` environment variables in the table below; the CLI SHALL read them at startup and the Engine at spawn time, inheriting `process.env` from the CLI with one addition: when `KESHA_HOME` (and not `KESHA_CACHE_DIR`) resolved the Model cache root, the CLI SHALL set `KESHA_CACHE_DIR` to that resolved root in every Engine spawn's environment.

#### Scenario: Ira points the cache at a network share in CI

- GIVEN `KESHA_CACHE_DIR=/mnt/ci-cache/kesha` is set
- WHEN Ira runs `kesha standup.ogg`
- THEN the CLI resolves the Engine binary from `/mnt/ci-cache/kesha/`
- AND the Engine reads models from `/mnt/ci-cache/kesha/models/`

#### Scenario: Ira isolates a whole run with one variable

- GIVEN `KESHA_HOME=/tmp/kesha-ci` is set and `KESHA_CACHE_DIR` is not
- WHEN Ira runs `kesha standup.ogg`
- THEN the Engine is spawned with `KESHA_CACHE_DIR=/tmp/kesha-ci/cache` in its environment
- AND it reads models from `/tmp/kesha-ci/cache/models/`
- AND every other `KESHA_*` variable reaches the Engine unchanged

#### Scenario: A specific variable outranks the umbrella at the Engine boundary

- GIVEN `KESHA_HOME=/tmp/kesha-ci` and `KESHA_CACHE_DIR=/mnt/models` are both set
- WHEN Maks runs `kesha note.ogg`
- THEN the Engine's environment carries `KESHA_CACHE_DIR=/mnt/models`, untouched by the CLI
- AND the CLI's own Diagnostic log and Stats DB still resolve under `/tmp/kesha-ci`

#### Scenario: Debug timeline with no extra descriptor

- GIVEN `KESHA_DEBUG=1` is set and `KESHA_DEBUG_FD` is also set from an old script
- WHEN Maks runs `kesha note.ogg`
- THEN `KESHA_DEBUG_FD` is ignored
- AND the Engine's `debug` events appear in the Diagnostic log for that run

> *Technical Note — the CLI forwards no descriptor (`tests/unit/protocol-literals.test.ts` pins that `KESHA_DEBUG_FD` is unreferenced in `src/`), `rust/src/debug.rs` opens none, and `rust/tests/debug_structured_events.rs` asserts the `debug` events on stderr with a stale `KESHA_DEBUG_FD` exported to prove it is ignored.*
>
> *Technical Note — `KESHA_*` env var table:*
>
> | Variable | Read by | Effect |
> |---|---|---|
> | `KESHA_ENGINE_BIN` | CLI | Override Engine binary path (`src/engine.ts::getEngineBinPath`). |
> | `KESHA_HOME` | CLI | Root every state location under one directory (`cache/`, `logs/`, `stats.sqlite`, `mcp-audio/`); outranked by the specific variables below, outranks the platform defaults. CLI: `src/state-paths.ts::resolveStatePaths`; forwarded to the Engine as `KESHA_CACHE_DIR` by `src/engine/spawn.ts::spawnEngineProcess`. |
> | `KESHA_CACHE_DIR` | CLI + Engine | Override Model cache root (default `~/.cache/kesha/`, or `<KESHA_HOME>/cache` when `KESHA_HOME` is set). CLI: `src/paths.ts::keshaCacheDir`. Engine: `rust/src/models/paths.rs::cache_dir`. |
> | `KESHA_MODEL_MIRROR` | Engine | Rewrite HuggingFace download base URLs; GitHub release URLs are never rewritten. Safe because of Pinned hashes (`rust/src/models/download.rs::model_mirror`). |
> | `KESHA_DEBUG` | CLI + Engine | Enable debug trace output. Falsey values: `""`, `"0"`, `"false"`, `"no"`, `"off"` (case-insensitive). Truthy: any other non-empty value. CLI: `src/log.ts::envDebug`. Engine: `rust/src/debug.rs::enabled`; events emitted through `rust/src/protocol/events.rs`. |
> | `KESHA_DIARIZE_TIMEOUT_SECS` | Engine | Cap total diarization wall time (seconds). It can only cut a run short — the phase budgets still apply, so it never widens one. Unset or empty means no overall cap; any other non-positive or unparseable value fails with `E_INVALID_ARG`. Engine: `rust/src/transcribe/diarize.rs`. |
> | `KESHA_DIARIZE_LOAD_TIMEOUT_SECS` | Engine | Replace the 300 s budget for the CoreML model load (seconds). Does not affect the other phases. Unset or empty keeps the default; any other non-positive or unparseable value fails with `E_INVALID_ARG`. Engine: `rust/src/transcribe/diarize.rs`. |
> | `KESHA_DIARIZE_COMPUTE_UNITS` | Engine | CoreML compute units for the Sortformer model: `all` (default), `cpu-and-ane`, `cpu-and-gpu`, `cpu-only`. An unrecognised value fails with `E_INVALID_ARG`. Engine: `rust/src/transcribe/diarize.rs`. |
> | `KESHA_DIARIZE_MODEL_PATH` | CLI + Engine | Override the Sortformer model path. CLI: `src/engine.ts::assertDiarizeModelInstalled`. Engine: `rust/src/transcribe/mod.rs::resolve_diarize_model_path`. |
> | `KESHA_STATS_DB` | CLI | Override the Stats DB path (`src/stats.ts::resolveStatsDbPath`); outranks `KESHA_HOME`. |
> | `KESHA_LOG_DIR` | CLI | Override the Diagnostic log directory (`src/diagnostic-log.ts::resolveDiagnosticLogDir`); outranks `KESHA_HOME`. |
> | `KESHA_KEEP_ALIVE` | CLI | How long `kesha serve` keeps its Resident Engine after the queue empties: unset or empty means `5m`; otherwise Ollama durations (`30s`, `5m`, `1h30m`, bare seconds), `0` to stop it at once, negative to keep it; outranked by `--keep-alive`; anything else fails with `E_INVALID_ARG`. CLI: `src/serve/`. |
>
> *The `KESHA_CACHE_DIR` forwarding lets the Engine land models and recordings under the same root without reading `KESHA_HOME` itself (`state-directories`).*


## ADDED Requirements

### Requirement: `transcribe --stdin-loop` answers each request as a fresh run would

`kesha-engine transcribe --stdin-loop` SHALL read one JSON request per line, `{"id","args"}`, with `args` parsed as `transcribe` parses its own. It SHALL answer each in order with one stdout line holding all the CLI needs: `{"id","ok","text","asr","warnings"}` or `{"id","ok":false,"error"}`. The loop SHALL keep loaded models, and each text SHALL equal a cold `transcribe` of the same file. A failed request SHALL not end the loop. Describe SHALL list `transcribe.stdin_loop`.

#### Scenario: Alternating languages and lengths

- GIVEN GigaAM and Parakeet are installed
- WHEN the loop gets, in order, a 7.5 s Russian file, a 4.2 s English file, a 60 s Russian file built from the fixtures, a 6 s Russian file and the English file again, each with `--asr auto --lang-id`, then a Russian file whose text changes with the language given, with `--asr auto --lang be` and again with `--asr auto --lang ru`, and on a Mac the same file with `--asr cohere --lang en` and then with `--asr cohere --lang de`
- THEN each `text` equals what `kesha-engine transcribe` prints for that file and those flags in a cold run

#### Scenario: Models stay loaded

- WHEN the loop gets two English files in a row
- THEN `loading the speech model` is emitted for the first request only

#### Scenario: A failed request

- WHEN the loop gets a request for a text file and then one for a WAV
- THEN the first answer is `{"id":…,"ok":false,"error":{"code":"E_BAD_AUDIO",…}}` on stdout
- AND the second request gets `ok: true` with its text

#### Scenario: A malformed line

- WHEN the loop reads a line that is not JSON
- THEN it writes `{"id":0,"ok":false,"error":{"code":"E_INVALID_ARG",…}}` and reads the next line

#### Scenario: Stdin closes

- WHEN the CLI closes the loop's stdin
- THEN the Engine exits 0

> *Technical Note — the flag is hidden, as `say --stdin-loop` (`rust/src/say_loop.rs`, #213), which also puts its errors in the stdout frame. Stderr carries only `progress` and `debug` events, and FluidAudio's own log lines as `warn` events that `warnings` leaves out: no answer depends on them, since stdout and stderr are separate pipes with no order between them. The backend cache wraps `create_timed_backend` in `rust/src/transcribe/mod.rs`; GigaAM and Cohere take their language per request (`rust/src/backend/cohere.rs` `CohereBackend::language`; GigaAM's Core ML `lang` row and portable `Encoder::language_vector`), and GigaAM keys its opened Core ML stages by function and compute units (`rust/src/backend/gigaam.rs`); lang-id keeps its session (`rust/src/lang_id.rs::detect_audio_language`).*
