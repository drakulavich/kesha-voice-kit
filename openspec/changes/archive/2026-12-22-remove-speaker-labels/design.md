## Data

Nothing is added. On disk an install that had speaker labels loses `models/diarize` (245 MB, the sum of the four files in `model-plan.json`) and the compiled copies beside it. In the output a Segment loses the optional `speaker` number. In the describe document `transcribe.speakers`, `install.diarize`, one feature and one Error code go.

## Decisions

**D1. The CLI's own unknown-option error, with a tail that says what was removed.** `--speakers` and `--diarize` leave the option tables, so `src/cli/options.ts` refuses them before any file is opened: `E_INVALID_ARG`, exit 2. Where a misspelt option gets `(did you mean …?)`, these two get `(speaker labels were removed in 2.13.0)`. The check does not look at the command, so `kesha say --speakers` says the same.
Rejected: the bare `unknown option --speakers`, which reads like a typo in a script that worked yesterday; and `--speakers` kept as a declared option that always fails, which would stay in `--help`, the completions and the man page.
The Engine has no text of its own: clap refuses the flag with `E_INVALID_ARG`, exit 2. The Core API has none either: `speakers` and `diarize` become type errors, and like any other key it does not know they are ignored at run time.

**D2. The next `kesha install` that runs an Engine of 2.13.0 or newer deletes the old model, whatever it was asked to install.** `--plan` deletes nothing, and `--engine-version 2.12.0` runs an Engine without the step. It does so after the required models are in place, as it already does for the fp32 weights (#1767), and prints the freed size as for the Vosk voice (#1763). Two directories, both in the Model cache: `models/diarize` and `fluidaudio/fluidaudio-rs/SortformerCompiled`. The step runs in every build, so the ordinary Rust lane tests it; where the directories do not exist it does nothing.
Versions before #688 compiled to `~/Library/Application Support/fluidaudio-rs/SortformerCompiled`. An install leaves that one alone, since it is outside the cache the install works on and another cache's Engine may still read it; `kesha status --disk` lists it as not read, as it does the older Parakeet and G2P copies, and `kesha uninstall` keeps removing it.
Rejected: only a line in the changelog, which leaves at least 245 MB that no command names any more; and removal by `kesha uninstall` alone, which nobody runs to go on using Kesha.

**D3. The protocol stays 4 and `MIN_ENGINE_VERSION` stays 1.26.0.** `protocolVersion` is an equality gate (engine-contract, "The protocol version is a gate, not a label"): a bump makes every older CLI refuse the new Engine and the new CLI refuse every older Engine, for a flag most runs never pass. What an Engine accepts is what `describe` lists, and 2.11.0 dropped `tts.ru_acronym_expansion` and renamed an engine in that document under protocol 4 (#1763).

| Pair | What happens |
|---|---|
| CLI 2.12, Engine 2.13 | everything works but `--json --speakers`: `E_INVALID_ARG`, `kesha-engine transcribe does not accept --speakers`; and `install --diarize`: on Apple Silicon `E_INVALID_ARG`, `The installed engine was built without the system_diarize feature`, elsewhere `E_UNSUPPORTED_PLATFORM` as today |
| CLI 2.13, Engine 2.12 | the CLI never sends the flags; `describe` lists a feature nothing reads |

Rejected: protocol 5.

**D4. What shares code with speaker labels and stays.**
- VAD: `--speakers` only forced it on and turned off window packing. `transcribe_via_vad` loses that parameter and always packs, as every other run does today.
- `StdoutShield` and `with_silenced_stdout_oneshot` in `rust/src/fluid_stdout.rs`: `record --live` and Kokoro use them. The stderr relay in `rust/src/fluid_stderr.rs`: language detection uses it.
- The names `kesha-diarize` and `kesha-diarize-darwin-arm64` in `src/engine-install.ts::RETIRED_SIDECAR_FILENAMES`: an install still removes these executables of older versions.
- `fluidaudio-rs`: ASR, Kokoro and live recording use it, so no dependency goes.

## Examples

| Input | Expected |
|---|---|
| `kesha --json --speakers call.ogg` | stderr is `error [E_INVALID_ARG]: unknown option --speakers (speaker labels were removed in 2.13.0)`; stdout empty; exit 2; no Engine |
| `kesha --speakers` with no file | the same |
| `kesha install --diarize`, `kesha init --yes --diarize`, on any platform | the same with `--diarize`; nothing is downloaded |
| `kesha --speaker call.ogg` | `unknown option --speaker`, no word about speaker labels: only the exact names are removed options |
| `kesha install` with `models/diarize` and a compiled copy in the cache | both are gone, one `Removed the unused speaker-label model, freed <n> MB.` line each; exit 0 |
| `kesha install` without them | no such line |
| `kesha install`, `models/diarize` cannot be deleted | a warning `could not remove the unused <path>: <reason>`; exit 0 |
| `kesha install` whose download of a required model fails | exit 1; the old model is still there |
| `kesha install --plan` | the old model is still there |
| `kesha status --disk` with the Application Support copy | lists `Speaker labels, compiled model (not read)` |
| `kesha uninstall` with only that copy | the plan lists it; it is removed |
| Russian speech with GigaAM installed, `--json --timestamps` | GigaAM, as today; Segments have no `speaker` |
| `kesha-engine describe` | no `speakers`, `diarize`, `transcribe.diarize` or `E_DIARIZE_TIMEOUT`; `protocolVersion` 4 |
