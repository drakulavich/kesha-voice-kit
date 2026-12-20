# Third-Party Notices

Kesha Voice Kit itself is MIT-licensed (see `LICENSE`). It bundles or downloads
third-party models and libraries at runtime. Their licenses and attributions
are listed below.

## Models downloaded by `kesha install`

### Parakeet TDT 0.6B Ultra (ONNX builds)

Automatic speech recognition. CC-BY 4.0. [moondream/parakeet-ultra](https://huggingface.co/moondream/parakeet-ultra),
a post-trained [NVIDIA Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3); ONNX export by
[Masterx/parakeet-tdt-0.6b-ultra-onnx](https://huggingface.co/Masterx/parakeet-tdt-0.6b-ultra-onnx), on the graphs,
preprocessor and vocabulary of [istupakov/parakeet-tdt-0.6b-v3-onnx](https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx).
Changed by Kesha: the encoder is quantized to int8.

### SpeechBrain ECAPA-TDNN VoxLingua107

Audio language identification. Apache 2.0. Trained by the SpeechBrain team;
see [speechbrain/lang-id-voxlingua107-ecapa](https://huggingface.co/speechbrain/lang-id-voxlingua107-ecapa).

### Silero VAD v5 (opt-in: `kesha install --vad`)

Voice activity detection. MIT. Authored by [Silero Team](https://github.com/snakers4/silero-vad).
Pinned to a commit (the `v6.2.1` tag's target at the time of pinning).

### Cohere Transcribe 2.0 Nano (opt-in: `kesha install --cohere`, darwin-arm64)

Speech-to-text for Arabic, Chinese, Japanese, Korean and Vietnamese. Apache 2.0. Core ML conversion by [FluidInference/cohere-transcribe-2.0-nano-coreml](https://huggingface.co/FluidInference/cohere-transcribe-2.0-nano-coreml).

### GigaAM Multilingual v2 (opt-in: `kesha install --gigaam`)

Speech-to-text for Russian, Belarusian, Kazakh, Kyrgyz, Uzbek, Tajik, Azerbaijani, Georgian, Armenian, Bashkir, Tatar and Turkmen. MIT, Copyright (c) 2026 Giga. [ai-sage/GigaAM-Multilingual-v2](https://huggingface.co/ai-sage/GigaAM-Multilingual-v2); int8 ONNX files by [istupakov/gigaam-multilingual-v2-onnx](https://huggingface.co/istupakov/gigaam-multilingual-v2-onnx). The audio features graph `gigaam_v4.onnx` comes from [onnx-asr](https://github.com/istupakov/onnx-asr) 0.13.0, MIT, Copyright (c) 2025 Ilya Stupakov. The files are unchanged; the copy with both license texts is [drakulavich/gigaam-multilingual-v2-onnx](https://huggingface.co/drakulavich/gigaam-multilingual-v2-onnx). On Apple Silicon the encoder comes instead from [drakulavich/gigaam-multilingual-v2-coreml](https://huggingface.co/drakulavich/gigaam-multilingual-v2-coreml) (revision `e4384996d59ec84d1d786d9dc5c82de3a6bacc1e`): the int8 Core ML conversion [ilsvls/gigaam-multilingual-v2-int8-coreml](https://huggingface.co/ilsvls/gigaam-multilingual-v2-int8-coreml) at `85430bb0be8cda3a04997705fa873aff5b3d408e`, compiled by Kesha from `.mlpackage` to `.mlmodelc` and otherwise unchanged; MIT, Copyright (c) 2026 Giga.

### NVIDIA Sortformer (opt-in: `kesha install --diarize`, darwin-arm64)

Speaker diarization. CC BY 4.0. Core ML conversion by [FluidInference/diar-streaming-sortformer-coreml](https://huggingface.co/FluidInference/diar-streaming-sortformer-coreml).

## Models downloaded by `kesha install --tts`

### Kokoro-82M

Text-to-speech (English, Spanish, French, Italian, Portuguese; Hindi, Japanese, Chinese on darwin-arm64). Apache 2.0. ONNX export by [onnx-community/Kokoro-82M-v1.0-ONNX](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX).

### GigaEdge TTS (Russian)

Text-to-speech (Russian, `ru-giga-m01` and `ru-giga-f01`). Copied from `tts/model` of [ai-sage/GigaEdge-Models](https://huggingface.co/ai-sage/GigaEdge-Models) to [drakulavich/gigaedge-tts-ru](https://huggingface.co/drakulavich/gigaedge-tts-ru). `kesha install --tts ru` puts the vendor's `NOTICE` and `licenses/` beside the files; they hold the full texts and the exact sources. No author below endorses this package.

**Changed by Kesha:** eight files, the `.onnx` and `.onnx.data` of `text_qf0`, `full_text`, `flow` and `decoder`. Their speaker table has a third row, made from the vendor's two voices; `ru-giga-m01` speaks with it. The other files are the vendor's, unchanged.

| Part | Authors | License |
|---|---|---|
| Voice and pause models, `*.tsv` tables, `no_pause_words.txt` | Giga | MIT |
| `bert.onnx` and its vocabulary: the first layer of [ruBert-base](https://huggingface.co/ai-forever/ruBert-base) | ai-forever | Apache 2.0 |
| `stress.dict`, `homographs.dict`, `stress.onnx`, `homographs2.onnx` and their vocabularies: [RUAccent](https://github.com/Den4ikAI/ruaccent) | Denis Petrov | MIT |
| `homographs.onnx` and its data: [Silero Stress](https://github.com/snakers4/silero-stress) | Silero Team | MIT |
| `yo.dict` | Built from [OpenCorpora](https://opencorpora.org/) (its contributors, CC BY-SA 3.0), [Wiktionary through Kaikki](https://kaikki.org/dictionary/) (the authors of the entries, CC BY-SA), the Russian Hunspell dictionary (Copyright (c) 1997-2008 Alexander I. Lebedev, under its own notice) and [FrequencyWords](https://github.com/hermitdave/FrequencyWords) (Hermit Dave, CC BY-SA 4.0) | CC BY-SA 4.0 |
| `morph.dict` | Built from OpenCorpora (its contributors, CC BY-SA 3.0) and FrequencyWords (Hermit Dave, CC BY-SA 4.0) | CC BY-SA 4.0 |
| `english.dict` | Built from the [CMU Pronouncing Dictionary](https://github.com/cmusphinx/cmudict), Copyright (C) 1993-2015 Carnegie Mellon University, and names from [Wikidata](https://www.wikidata.org/) | BSD-style, CC0 1.0 |

**Text preparation code:** 46 files of the [GigaEdge SDK](https://github.com/salute-developers/giga-edge-sdk) are vendored unchanged under `rust/vendor/gigaedge-text/sdk/` and compiled into the engine. MIT, Copyright (c) 2026 Giga; see `rust/vendor/gigaedge-text/LICENSE` and `rust/vendor/gigaedge-text/NOTICE`.

### klebster — CharsiuG2P byt5-tiny ONNX (multilingual G2P)

Grapheme-to-phoneme for es/fr/it/pt Kokoro voices (`kesha install --tts`, #212).
CC-BY 4.0. ONNX export by [klebster](https://huggingface.co/klebster/g2p_multilingual_byT5_tiny_onnx)
from the original CharsiuG2P model.

**Original model:** Zhu et al. 2022, "Multilingual Grapheme-to-Phoneme Conversion
with Language Neutral and Language Specific Representations",
[arXiv:2204.03067](https://arxiv.org/abs/2204.03067).

### misaki-rs (English G2P)

Embedded grapheme-to-phoneme for English (Kokoro pipeline, #207). MIT. Source: [`misaki-rs`](https://github.com/MicheleYin/misaki-rs).

## Test audio in the repository and the Docker image

### FLEURS (Russian)

Ten clips of the Russian test set, by Google. CC BY 4.0. Source: [google/fleurs](https://huggingface.co/datasets/google/fleurs), re-encoded to Ogg Opus; the list is in `tests/fixtures/benchmark/README.md`.

## System libraries linked by the engine binary

### ONNX Runtime (`ort` / `ort-sys` crates)

MIT. Microsoft. The engine dynamically links a vendored `onnxruntime` shared
library downloaded to `~/Library/Caches/ort.pyke.io/` on first build.

### FluidAudio (`fluidaudio-rs` crate, CoreML backend only)

Apache 2.0. [FluidInference/FluidAudio](https://github.com/FluidInference/FluidAudio).
Linked into the engine when built with `--features coreml`.

### symphonia

MPL-2.0. [pdeljanov/Symphonia](https://github.com/pdeljanov/Symphonia). Audio
container decoder.

### symphonia-adapter-libopus

MIT OR Apache-2.0. Opus-decoder adapter, by [aschey](https://github.com/aschey/symphonia-adapters).

### libopus

BSD-3-Clause. Upstream Opus codec, by Xiph.Org / the IETF Opus working group. Statically linked via `opusic-sys`.
