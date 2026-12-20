# Architecture

A contributor's map of kesha-voice-kit: where code lives, what the boundaries
are, and where to make changes. For what each capability is contracted to *do*,
see the baseline specs under [`openspec/specs/`](../openspec/specs/); for the
**why** behind specific designs, see [`docs/decision-log.md`](decision-log.md).

## Two-process model

Kesha is two programs:

- **`kesha` CLI** — a thin Bun/TypeScript wrapper (`src/`). Parses commands,
  formats stdout/stderr, downloads pinned assets *only* when explicitly asked,
  and owns the local cache, support bundles, and Stats.
- **`kesha-engine`** — a standalone Rust binary (`rust/`). Does all inference
  (ASR, TTS, language detection, VAD, diarization). No cloud calls, no Python,
  no ffmpeg.

The CLI **spawns the engine as a subprocess** — it is never linked in-process.
TypeScript runs directly under Bun (no build step); the engine is a precompiled
binary downloaded from GitHub Releases during `kesha install`. One version,
`package.json#version`, names both; a published CLI carries the engine it installs
as `package.json#kesha.engine`, injected at publish. That pin is what every unattended
path resolves; `kesha install --engine-version <version>` installs one named
release instead, for that invocation only ([CONTRIBUTING.md](../CONTRIBUTING.md)).
Every downloaded engine and sidecar is checked against a SHA-256 before it is made
executable, and deleted on a mismatch: the pinned release against the injected pin,
never the network; any other release, and every release in a source checkout, against
its own `SHA256SUMS`, which a release without one fails outright rather than installing
unverified. A cached engine and its sidecars are re-hashed against the pin on every
`kesha install`, unless `KESHA_ENGINE_BIN` names the user's own build. On macOS the
installer re-signs each verified download with `codesign`, which changes its bytes, so it
writes `<file>.signed-sha256` beside it (the pin and the hash after signing), and a cached
file that matches that pair also passes.

## Runtime data flow

```text
Users / agents
  shell | scripts | OpenClaw | Hermes | Raycast | @drakulavich/kesha-voice-kit/core
        |
        v
+------------------------------- Kesha CLI -------------------------------+
| Bun + TypeScript wrapper                                                |
| - parses commands and formats stdout/stderr                             |
| - installs pinned engine/model assets only when explicitly requested    |
| - keeps cache, support bundles, and local Stats in the CLI              |
+-----------------------------------+-------------------------------------+
                                   |
                                   | spawns one local process
                                   v
+----------------------------- kesha-engine ------------------------------+
| Rust binary, no cloud calls, no Python, no ffmpeg                       |
|                                                                         |
|  Audio input                 Text input                  Diagnostics    |
|  WAV/MP3/OGG/FLAC/AAC/M4A   plain text / SSML           status/support  |
|       |                           |                           |         |
|       v                           v                           v         |
|  Symphonia decode            TTS preprocessing           runtime probes |
|       |                           |                                     |
|       +--> optional VAD           +--> voice routing                    |
|       |    + diarization          |    Kokoro / GigaEdge / macOS voices |
|       |                           |                                     |
|       +--> audio lang ID          +--> speech synthesis                 |
|       |    SpeechBrain ONNX                                             |
|       |                                                                 |
|       +--> ASR backend                                                  |
|            CoreML on Apple Silicon                                      |
|            ONNX Runtime on Linux/Windows/fallback                       |
+-----------------------------------+-------------------------------------+
                                   |
                                   v
                         transcript | JSON/TOON | WAV | local diagnostics
```

Cache boundary: `kesha install` and opt-in feature installs populate the local
cache; ordinary transcription and speech commands fail fast if required assets
are missing.

Concurrent installs: runs sharing one engine directory serialise on a
`<engine-binary>.lock` directory, and a second run waits for the first instead
of downloading over it ([#997](https://github.com/drakulavich/kesha-voice-kit/issues/997)).
Where that lock cannot be created or cleared — a read-only Nix store, foreign
permissions — the install runs unserialised rather than failing an install that
would otherwise work; what keeps the result honest either way is the check
before the success line, which asks both the version marker *and* the installed
binary (`kesha-engine --version`) whether they are the requested release and
fails with `E_INSTALL_RACE` if not. That promise holds for the moment the
success line prints: once the lock is released, another install may replace the
engine, so concurrent jobs that must pin a version want private state
(`KESHA_HOME`, or just a private cache via `KESHA_CACHE_DIR` / `KESHA_ENGINE_BIN`).

The wait itself is bounded, and giving up on it is `E_INSTALL_RACE` too — the
same code for the same situation: another install holds this cache, nothing was
written, and re-running once it is quiet is the fix
([#1018](https://github.com/drakulavich/kesha-voice-kit/issues/1018)).
`KESHA_INSTALL_LOCK_WAIT_SECS` sets that ceiling in seconds, for a job that
would rather fail than sit behind a holder it cannot outlast. Unset, it is 6 h,
the slowest legitimate install (a cold 2.4 GB bundle on a thin link). A value
that is not a positive number is rejected with `E_INVALID_ARG` rather than read
as "do not wait".

Lowering it trades away the self-healing retry. A wait that runs out at the
default has by then outlived the lock's own staleness ceiling, so a single retry
takes the lock over. A short wait can expire against a lock that is still fresh,
and a caller that retries on `E_INSTALL_RACE` will keep timing out until the
holder finishes.

## Models

| Model | Task | Size | Source |
|---|---|---|---|
| Parakeet TDT 0.6B Ultra (ONNX), NVIDIA Parakeet TDT 0.6B v3 (CoreML) | Speech-to-text | ~0.7 GB ONNX (int8), ~0.6 GB CoreML | [Ultra](https://huggingface.co/moondream/parakeet-ultra), [v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) |
| SpeechBrain ECAPA-TDNN | Audio language detection | ~86MB | [HuggingFace](https://huggingface.co/speechbrain/lang-id-voxlingua107-ecapa) |
| Apple NLLanguageRecognizer | Text language detection (macOS) | built-in | macOS system framework |
| tinyld | Text language detection (elsewhere) | bundled | [tinyld](https://github.com/komodojp/tinyld), called from `src/language-routing.ts` |
| Cohere Transcribe 2.0 Nano (opt-in, darwin-arm64) | Speech-to-text for Arabic, Chinese, Japanese, Korean, Vietnamese (`kesha install --cohere`) | ~530 MB | [FluidInference Core ML](https://huggingface.co/FluidInference/cohere-transcribe-2.0-nano-coreml) |
| GigaAM Multilingual v2 (opt-in) | Speech-to-text for Russian and eleven more languages (`kesha install --gigaam`) | ~804 MB ONNX, ~786 MB on darwin-arm64 | [int8 ONNX](https://huggingface.co/drakulavich/gigaam-multilingual-v2-onnx); on darwin-arm64 the encoder is [int8 Core ML](https://huggingface.co/drakulavich/gigaam-multilingual-v2-coreml) |
| Silero VAD v5 (opt-in) | Voice activity detection | ~2.3MB | [snakers4/silero-vad](https://github.com/snakers4/silero-vad) |
| Kokoro-82M / GigaEdge (opt-in) | Text-to-speech | English by default; size differs per platform — preview: `kesha install --plan` | [FluidAudio Kokoro](https://github.com/FluidInference/FluidAudio) on darwin-arm64 (staged into FluidAudio's cache by `kesha install --tts`, hash-verified like every other pin since [#856](https://github.com/drakulavich/kesha-voice-kit/pull/856)); ONNX Kokoro elsewhere · [GigaEdge](https://huggingface.co/ai-sage/GigaEdge-Models) |

All models run through `kesha-engine` — a Rust binary using
[FluidAudio](https://github.com/FluidInference/FluidAudio) (CoreML) on Apple
Silicon and [ort](https://github.com/pykeio/ort) (ONNX Runtime) on other
platforms. Audio decoding via
[symphonia](https://github.com/pdeljanov/Symphonia) — WAV, MP3, OGG/Opus, FLAC,
AAC, M4A. No ffmpeg.

## Repository map

```
src/                  Bun/TS CLI + library
  cli.ts              argument parsing, --format/--json/--toon, top-level flags
  cli/                subcommands: install, init, logs, doctor, completions, dispatch
  engine.ts           engine subprocess wrapper + getDescribe/getEngineCapabilities
  engine/describe.ts  describe-document schema, argv validation (validateArgv)
  engine/events.ts    protocol-4 stderr event parsing (readEvents), KeshaError
  engine-install.ts   engine binary download (verified against the injected pin)
  transcribe.ts      thin forwarder to `kesha-engine transcribe`
  synth.ts           thin forwarder to `kesha-engine say`
  voice-routing.ts   the Engine's default voice id (routing is `rust/src/tts/voices.rs::route_voice`)
  lib.ts             public API exported at @drakulavich/kesha-voice-kit/core
  *.ts               doctor, support-bundle, stats, diagnostic-log, paths, ...

rust/src/             kesha-engine (Rust)
  main.rs            entry point; clap commands in cli/args.rs (transcribe, say, detect-lang,
                     detect-text-lang, install, record, describe, models), handlers in cli/*.rs
  capabilities.rs    feature-flag table read by `describe`
  models/            HF download + cache + SHA-256 pins — manifest.rs (tables), paths.rs
                     (cache dirs), download.rs (retry/verify), staging.rs (ANE bundles),
                     progress.rs (download progress events)
  audio.rs           symphonia decode + rubato resample to 16kHz mono f32
  lang_id.rs         SpeechBrain ONNX audio language detection (always built)
  text_lang.rs       macOS NLLanguageRecognizer (macOS only)
  vad.rs             Silero VAD v5
  backend/           ASR backends — onnx.rs, gigaam.rs (both), coreml.rs (coreml: GigaAM's encoder), fluidaudio.rs (coreml), cohere.rs (coreml), mod.rs (trait)
  transcribe/        transcribe pipeline + diarize.rs
  tts/               kokoro.rs (ONNX Kokoro), fluid_kokoro.rs (darwin Kokoro), gigaedge.rs (ru),
                     avspeech.rs (macos), charsiu/ (es/fr/it/pt G2P), g2p, ssml/, en/, ru/

tests/                bun tests — unit/, integration/, fixtures/, helpers/
rust/tests/           nextest integration binaries (tts_e2e, diarize_e2e, ssml_integration, ...)
.github/workflows/    release, ci, security, nightly, nix-build, cache-seed, cache-cleanup,
                      greptile-gate, scorecard
raycast/              Raycast extension (its own package.json)
packaging/            deb/rpm nfpm config
flake.nix             Nix build path (aarch64-darwin, x86_64-linux)
SKILL.md              OpenClaw skill manifest (shipped in the npm package)
```

## CLI ↔ engine boundary

1. A `kesha <cmd>` call is parsed in `src/cli.ts` / `src/cli/dispatch.ts`.
2. Commands that need inference (`transcribe`, `say`, `record`) forward to
   the engine via `src/engine.ts`, which locates the binary
   (`KESHA_ENGINE_BIN` override → installed cache path) and spawns it with
   `Bun.spawn`.
3. The CLI reads the engine's own description and talks to it in protocol-4 events:
   - It reads `kesha-engine describe` once per binary path (cached by path
     + mtime) through `getDescribe` in `src/engine.ts`.
   - Before spawning, it validates the argv of every flag-carrying spawn on the
     parsed path (`transcribe`, `say`, MCP `list_voices`) and of `record` against
     that document with `validateArgv` (`src/engine/describe.ts`).
   - The parsed spawns read stderr as protocol-4 NDJSON events (`readEvents` in
     `src/engine/events.ts`), as do the Kokoro warmup and CLI `say --list-voices`.
   - `recordEngine` and the model-install spawn pipe stderr too. The install keeps
     stdin and stdout inherited; `recordEngine` also pipes stdout and relays it
     byte for byte so a live transcript cannot land inside the open ticker row.
     Their repeating progress repaints one row via `createLiveStatus` and stays
     silent when stderr is redirected or `--quiet` is set.
   - `getEngineCapabilities` is a thin view over the describe document, used by
     `init`, `install` and the install plan. Model install state comes from
     `kesha-engine models --json` (`engineModelStates` in `src/engine.ts`), which
     `status`, `doctor` and `install --plan` read.
   - `detect-lang` and `detect-text-lang` are internal engine spawns, not `kesha`
     subcommands; `transcribe --lang-id` runs audio language ID inside the
     transcribing Engine process.
4. **stdout is the result** (transcript / JSON / WAV bytes); **stderr is
   progress + errors**. This keeps stdout pipe-friendly.
5. **Assets are install-only.** `kesha install` (and opt-in `--tts` / `--vad` /
   `--diarize`) populate the cache; ordinary commands fail fast with an
   actionable hint if an asset is missing — the engine is never auto-downloaded
   on first transcription.

## ASR & TTS backends

**Compile-time feature gating** (`rust/Cargo.toml`): the engine ships in
per-platform variants selected by cargo features: every `build` row of
`release.yml` names one Cargo profile.

- ASR: exactly **one** backend per binary, no runtime fallback —
  `coreml` (FluidAudio / Apple Neural Engine, darwin-arm64) or `onnx`
  (ONNX Runtime, Linux/Windows/fallback). They're mutually exclusive at the
  module level (`backend/mod.rs` trait, `onnx.rs`'s `OnnxBackend`, `fluidaudio.rs`). A `coreml`
  build also holds the opt-in Cohere model (`cohere.rs`, `--asr parakeet|cohere`), and
  both builds the opt-in GigaAM (`gigaam.rs`, picked by language): its encoder
  runs on Core ML (`coreml.rs`; the GPU only for audio over 30 s) in a `coreml` build and on ONNX Runtime
  in an `onnx` one; the rest of GigaAM is ONNX in both.
- `lang_id.rs` always uses ONNX regardless of ASR backend.
- TTS (`tts` feature): with no `--voice`, `tts/voices.rs::route_voice` picks the
  voice id from the stated or detected language; the id is then routed by
  **voice-id prefix** in `tts/voices.rs::resolve_voice`:
  - `en-*` → ONNX Kokoro (`kokoro.rs`), or FluidAudio Kokoro (`fluid_kokoro.rs`) on darwin-arm64 `system_kokoro`;
  - `es-*` `fr-*` `it-*` `pt-*` → ONNX Kokoro with CharsiuG2P (`charsiu/`), or FluidAudio Kokoro on darwin-arm64;
  - `hi-*` `ja-*` `zh-*` → FluidAudio Kokoro, darwin-arm64 only;
  - `ru-*` → GigaEdge (`gigaedge.rs`, text prepared by the C++ in `rust/vendor/gigaedge-text`);
  - `macos-*` → AVSpeech (`avspeech.rs`).

**Sidecars** are resolved at runtime sibling-first (next to the engine binary,
then build-time `$OUT_DIR`): the `say-avspeech` Swift helper (`system_tts`,
darwin) and the native `fluidaudio-rs` CoreML path (`coreml` / `system_diarize`).

## Models: cache + pinning

- Cache lives under `~/.cache/kesha/models/` (override `KESHA_CACHE_DIR`, or
  root every state location at once with `KESHA_HOME`; the full table is in
  [diagnostic-logs.md](diagnostic-logs.md#where-kesha-keeps-its-files)).
- Every model file in `rust/src/models/manifest.rs` carries a pinned **SHA-256**;
  `download_verified` refuses to cache a file whose hash doesn't match. This
  makes `KESHA_MODEL_MIRROR` safe and turns an upstream re-publish into a
  deliberate pin bump (see the `verify-pin-bump` skill).
- Diarization compiles its `.mlpackage` to a stable `.mlmodelc` sidecar warmed
  at `install --diarize`; Apple's e5rt cache is keyed by compiled-bundle
  identity, so a recompile is a cold ~98 s cost (see
  [#444](https://github.com/drakulavich/kesha-voice-kit/issues/444)).

### Where FluidAudio's models live

FluidAudio picks its own directories, historically three of them outside
`KESHA_CACHE_DIR` entirely. On darwin-arm64 the engine now hands it a root of
`<cache>/fluidaudio` instead, and each subsystem appends its own repo folder
underneath: `parakeet-tdt-0.6b-v3/` (ASR), `kokoro-82m-coreml/ANE/` (Kokoro
bundles and the voice packs Kesha pre-stages) and
`fluidaudio-rs/SortformerCompiled/` (compiled diarizer). See
[#688](https://github.com/drakulavich/kesha-voice-kit/issues/688).

**Existing installs do not move.** Each subsystem is resolved independently,
and a legacy directory that already holds a usable bundle keeps being read from
where it is — relocating would make FluidAudio re-download it, roughly 2 GB on
a full install. Only what is absent lands under the cache, so in practice the
new layout applies to fresh installs. The legacy directories are found from the home
directory, so they are read even when `KESHA_CACHE_DIR` or `KESHA_HOME` points elsewhere. Nothing is ever moved or deleted; the two
layouts simply coexist, and `kesha doctor` prints whichever is in play.

Four leftovers inside the Kesha cache are the exception. Before it
downloads `Encoder_v2.mlmodelc`, `kesha install` removes the 6-bit `Encoder.mlmodelc`
that engines before v2.10 loaded; in the legacy directory it stays, and `kesha status --disk` names it.

On ONNX builds `kesha install` downloads the int8 encoder, then deletes the fp32 weights
(`encoder-model.onnx.data`, 2.4 GB) that v2.10 and earlier loaded.

`kesha install --tts ru` deletes `models/vosk-ru`, the 937 MB of the Russian voice of v2.10 and earlier,
before it downloads the new one.

The fourth is the compiled diarizer. fluidaudio-rs names each compilation
after a hash of the `.mlpackage` path, size and newest mtime, so every
re-download or new cache path adds another ~245 MB copy (#1473 S5-6).
`kesha install --diarize` computes the name of the copy the installed package
maps to and, after its warm-up, removes the others; when that copy is absent it
removes nothing. `kesha doctor` and `kesha status --disk` show what the stale
copies take.

The one case that needs saying out loud is a legacy ASR bundle that exists but
no longer satisfies its probe — a fetch that died half-way, or a pin bump that
changed the required model set. The engine then reads from the cache instead and
prints one stderr line naming the abandoned directory, because otherwise ~461 MB
sits in Application Support with nothing pointing at it. It still deletes
nothing; a complete legacy bundle and a machine that never had one both stay
silent.

Two directories stay outside the cache regardless, both upstream constraints
rather than choices:

| Path | Why |
|---|---|
| `~/Library/Application Support/FluidAudio/Models/silero-vad` | The bridge accepts a root for ASR, Kokoro and the compiled diarizer only; VAD and the offline diarizer are not plumbed yet. ~1 MB. |
| `~/.cache/fluidaudio/Models/kokoro` | Kokoro's G2P assets. `KokoroAneManager` passes `nil` for these deliberately — `G2PModel.shared` is a singleton pinned to this path, so honouring a custom directory would download to a path it cannot read. ~12 MB to download, ~25 MB on disk. |

`kesha uninstall` removes the Model cache, those two, the subsystem directories
a pre-#688 install left in `~/Library/Application Support/FluidAudio`,
`~/.cache/fluidaudio` and `~/Library/Application Support/fluidaudio-rs`, and
the logs, Stats DB and MCP audio. It shows the plan first and keeps, by name,
anything in those places that Kesha did not create; the CLI package stays for
its package manager to remove.

## Build, test & release

- **TS tests:** `tests/unit/` + `tests/integration/`, run with `bun test` /
  `just test`.
- **Rust tests:** `cargo nextest run --features tts` / `just rust-test`; nextest
  integration binaries live in `rust/tests/`. Never plain `cargo test` (CI uses
  nextest) except `cargo test --doc` and the pin bump's `cargo test models::manifest`.
- **CI:** `ci.yml` (TS and Rust gates, type check, integration, packaging),
  `main.yml` (the lanes that run on main only), `security.yml` (cargo-deny + bun audit + plugin scan), `nightly.yml` (canaries
  and maintenance), `nix-build.yml`, `cache-seed.yml`, `cache-cleanup.yml`.
- **Releases:** one version names the CLI and the Engine; `release.yml` builds,
  smokes and publishes every channel. The procedure is the `release` skill;
  where each install path comes from is [distribution](distribution.md).
- **Nix:** `flake.nix` builds the engine + CLI on `aarch64-darwin` /
  `x86_64-linux`; not a CI gate.

## Integration surfaces

- **OpenClaw:** `SKILL.md` (shipped in the npm package) documents the
  `tools.media.models` CLI route and TTS provider config;
  `openclaw.plugin.json` + `openclaw-plugin.cjs` register the plugin.
- **Raycast:** the `raycast/` extension (its own package, own lockfile).
- **Programmatic API:** `@drakulavich/kesha-voice-kit/core` (`src/lib.ts`)
  exports `transcribe`, `say`, `install`, `capabilities` and `toToon`, and
  rejects only with `KeshaError` ([api.md](api.md)).

## Where to change X

| If you're changing… | Touch | Verify with |
|---|---|---|
| A CLI flag / output format | `src/cli.ts`, `src/cli/*`, `src/format.ts` | `bun test && bun check` |
| ASR pipeline | `rust/src/backend/`, `rust/src/transcribe/` | `just rust-test` + `cargo check --features coreml --no-default-features` |
| A TTS voice/engine | `rust/src/tts/` | `just rust-test`; `cargo nextest run --features tts tts_` |
| A model version/pin | `rust/src/models/manifest.rs` | `verify-pin-bump` skill; `cargo test models::manifest` |
| Shell completions / manpage | regenerate, don't hand-edit | `bun run generate:shell-artifacts` |
| A GitHub workflow | `.github/workflows/*` | `bun run check:workflows` + `actionlint` |
| The OpenClaw skill | `SKILL.md` | cross-check against live `kesha <cmd> --help` |

When in doubt, [CLAUDE.md](../CLAUDE.md) lists the traps in this codebase that
no check catches yet.
