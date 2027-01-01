# Decision log

Why Kesha Voice Kit is built the way it is. Each entry records a decision that
shaped the architecture, the models, or the toolchain — including the ones we
reversed, since the pivots are as informative as the choices that stuck.

Format per entry: **Decision**, **Context**, **Rationale**, **Status** (with the
issue/PR that drove it). Newest concerns first within each section.

---

## Architecture

### Thin Bun/TS CLI over a standalone Rust engine
- **Decision:** `kesha` is a Bun/TypeScript CLI that shells out to a single Rust
  binary (`kesha-engine`) as a subprocess, rather than linking native code in-process.
- **Rationale:** keeps the CLI install fast and dependency-light (no native build at
  `npm`/`bun add` time); the heavy ML work lives in a self-contained binary downloaded
  from GitHub Releases. Before 2.0.0 they were versioned independently; since 2.0.0
  `package.json#version` names both the CLI and engine, and one stable tag releases both.
- **Status:** active (the subprocess boundary); independent versioning is superseded by 2.0.0.

### Engine and models are never auto-downloaded
- **Decision:** `kesha install` downloads the engine/models explicitly; nothing is
  fetched on first transcription/synthesis. Missing assets produce an actionable error.
- **Rationale:** avoid surprising multi-GB downloads triggered by an innocent-looking
  command. Predictability over convenience.
- **Status:** active (hard rule).

### Bun-only CLI runtime, no build step
- **Decision:** the CLI uses Bun-native APIs (`Bun.spawn`, `Bun.file`, …) and runs
  TypeScript directly — no transpile/bundle step.
- **Rationale:** simplest possible dev loop and distribution; the engine binary is the
  only compiled artifact.
- **Status:** active.

## Speech-to-text (ASR)

### Dual compile-time backend: CoreML (Apple Silicon) / ONNX (everywhere else)
- **Decision:** exactly one ASR runtime is compiled per binary — CoreML via
  `fluidaudio-rs` (Apple Neural Engine) on `darwin-arm64`, ONNX via `ort` on
  Linux/Windows/fallback. No runtime fallback between them.
- **Rationale:** the ANE path is dramatically faster on Macs; ONNX is the portable
  baseline. Selecting at compile time keeps each binary lean and avoids shipping two
  inference stacks in one artifact.
- **Status:** active.

### ASR model: NVIDIA Parakeet TDT 0.6B v3
- **Decision:** use Parakeet TDT 0.6B (the `istupakov/parakeet-tdt-0.6b-v3-onnx`
  export for the ONNX path) as the transcription model.
- **Rationale:** ~19× faster than Whisper on Apple Silicon at competitive accuracy,
  multilingual, and available as a clean ONNX export. Language detection (SpeechBrain
  ECAPA-TDNN) always runs through ONNX regardless of the ASR backend.
- **Status:** active on CoreML. ONNX builds moved to Parakeet TDT Ultra, a post-trained v3
  ([#1705](https://github.com/drakulavich/kesha-voice-kit/issues/1705)).

### ONNX Runtime stays the engine for Linux and Windows
- **Decision:** two ASR engines, CoreML on Apple Silicon and ONNX Runtime everywhere else;
  audio.cpp (ggml) does not replace ONNX Runtime.
- **Context:** on 2026-12-19 both ran Parakeet Ultra in CI on FLEURS ru and en, 2 threads each.
- **Rationale:** at equal precision audio.cpp was no more accurate and 4% faster in fp32, slower in
  8-bit, and took 1.5 to 2.5 times the memory. ONNX Runtime also runs language detection, VAD and
  Kokoro, so audio.cpp would be a second runtime, not a replacement. On a Mac, GigaAM on audio.cpp's Metal build took a
  median 0.60 s per FLEURS clip (60 clips, another model running); kesha's own Core ML path takes 0.24 s
  on a 3 s clip on the same M5 Max (2026-12-20). The two were not measured on the same clips.
- **Status:** active, confirmed 2026-12-21 ([#1767](https://github.com/drakulavich/kesha-voice-kit/issues/1767)).

### ONNX Runtime 1.32 on Linux and Windows before `ort` ships it
- **Decision:** x86_64 Linux and Windows link our copy of the static ONNX Runtime 1.32.0 that `ort`'s author built;
  `rust/ci/onnxruntime.py` checks its hash and points cargo at it. A build without it fails. macOS keeps 1.31 from `ort`.
- **Context:** `ort` 2.0.0-rc.15 downloads 1.31, which on some AMX machines silently returns wrong numbers for signed
  weights, so the faster encoder of [#1907](https://github.com/drakulavich/kesha-voice-kit/issues/1907) cannot ship on it.
- **Rationale:** with this build every text matched 1.31, 20 fixtures and 178 FLEURS clips, and nothing was slower.
- **Alternatives:** waiting for an `ort` release with 1.32; the build of onnxruntime-libs, which changed 2 of 20 texts and was
  30% slower on a long file.
- **Status:** active until an `ort` release has ONNX Runtime 1.32; then the script goes and `Cargo.toml` takes that release
  ([#1909](https://github.com/drakulavich/kesha-voice-kit/issues/1909)).

### GigaAM next to Parakeet for Russian and eleven more languages
- **Decision:** `kesha install --gigaam` adds GigaAM Multilingual v2 (int8 ONNX, 804 MB) as a second speech
  model on Linux and Windows. The language picks the model. Speech is cut at every
  pause longer than 1 s, and audio over 30 s always goes through VAD ([#2041](https://github.com/drakulavich/kesha-voice-kit/issues/2041)).
- **Context:** on FLEURS ru GigaAM makes 3.12% word errors against Parakeet's 4.74%, both int8, and it has 11 languages
  Parakeet lacks.
- **Alternatives:** replacing Parakeet: GigaAM lacks 15 of its languages, Ukrainian among them, and is 9% worse
  on English. The same ONNX files on a Mac: they would run on the CPU until a Core ML build replaces them.
- **Status:** active ([#1762](https://github.com/drakulavich/kesha-voice-kit/issues/1762)).

### The ONNX encoder is int8, with signed 7-bit weights and 29 convolutions in fp32
- **Decision:** ship one Parakeet Ultra encoder of 655 MB for every x86-64 processor. Its `MatMul` weights are
  signed and stay between −64 and 64, its quantized convolutions stay unsigned 8-bit, and the depthwise and
  input convolutions and the decoder stay fp32. It needs ONNX Runtime 1.32 or later.
- **Context:** since version 1.25 ONNX Runtime runs unsigned weights on a slower kernel
  ([onnxruntime#34035](https://github.com/microsoft/onnxruntime/issues/34035)). On 2026-12-28 and 2026-12-29 the
  old and the new encoder ran in turn on 12 GitHub runners each day.
- **Rationale:** a 10 s request to `kesha serve` is 1.3 to 3.7 times faster on processors with VNNI and about
  1.15 times without. Word error rates on FLEURS `ru_ru` and `en_us` moved by −0.07 to +0.08 points, and no text was empty.
  In the 20 benchmark fixtures `Шенгенская` lost its capital letter, and without VNNI two Russian words got worse
  (`станет` → `останется`, `энтомологами` → `ентомологами`), as many errors as processors with VNNI made before;
  both were accepted ([acceptance run](https://github.com/drakulavich/kesha-voice-kit/issues/1907#issuecomment-8178581008)).
- **Alternatives:** signed weights of the full 8 bits: their sums overflow without VNNI, and 20 of 20 texts were
  empty on an EPYC 7763. A second file for processors with VNNI: 1310 MB on disk. Changing the weights in memory:
  0.6 to 1.2 s more at each start and a peak of 1965 MB instead of 1150. ONNX Runtime 1.31: on some virtual
  machines with AMX it silently returns wrong numbers for signed weights
  ([onnxruntime#33247](https://github.com/microsoft/onnxruntime/issues/33247)).
- **Status:** active ([#1907](https://github.com/drakulavich/kesha-voice-kit/issues/1907)); replaces the unsigned
  weights of [#1767](https://github.com/drakulavich/kesha-voice-kit/issues/1767), which has the comparison with fp32.

### The ONNX encoder ships already optimised, its weights in a second file
- **Decision:** `ASR_FILES` has that int8 encoder after ONNX Runtime's level 2 graph optimisations, as a 1 MB graph and
  654 MB of weights. The Engine loads it with graph optimisation off.
- **Context:** ONNX Runtime repeated the optimisation at every start. On 4-core Linux runners the encoder now loads in
  0.57 to 0.64 s instead of 1.39 to 1.81 s, on Windows in 0.70 to 0.90 s instead of 1.51 to 1.76 s. Peak memory on Linux
  falls from 1180 to 760 MB.
- **Rationale:** word error rates on FLEURS `ru_ru` and `en_us` moved by −0.028 to +0.014 points, with AVX-512 and without, and no
  text was empty ([measurements](https://github.com/drakulavich/kesha-voice-kit/issues/1976#issuecomment-8212920424)).
- **Alternatives:** one file with the weights inside gives the same output but loads in 1.0 to 1.4 s on Linux, since the weights are
  read instead of mapped. Level 3 depends on the processor: a file made with it gave wrong text without an error on another one.
  A copy saved on the user's machine: 1.19 GB more on disk
  ([#1908](https://github.com/drakulavich/kesha-voice-kit/issues/1908#issuecomment-8191831926)).
- **Status:** active ([#1976](https://github.com/drakulavich/kesha-voice-kit/issues/1976)).

### Russian accuracy on FLEURS (ONNX, Linux x64)

Measured in GitHub Actions on `ubuntu-latest` with a source-built portable engine, ONNX fp32, December 2026 ([#1705](https://github.com/drakulavich/kesha-voice-kit/issues/1705)). Sets: FLEURS `ru_ru` test (775 clips, 15 098 reference words) and the ten English TTS clips of `tests/fixtures/benchmark-en`. WER is word-level after lowercasing, `ё` → `е` and stripping everything but letters and digits.

#### Decoder: beam search against greedy (Parakeet TDT v3)

| Set | Beam search, width 4 | Greedy, as NeMo and onnx-asr |
| --- | --- | --- |
| fleurs-ru | 6.8% | **5.5%** |
| fixtures-en | 1.3% | **0.0%** |

The beam scored hypotheses by raw logits and advanced the decoder state on blanks; greedy decoding replaced it ([#1741](https://github.com/drakulavich/kesha-voice-kit/issues/1741)). Runs: [beam](https://github.com/drakulavich/kesha-voice-kit/actions/runs/50256659591), [greedy](https://github.com/drakulavich/kesha-voice-kit/actions/runs/50270468327).

#### `<unk>` in transcripts

Fluid Speech Pro writes `<unk>` where a reference has a quote mark: 290 times on FLEURS ru against once for Parakeet v3. Counted as words they took Pro's FLEURS WER from 4.7% to 6.6%. Transcripts now drop `<unk>` ([#1742](https://github.com/drakulavich/kesha-voice-kit/issues/1742)).

#### Three models on the fixed decoder

| Set | Parakeet TDT v3 | Fluid Speech Pro | Parakeet TDT Ultra |
| --- | --- | --- | --- |
| fleurs-ru | 5.5% | 4.7% | **4.6%** |
| fixtures-en | 0.0% | 0.0% | 1.3% |
| Ukrainian letters `і ї є ґ`, fleurs-ru | 1 | 15 | 0 |
| s/clip, fleurs-ru | 4.43 | 4.69 | **4.02** |

Weights: Pro `FluidVoice-Labs/fluid-speech-pro-onnx@fa588e9`, Ultra `Masterx/parakeet-tdt-0.6b-ultra-onnx@99b09f0`; both use Parakeet v3's `vocab.txt` and preprocessor. Ultra's English 1.3% is one normalisation (`3 p.m.` → `3 pm`). The switch rule of [#1705](https://github.com/drakulavich/kesha-voice-kit/issues/1705): a model replaces Parakeet v3 when, on the engine it ships on, its FLEURS ru WER is at least 10% lower, it adds no Ukrainian letters on FLEURS, and a pass over the clips where the two differ finds no class of error Parakeet does not make. Ultra passes on ONNX (−16.8%, 0 letters against 1) and is the ONNX default; Pro adds 15 Ukrainian letters. [Run](https://github.com/drakulavich/kesha-voice-kit/actions/runs/50296561752).

#### The int8 encoder (Parakeet TDT Ultra)

FLEURS `ru_ru` (775 clips) and `en_us` (647 clips), 2 threads, same runners for both encoders ([#1767](https://github.com/drakulavich/kesha-voice-kit/issues/1767), [run](https://github.com/drakulavich/kesha-voice-kit/actions/runs/50474458494)):

| | fp32 | int8 |
| --- | --- | --- |
| Model size | 2.55 GB | **0.73 GB** |
| WER, fleurs-ru | **4.59%** | 4.74% |
| WER, fleurs-en | **4.84%** | 4.92% |
| Clips with Ukrainian letters, fleurs-ru | 0 | 1 |
| s/clip, fleurs-ru | 3.67 | **2.52** |
| Peak memory, fleurs-ru | 2552 MB | **1118 MB** |

On CPUs without VNNI ([run](https://github.com/drakulavich/kesha-voice-kit/actions/runs/50478233387), 273 Russian clips) the int8 encoder scores 5.38% against 5.27%, with no empty transcripts. This is the encoder with unsigned weights; [#1907](https://github.com/drakulavich/kesha-voice-kit/issues/1907) replaces it with signed 7-bit ones.

#### macOS: the CoreML encoder build (Parakeet TDT v3)

Same sets through kesha's CoreML path (FluidAudio 0.18.7) on an Apple Silicon Mac, only the v3 encoder build changed:

| Set | ONNX fp32 (above) | CoreML, 6-bit `Encoder.mlmodelc` | CoreML, int8 `Encoder_v2.mlmodelc` |
| --- | --- | --- | --- |
| fleurs-ru | 5.5% | 6.1% | **5.5%** |
| Ukrainian letters, fleurs-ru | 1 | 0 | 1 |
| s/clip, fleurs-ru | — | 0.34 | 0.35 |

The int8 build reproduces the ONNX numbers on every set; the 6-bit build drifts both ways and costs 0.6 points on FLEURS. Clips longer than the 15 s CoreML window are not the cause: the 6-bit gap is already there on clips that fit one window (5.8% against 5.3%). kesha loads the int8 build ([#1705](https://github.com/drakulavich/kesha-voice-kit/issues/1705#issuecomment-7844010901)).

### Russian accuracy on spontaneous speech (CoreML, macOS)

Common Voice Spontaneous Speech 6.0, Russian: the 483 clips with a split (268 `test`, 215 `dev`, 19 speakers), people answering a prompt in their own words. Run on an Apple M5 Max through kesha's CoreML path, one engine build, December 2026 ([#1765](https://github.com/drakulavich/kesha-voice-kit/issues/1765#issuecomment-7916890333)). WER is scored as above, after dropping bracketed tags such as `[dramatic pause]` from the references. The licence forbids re-hosting the set, so no clip or transcript is in the repository.

| | GigaAM | Parakeet v3, int8 | Parakeet Ultra |
| --- | --- | --- | --- |
| WER, 483 clips | **6.54%** | 9.41% | 9.25% |
| WER, 268 `test` clips | **6.93%** | 10.25% | 9.77% |
| WER, clips ≤ 15 s / > 15 s | **5.90%** / **6.64%** | 8.00% / 9.65% | 8.44% / 9.39% |
| Speakers where Ultra beats v3 int8 | | | 6 of 19 |
| Clips with 5+ reference words deleted in a row | 9 | **0** | 1 |

Macs stay on Parakeet v3 int8. The switch rule fixed before the run asked Ultra to beat v3 int8 for more than half of the speakers, with no more empty transcripts (none for any model) and no more dropped stretches. Ultra fails the speaker count and the dropped stretches. With the optional `kesha install --gigaam` download, Russian keeps routing to GigaAM, the most accurate of the three here; see the [routing rules and exceptions](languages.md#russian-and-eleven-more-languages). Its dropped stretches, 8 of them on clips over 15 s, are [#1828](https://github.com/drakulavich/kesha-voice-kit/issues/1828).

### Raycast's transcription timeout
- **Decision:** 60 s, plus 2 s for each second of the recording.
- **Measured:** April 2026, ten clips of 3-10 s on an Apple M2 with ONNX on CPU, one `kesha` process a file: 1.7-2.1 s a warm clip (real-time factor about 0.3-0.7) and about 7 s more on the first, cold one. `raycast/src/lib/dictation-config.ts` derives its floor and per-second allowance from these.

## Text-to-speech (TTS)

### Two engines selected by voice-id prefix
- **Decision:** `en-*` → Kokoro-82M (24 kHz), `ru-*` → GigaEdge (24 kHz).
- **Rationale:** best-in-class small models per language. Prefix routing keeps the
  selection explicit and testable.
- **Status:** active ([#1763] GigaEdge, which replaced Vosk-TTS from [#214]). The third
  engine, the macOS system voices ([#141]), was removed in [#1863]: Kesha is the voice of
  an agent, and that voice is one of its own neural ones.

### Russian voice: Vosk → GigaEdge
- **Decision:** Russian speaks with Sber's GigaEdge TTS. Its C++ text preparation is
  vendored at a pinned commit (`rust/vendor/gigaedge-text`) and compiled into the engine;
  its ONNX graphs run through the ONNX Runtime the engine already links. The `ru-vosk-*`
  names are not mapped to the new ones: they fail with an error that lists them.
- **Context:** Vosk garbled Latin words and refused sentences with more Latin letters than
  Cyrillic ones ([#1759]), and took 33 s for 12 s of speech ([#1758]). GigaEdge is
  280 MB instead of 937 MB and speaks 7–10 s in 1.2–1.7 s on an M2 Mac, load included.
- **Alternatives:** audio.cpp runs the same model, but brings a second inference runtime; as
  a replacement for ONNX Runtime it gave no real speed gain at 1.5 to 2.5 times the memory
  ([#1767]). A Rust port of the text code means 10,900 lines to port again at every vendor
  update. The SDK's own CMake build brings its ONNX Runtime setup and unrelated modules.
- **Cost:** the engine build compiles C++20 on every platform.
- **Voice:** `ru-giga-m01` is not a vendor voice. It is a third row in the speaker table,
  `1.3 × male − 0.3 × female`, chosen by ear; `ru-giga-f01` is the vendor's.
- **Status:** active ([#1763]).

### Default voices must be male
- **Decision:** every language's default voice is male (`en-am_michael`,
  `ru-giga-m01`), except one deliberate female route, `fr-ff_siwis`. Female voices remain selectable via explicit `--voice`.
- **Rationale:** Kesha (Кеша) is a male name — this is the brand voice. New defaults
  are chosen by ear from the `m_*` set, not alphabetically.
- **Status:** active (hard rule).

### G2P: espeak-ng → CharsiuG2P → embedded misaki-rs / the Russian voice's own code (+ CharsiuG2P for es/fr/it/pt)
- **Decision:** grapheme-to-phoneme uses embedded `misaki-rs` for English ([#207])
  and the Russian voice's own text code for Russian ([#1763]; Vosk-TTS internals before it, [#214]). No system deps.
  The Romance languages go through CharsiuG2P (ONNX ByT5-tiny) on ONNX builds and
  FluidAudio's own G2P on darwin-arm64 `system_kokoro` ([#509]).
- **Context / pivots:** CharsiuG2P ([#123]) replaced espeak-ng, which then came back for
  Russian under Piper ([#210]); [#214] dropped both — by then English had moved to
  `misaki-rs` ([#211]) and Russian to Vosk, leaving CharsiuG2P with no callers. espeak-ng
  turned out to be dynamic-link-only in `espeakng-sys`, which conflicted with the
  static-binary distribution model ([#124]); CharsiuG2P had no such problem and came back
  in [#509] as the only ONNX-buildable G2P for es/fr/it/pt.
- **Rationale:** ship a self-contained binary with no runtime system dependencies; the
  embedded lexicon path is reproducible and matches the Kokoro-trained inventory, and a
  downloaded ~100 MB ONNX pack keeps the Romance languages inside that rule.
- **Status:** active; espeak-ng retired, CharsiuG2P live for es/fr/it/pt only.

### TTS engine pivot: Silero → Piper → (removed)
- **Decision:** the original spec assumed Silero TTS; it was dropped during the M3
  spike because Silero ships PyTorch-only with no public ONNX export. Piper was adopted
  as the interim path and later removed in favor of an engine per voice-id prefix.
- **Rationale / lesson:** verify third-party model formats with a throwaway end-to-end
  spike *before* committing a plan to them — now a standing rule in CLAUDE.md.
- **Status:** superseded by the voice-id prefix split.

### Web-playable output: FLAC over MP3/AAC; OGG/Opus for messengers
- **Decision:** `kesha say --format flac` (pure-Rust `flacenc`) is the lossless,
  browser-universal output added in v1.20; `--format ogg-opus` stays the
  messenger-friendly compressed default ([#223]); WAV remains the raw default.
- **Context:** the website "Hear it" samples needed Safari/iOS playback, which
  OGG/Opus lacks. MP3 was evaluated and rejected (all viable encoders are LGPL
  copyleft); AAC was rejected (active patent-pool exposure + macOS-only sidecar).
- **Rationale:** FLAC is patent-free, plays natively in every modern browser including
  Safari/iOS, and has a permissive pure-Rust encoder — no C dep, no license drama.
- **Status:** active (v1.20).

## Interfaces

### Local MCP server (`kesha mcp`), stdio-only
- **Decision:** a Bun/TS `kesha mcp` subcommand runs a Model Context Protocol server
  over stdio, exposing `transcribe_audio`, `synthesize_speech`, `list_voices`,
  `list_languages` by orchestrating the existing public API. No remote transport in v1.
- **Rationale:** let any MCP client (Claude Desktop/Code, Cursor, OpenClaw) drive
  Kesha locally without re-implementing engine logic or adding a new engine surface
  (kept as a CLI-only change). Synthesized audio is returned as a `kesha-audio://`
  MCP resource, not inline base64, to keep JSON-RPC payloads small.
- **Status:** active ([#473]).

### TOON output for LLM pipelines
- **Decision:** `--toon` emits compact tabular output for piping multi-file results
  into an LLM, alongside `--json`.
- **Rationale:** ~30–60% fewer tokens than JSON while round-tripping to the same
  structured results.
- **Status:** active ([#138]).

## Packaging & supply chain

### Pinned model SHA-256 hashes
- **Decision:** every model file in `rust/src/models/manifest.rs` carries a pinned SHA-256;
  `download_verified` refuses any file whose hash doesn't match.
- **Rationale:** makes `KESHA_MODEL_MIRROR` safe (a compromised mirror can't swap
  weights) and turns an upstream HuggingFace republish into a deliberate, reviewed
  change rather than a silent swap. Never disable verification to "get it working" ([#174]).
- **Status:** active (hard rule).

### Signed, attested releases (Sigstore + SBOM + npm provenance)
- **Decision:** engine release assets ship `SHA256SUMS`, per-asset Sigstore bundles,
  and an SPDX SBOM; npm publishes with provenance attestation via GitHub Actions OIDC
  ([#291]); `cargo-deny` gates licenses/advisories.
- **Rationale:** verifiable supply chain end to end — users (and Homebrew) can confirm
  artifacts were built from this repo at the tagged commit.
- **Status:** active.

### Nix flake as an alternate reproducible build
- **Decision:** a Nix flake builds the engine + wraps the Bun CLI (`aarch64-darwin`,
  `x86_64-linux`); it is not a CI gate. The CLI wrapper builds since its Bun dependency
  hash was populated ([#946], [#1820]).
- **Rationale:** offer a hermetic build path without making it the canonical one — npm
  publish + `release.yml` remain authoritative.
- **Status:** active, secondary ([#242], [#264]).

## Continuous integration

### `unit-tests` keeps its macOS row
- **Decision:** the `unit-tests` matrix in `.github/workflows/ci.yml` stays at three
  runners. The #1105 minutes audit ranked dropping `macos-latest` as the cheapest 10x
  saving available *if* the unit suite had no darwin-specific assertions, and asked for that
  to be checked rather than assumed. It was checked; it has them.
- **Context:** 14 unit cases assert on `macos-latest` and assert nothing, or less, on
  `ubuntu-latest` — 9 skipped outright via `isDarwinArm64() ? test : test.skip`, 5 more
  cut short by an in-body early return. They cover the darwin sidecars, Gatekeeper
  unblocking, the Kokoro ANE staging and the warm-up, all of which production code reaches
  through `isDarwinArm64` in `src/engine-targets.ts`. The
  ubuntu row runs the suite through `coverage:ts` → `test:cli-fast`, so this matrix row is
  the sole place those 14 cases assert.
- **Rationale:** the saving is $0 — the repository is public — and 0 s of latency, since
  `windows-latest` is the slowest row and gates the same downstream jobs. Neither ubuntu
  nor macOS is a subset of the other: one case runs on ubuntu and windows and not on macOS.
  `tests/unit/lane-exclusive-tests.test.ts` pins the leg so a future audit fails loudly
  instead of deleting the coverage silently.
- **Re-derive the 15** from any `ci.yml` run that executed `unit-tests`. Each row uploads a
  junit artifact, and bun's reporter records an `assertions` count on every `<testcase>` —
  comparing per-case counts catches both a `test.skip` and an in-body early return, where
  comparing test names alone would miss the second:

  ```bash
  gh run download <run-id> -n test-results-ubuntu-latest -n test-results-macos-latest -D junit
  bun -e '
  const attrs = (tag) => Object.fromEntries([...tag.matchAll(/([a-z]+)="([^"]*)"/g)].map((a) => [a[1], a[2]]));
  const cases = async (os) => {
    const xml = await Bun.file(`junit/test-results-${os}/unit-${os}.xml`).text();
    const seen = [...xml.matchAll(/<testcase\b([^>]*)/g)].map((m) => attrs(m[1])).filter((a) => a.name && a.classname);
    if (seen.length === 0) throw new Error(`parsed no testcases from ${os} — the junit format moved, this answer would be wrong`);
    return new Map(seen.map((a) => [`${a.classname} :: ${a.name}`, +(a.assertions ?? 0)]));
  };
  const [ubuntu, macos] = [await cases("ubuntu-latest"), await cases("macos-latest")];
  const only = [...macos].filter(([k, n]) => (ubuntu.get(k) ?? 0) < n);
  for (const [k, n] of only) console.log(`${ubuntu.get(k) ?? 0}/${n}  ${k}`);
  console.log(`${only.length} cases assert on macos and not, or less, on ubuntu`);
  '
  ```

  Attributes are read by name rather than by position, and a file that yields no testcases
  throws instead of reporting zero — a silent `0` here would tell a future audit there are no
  darwin-specific assertions, which is the exact false conclusion this entry exists to prevent.
  On run `33244355718` (`d738b0b`) it printed the
  14 cases of that time and their per-row counts. Row totals there
  were 3021 / 3052 / 2664 assertions and 9 / 0 / 186 skipped for ubuntu / macos / windows, over
  1399 cases each.
- **Main pushes run the Linux row only** (2026-12-30): of the 250 newest `ci.yml` runs on `main` (since
  2026-10-26) none failed on the macOS or Windows row alone. The pull request and the nightly run all three.
- **Status:** active ([#1105]).

---

[#123]: https://github.com/drakulavich/kesha-voice-kit/issues/123
[#124]: https://github.com/drakulavich/kesha-voice-kit/issues/124
[#138]: https://github.com/drakulavich/kesha-voice-kit/issues/138
[#141]: https://github.com/drakulavich/kesha-voice-kit/issues/141
[#174]: https://github.com/drakulavich/kesha-voice-kit/issues/174
[#207]: https://github.com/drakulavich/kesha-voice-kit/issues/207
[#210]: https://github.com/drakulavich/kesha-voice-kit/issues/210
[#211]: https://github.com/drakulavich/kesha-voice-kit/pull/211
[#214]: https://github.com/drakulavich/kesha-voice-kit/pull/214
[#1758]: https://github.com/drakulavich/kesha-voice-kit/issues/1758
[#1759]: https://github.com/drakulavich/kesha-voice-kit/issues/1759
[#1763]: https://github.com/drakulavich/kesha-voice-kit/issues/1763
[#1863]: https://github.com/drakulavich/kesha-voice-kit/issues/1863
[#1767]: https://github.com/drakulavich/kesha-voice-kit/issues/1767
[#223]: https://github.com/drakulavich/kesha-voice-kit/issues/223
[#242]: https://github.com/drakulavich/kesha-voice-kit/issues/242
[#264]: https://github.com/drakulavich/kesha-voice-kit/issues/264
[#291]: https://github.com/drakulavich/kesha-voice-kit/issues/291
[#473]: https://github.com/drakulavich/kesha-voice-kit/issues/473
[#509]: https://github.com/drakulavich/kesha-voice-kit/pull/509
[#946]: https://github.com/drakulavich/kesha-voice-kit/issues/946
[#1820]: https://github.com/drakulavich/kesha-voice-kit/issues/1820
[#1105]: https://github.com/drakulavich/kesha-voice-kit/issues/1105
