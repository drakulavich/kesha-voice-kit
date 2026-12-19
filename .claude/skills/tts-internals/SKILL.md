---
name: tts-internals
description: Use when working on kesha TTS internals — voice routing and which engine serves which voice-id prefix, Kokoro/GigaEdge ONNX I/O shapes, the CharsiuG2P vs FluidAudio G2P split, SSML handling, multilingual behaviour (es/fr/it/pt on ONNX, hi/ja/zh on darwin-arm64), or the KESHA_* TTS environment variables. Explains why darwin-arm64 routes differently from every other build.
---

# TTS internals

## Engines

Text-to-speech via three engines selected by voice id prefix:

- `en-*` → **Kokoro-82M**. Separate model + per-voice style embedding. Output 24 kHz.
- `ru-*` → **GigaEdge** (`ai-sage/GigaEdge-Models`), voices `ru-giga-m01` and `ru-giga-f01`. Output 24 kHz.
- `macos-*` → **AVSpeechSynthesizer** Swift sidecar (#141). Zero model download, notification-grade quality, shipped in the darwin-arm64 `darwin` profile; `kesha install` places `say-avspeech-darwin-arm64` next to the engine and runtime lookup is sibling-first (`rust/src/tts/avspeech.rs::helper_path`).

`kesha install --tts` installs English only (Kokoro); add Russian (GigaEdge) with `kesha install --tts en ru`, and preview sizes with `kesha install --plan`. `macos-*` voices use installed macOS voices and need no model install.

## Behavior, G2P, and SSML

- TTS models are **never auto-downloaded** — `kesha say` fails loudly with a `kesha install --tts` hint when models are missing.
- `kesha say` writes WAV mono f32 to stdout unless `--out` is given. Stderr is progress/errors only.
- G2P split: English (`en`/`en-us`/`en-gb`) uses embedded `misaki-rs` (Kokoro-trained inventory, no system deps, OOV letter-spell); Russian text goes whole to the voice's own C++ preparation (`rust/vendor/gigaedge-text`, no system deps); `es`/`fr`/`it`/`pt` use CharsiuG2P on ONNX builds and FluidAudio's own G2P on darwin-arm64 `system_kokoro` (see below); every other language bails out of `g2p::text_to_ipa_cached` with a pointer to #212 — darwin-arm64 `hi`/`ja`/`zh` never reach that function at all (#492, below).
- Auto-routing: omitted `--voice` makes the CLI pass `--voice auto` to an engine that advertises `tts.voice_routing`; mostly Cyrillic text (`mostly_cyrillic_words`) maps to `ru` before any detection; otherwise the engine detects the text language itself and picks the language's voice from `voice_for_lang` (en, es, fr, it, pt everywhere; ru as `ru-giga-m01`, or Milena on darwin while its model is not installed; hi, ja, zh on darwin-arm64), then names the voice in a `voice` event on stderr. Below 0.5 confidence, or for an unmapped language, the engine default `en-am_michael` speaks. Routing table: `rust/src/tts/voices.rs::route_voice`.
- SSML (`--ssml`): `ssml-parser`; supports required `<speak>` root, `<break time="...">`, `<phoneme alphabet="ipa" ph="...">`, `<say-as interpret-as="characters">`, `<emphasis level="...">` and whole-utterance `<prosody rate="...">` (other `interpret-as` values and mid-utterance prosody warn and fall back to plain text; FluidAudio Kokoro cannot take IPA or letter-spell, so there `<phoneme>` and `<say-as characters>` warn once and read the wrapped text); rejects `<!DOCTYPE>`; unknown tags warn once and strip tags while synthesizing contained text. `tts::ssml::parse` returns `Vec<Segment>`; `tts::say()` loads the engine once, concatenates text/silence f32 samples, then calls `wav::encode_wav`. Scope/future tags: #122.

## ONNX I/O shapes

- Kokoro ONNX (post-#207 official `kokoro-onnx` v1.0): inputs `tokens` int64 `[1,N]`, `style` f32 `[1,256]` rank-2, `speed` f32 `[1]`; output `"audio"`; voice file 510x256. The earlier HF onnx-community variant used `input_ids`/`waveform` and broke `af_heart`.
- GigaEdge ONNX: `rust/vendor/gigaedge-text` turns text into sentences and calls back into Rust for its three stress and homograph models; `rust/src/tts/gigaedge/acoustic.rs` then runs the seven acoustic graphs, 24 kHz f32 out. A voice is a row of the speaker table: 0 is `ru-giga-f01`, 1 is the vendor's male voice with no id (the tests compare it with the reference), 2 is `ru-giga-m01`, which only our copy of the four changed graphs has.
- AVSpeech (#141, `system_tts`, default darwin-arm64): engine spawns `say-avspeech`; path resolution tries sibling-of-exe (`~/.cache/kesha/engine/bin/say-avspeech`) then build-time `$OUT_DIR/say-avspeech`. stdin UTF-8, argv[1] voice id, `--list-voices` emits `identifier|language|name`, Rust prefixes `macos-` and merges into `say --list-voices`. Output: complete mono f32 IEEE_FLOAT WAV at the voice's own sample rate (22050 Hz for the legacy voices). Must pump `CFRunLoopRun()` because callbacks dispatch on main queue; `DispatchSemaphore` hangs. `speed` (0.5–2.0) is forwarded as `--rate` (`avspeech.rs`); SSML + AVSpeech is rejected.

## Environment variables

- `KESHA_ENGINE_BIN` — override the engine-binary path (useful when iterating on `rust/target/release/kesha-engine`).
- `KESHA_CACHE_DIR` — isolated test cache.
- `KESHA_MODEL_MIRROR` — redirect HF downloads to an internal mirror (#121), preserving `/<owner>/<repo>/resolve/<ref>/<file>` for `wget --mirror`; empty/unset = no-op. Rust `models/download.rs::apply_mirror` and TS `status.ts::activeModelMirror` both trim trailing slashes.
- `KESHA_KOKORO_COMPUTE_UNITS` — `default` (FluidAudio's tuned per-stage mapping; the RNN-bearing Albert/PostAlbert/Alignment/Prosody/Vocoder on the ANE, the all-fp32 Noise and Tail iSTFT on the GPU) · `cpu-and-gpu` · `all-ane` · `cpu-only`. Diagnostic only, and darwin-arm64 `system_kokoro` only: FluidAudio's `KokoroAne.md` recommends the CPU baseline when deciding whether an artefact is the model or the accelerator. Unset is `default`; blank is treated as unset (a conditional GHA `env:` exports an empty string); an unknown value fails before model init rather than falling back to the ANE the caller was avoiding. Nothing in CI sets it — a non-ANE preset does **not** rescue the `macos-14` image, which fails on the vocoder's shape contract regardless (#678). `default` is what makes M5 work out of the box (FluidAudio #667/#671, Noise-on-GPU #677): it is the only routing that keeps the prosody RNN off the GPU, where M5 aborts in `GPURNNOps`, while keeping the tail iSTFT off `libBNNS`. `cpu-and-gpu` deliberately breaks that invariant and must not be set on M5 (#717).
- macOS dev runtime: `DYLD_FALLBACK_LIBRARY_PATH=/opt/homebrew/lib`. Release binaries fix up via `install_name_tool`.
- macOS build env: `LIBCLANG_PATH=/Library/Developer/CommandLineTools/usr/lib`, `RUSTFLAGS="-L /opt/homebrew/lib"`.

## CharsiuG2P engine (es/fr/it/pt on ONNX builds)

Romance-language G2P uses the **klebster 3-file KV-cache ONNX export** of CharsiuG2P
(Zhu et al. 2022). Three `ort` sessions implement an autoregressive byte-level seq2seq decode:
`encoder_model.onnx` (run once), `decoder_model.onnx` (step 0, seeds all 16 KV presents),
`decoder_with_past_model.onnx` (steps 1..N, 8 rolling decoder KV + 8 constant encoder KV).
License: CC-BY 4.0 (attribution in `NOTICES`).

**Tokenizer:** ByT5 byte-level — input format `"<tag>: word"` where tag is one of
`<spa>` (es), `<fra>` (fr), `<ita>` (it), `<por-bz>` (pt). Each byte maps to
`byte_value + 3` (special-token offset), followed by EOS id 1.

**OOV remap:** Charsiu can emit IPA symbols outside Kokoro's phoneme vocabulary
(tie-bar affricates `t͡s/t͡ʃ/d͡ʒ`, Latin `g` U+0067, pre-composed nasals `õ/ũ/ẽ`).
`tts::charsiu::remap` normalizes these to Kokoro-vocab equivalents (`ʦ/ʧ/ʤ`,
script-g U+0261, NFD base+combining-tilde); locked by a zero-residual-OOV regression test.

**Normalize pass:** numbers and acronyms are expanded before G2P (`512` → `quinientos doce`
in es, etc.) via `tts::normalize::{numbers,acronyms}`. CharsiuG2P collapses raw digits;
the normalizer runs first so digit sentences produce longer, correctly-paced audio.

**IO contract** (PR #185, verified against the pinned export). `encoder_model`: in
`input_ids` int64 `[B,S]` + `attention_mask` int64 `[B,S]`, out `last_hidden_state`
f32 `[B,S,256]`. `decoder_model` (step 0): in `input_ids` + `encoder_attention_mask`
+ `encoder_hidden_states`, out `logits` f32 `[B,S,384]` + 16 `present.{0..3}.{decoder,encoder}.{key,value}`
f32 `[B,6,S,64]`. `decoder_with_past_model` (steps 1..N): in `input_ids` `[B,1]` +
`encoder_attention_mask` + the 16 `past_key_values.*`, out `logits` `[B,1,384]` + only
the 8 **decoder** presents — the encoder K/V are seeded once at step 0 and re-fed
verbatim every step. Decode is greedy, stops on EOS, capped at 128 steps.
Model is ByT5-tiny: `vocab_size` 384, `d_model` 256, 12 encoder / 4 decoder layers,
6 heads. Measured ~36 ms/word single-thread on M2, byte-identical to the Python
reference for es/fr/it/pt.

### Multilingual G2P (#511)

`--lang es-ES` selects Castilian Spanish via `charsiu::is_castilian_region` / `base_lang`
resolution. Because the upstream CharsiuG2P klebster export contains no Castilian θ tag
(confirmed in the #511 Phase-0 spike), the `is_castilian_region` branch in
`tts/charsiu/mod.rs` falls back to Latin-American phonology (`<spa>` tag) and emits
a one-time stderr note. `es` / `es-419` / `es-MX` continue to use Latin-American directly
with no warning. Per-language acronym stop-lists (`ES/FR/IT/PT_STOP_LIST` in
`rust/src/tts/normalize/acronyms.rs`) are curated seeds that prevent word-acronyms
(OTAN, OVNI, FIFA…) from being letter-spelled; they are not exhaustive.

## FluidAudio KokoroAne variants — macOS Chinese (#492)

On `system_kokoro` (darwin/ANE), `tts::fluid_kokoro::with_kokoro` resolves the voice's
language (`lang_for_fluid_id`) and passes it to `init_kokoro(voice, lang)`. The fork's
Swift bridge (`fluidaudio-rs`, version pinned in `rust/Cargo.toml`) maps it to a `KokoroAneVariant`:
`zh` → `.mandarin` (tone-aware G2P: jieba + g2pw + bopomofo + tone sandhi), everything
else → `.english` (en plus Latin-script es/fr/it/pt, which the English G2P handles
acceptably). The `.mandarin` variant reads its own `ANE-zh/` bundle (nested
`voices/<id>.bin`), which `kesha install --tts zh` stages and SHA-256-checks up front
(`models/staging.rs::stage_fluidaudio_kokoro_assets`, `models/manifest.rs::ANE_ZH_FILES`);
nothing is fetched at synthesis (#823). zh voices live in `ANE_ZH_FILES`, not
`ANE_KOKORO_VOICES`, and the staging-coverage test counts them there (like `af_heart` in
`ANE_EN_FILES`). Default zh voice: `zh-zm_050` (male). Native-script `hi`/`ja` on the Kokoro
voices still fail fast (`E_SCRIPT_UNSUPPORTED`) — no FluidAudio KokoroAne variant for them
yet; with `--voice auto`, `rust/src/tts/voices.rs::route_voice` routes that text on darwin to
an installed AVSpeech voice (Lekha `hi-IN`, Otoya `ja-JP`) instead. The
`-Wl,-rpath,/usr/lib/swift` link arg in `build.rs` is emitted under
`coreml`/`system_kokoro`/`system_diarize` so the Swift runtime loads without
`MACOSX_DEPLOYMENT_TARGET=14.0` locally.
