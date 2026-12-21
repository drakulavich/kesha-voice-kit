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

### GigaAM next to Parakeet for Russian and eleven more languages
- **Decision:** `kesha install --gigaam` adds GigaAM Multilingual v2 (int8 ONNX, 804 MB) as a second speech
  model on Linux and Windows. The language picks the model; audio over 30 s always goes through VAD.
- **Context:** on FLEURS ru GigaAM makes 3.12% word errors against Parakeet's 4.74%, both int8, and it has 11 languages
  Parakeet lacks.
- **Alternatives:** replacing Parakeet: GigaAM lacks 15 of its languages, Ukrainian among them, and is 9% worse
  on English. The same ONNX files on a Mac: they would run on the CPU until a Core ML build replaces them.
- **Status:** active ([#1762](https://github.com/drakulavich/kesha-voice-kit/issues/1762)).

### The ONNX encoder is int8, with unsigned weights and 29 convolutions in fp32
- **Decision:** ship Parakeet Ultra's encoder as int8 (0.66 GB instead of 2.48 GB); the decoder stays fp32.
- **Rationale:** FLEURS ru WER goes from 4.59% to 4.74%, peak memory from 2.55 GB to 1.12 GB, and a clip
  takes about 30% less time. Weights must be unsigned or 7-bit: a signed 8-bit encoder returned empty
  text on 173 of 178 clips on a CPU without VNNI (EPYC 7763), because its products overflow there.
  The depthwise and input convolutions stay fp32, as sherpa-onnx does: the upstream int8 export, which
  quantizes them per tensor, is about 2 points of WER worse.
- **Status:** active ([#1767](https://github.com/drakulavich/kesha-voice-kit/issues/1767)).

## Text-to-speech (TTS)

### Three engines selected by voice-id prefix
- **Decision:** `en-*` → Kokoro-82M (24 kHz), `ru-*` → GigaEdge (24 kHz),
  `macos-*` → an AVSpeech Swift sidecar (zero model download).
- **Rationale:** best-in-class small models per language plus a zero-install OS option
  on macOS. Prefix routing keeps the selection explicit and testable.
- **Status:** active ([#141] AVSpeech sidecar, [#1763] GigaEdge, which replaced Vosk-TTS from [#214]).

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
  `ru-giga-m01`), except three deliberate female routes: `fr-ff_siwis`, AVSpeech
  Milena for `ru` on darwin without the Russian model, and Lekha for Devanagari `hi` on darwin. Female voices
  remain selectable via explicit `--voice`.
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
  as the interim path and later removed in favor of the Kokoro/Vosk/AVSpeech split.
- **Rationale / lesson:** verify third-party model formats with a throwaway end-to-end
  spike *before* committing a plan to them — now a standing rule in CLAUDE.md.
- **Status:** superseded by the three-engine split.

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
  `x86_64-linux`); it is not a CI gate. The CLI wrapper cannot build until its Bun
  dependency hash is populated ([#946]).
- **Rationale:** offer a hermetic build path without making it the canonical one — npm
  publish + `release.yml` remain authoritative.
- **Status:** active, secondary ([#242], [#264]).

## Continuous integration

### `unit-tests` keeps its macOS row
- **Decision:** the `unit-tests` matrix in `.github/workflows/ci.yml` stays at three
  runners. The #1105 minutes audit ranked dropping `macos-latest` as the cheapest 10x
  saving available *if* the unit suite had no darwin-specific assertions, and asked for that
  to be checked rather than assumed. It was checked; it has them.
- **Context:** 15 unit cases assert on `macos-latest` and assert nothing, or less, on
  `ubuntu-latest` — 9 skipped outright via `isDarwinArm64() ? test : test.skip`, 1 via
  `process.platform === "darwin" ? test : test.skip` (the AVSpeech tail, #1386), 5 more
  cut short by an in-body early return. They cover the darwin sidecars, Gatekeeper
  unblocking, the Kokoro ANE staging and the warm-up, all of which production code reaches
  through `isDarwinArm64` in `src/engine-targets.ts`. The
  ubuntu row runs the suite through `coverage:ts` → `test:cli-fast`, so this matrix row is
  the sole place those 15 cases assert.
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
  On run `33244355718` (`d738b0b`), before #1386 added the AVSpeech case, it printed the
  14 cases of that time and their per-row counts. Row totals there
  were 3021 / 3052 / 2664 assertions and 9 / 0 / 186 skipped for ubuntu / macos / windows, over
  1399 cases each.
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
[#1767]: https://github.com/drakulavich/kesha-voice-kit/issues/1767
[#223]: https://github.com/drakulavich/kesha-voice-kit/issues/223
[#242]: https://github.com/drakulavich/kesha-voice-kit/issues/242
[#264]: https://github.com/drakulavich/kesha-voice-kit/issues/264
[#291]: https://github.com/drakulavich/kesha-voice-kit/issues/291
[#473]: https://github.com/drakulavich/kesha-voice-kit/issues/473
[#509]: https://github.com/drakulavich/kesha-voice-kit/pull/509
[#946]: https://github.com/drakulavich/kesha-voice-kit/issues/946
[#1105]: https://github.com/drakulavich/kesha-voice-kit/issues/1105
