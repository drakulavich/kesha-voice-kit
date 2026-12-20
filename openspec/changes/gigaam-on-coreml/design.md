## What changes in one picture

```mermaid
flowchart LR
  A[16 kHz samples] --> P[preprocessor, ONNX]
  P --> E{build}
  E -- portable --> O[encoder, ONNX int8, CPU]
  E -- darwin --> C[encoder, Core ML int8, CPU and GPU]
  O --> S[RNN-T search: decoder and joint, ONNX]
  C --> S
  S --> T[text and word times]
```

Only the encoder differs. Routing, the language hint, VAD, the search, word times and the vocabulary are one code path on every platform.

## D1. The encoder: ilsvls int8, revision `85430bb0`

Five Core ML stages that run in a row, each holding four functions with shared weights: `short`, `main`, `medium` and `long`, for 512, 1,024, 2,048 and 3,072 mel frames (5.12, 10.24, 20.48 and 30.72 s). A clip goes to the smallest one that holds it, padded with zeros.

| Input | Shape | Type | Value |
|---|---|---|---|
| `features` | [1, 64, F] | fp16 | the preprocessor's output, zero-padded to F |
| `mask` | [1, F] | fp16 | 1 for a real frame, 0 for padding |
| `lang` | [1, 128] | fp16 | a row of `languages.f32` (22 rows of 128, fp32); a mix such as `ru-en` is the mean of its rows |

The output `encoded` is [1, 1024, F/4] in fp16. The first ⌈n/4⌉ steps are valid for n real frames, and the values are read by the strides Core ML reports. The rows of `languages.f32` are in the order of the slots `gigaam.rs` already has (`auto` 0, `ru` 1 … `tt` 21), so `language_vector` keeps its table and only the last step differs: one-hot for ONNX, a row or a mean of rows for Core ML.

Why this build and not smkrv's, which has one function and our ONNX inputs: its window is always 30 s, so a 3 s phrase costs as much as a 30 s one, and on macOS 15 in CI it did not load in 40 minutes.

## D2. Where it computes: `cpuAndGPU`, stage 1 on the CPU

Measured on an Apple M5 Max with the model loaded, median of three rounds over 23 clips:

| Encoder | Units | 2–5 s clip | 8–12 s | 20–30 s | One clip with process start | Errors of 1,883 words | Same text as ONNX |
|---|---|---|---|---|---|---|---|
| ONNX | CPU | 127 ms | 278 ms | 560 ms | 1.53 s | 51 | |
| **ilsvls** | **CPU and GPU** | **52 ms** | **101 ms** | **199 ms** | **0.47 s** | **51** | **96%** |
| ilsvls | CPU and Neural Engine | 45 ms | 116 ms | 298 ms | 0.38 s | 48 | 75% |
| ilsvls | CPU | 105 ms | 208 ms | 448 ms | 0.27 s | 51 | 97% |

Stage 1 stays on the CPU in every row: the model's `runtime.json` marks it as numerically sensitive, and that is what was measured. The first run after an install took 4.3 s on the GPU, since macOS prepares the model for the device once.

## D3. The call: `objc2-core-ml`, no Swift

The Engine calls Core ML from Rust through `objc2-core-ml`. `objc2` 0.6.5 and `objc2-foundation` 0.3.2 are already in `Cargo.lock`. The calls live in one file, `rust/src/backend/coreml.rs`: open a compiled model with a function name and compute units, predict from named arrays, read an output by its strides. `gigastt` does the same in [`predict.rs`](https://github.com/ekhodzitsky/gigastt/blob/main/crates/gigastt-core/src/runtime/coreml/bridge/predict.rs) (MIT) with one input; this needs three and a chain of five models.

`fluidaudio-rs` is not touched: FluidAudio 0.18.7 has no GigaAM, and a Swift path would repeat the preprocessor, the search and the word times that exist in Rust.

`gigaam.rs` and the helpers it takes from `onnx.rs` compile in both builds. `GigaAmBackend` holds an `Encoder` that is the ONNX session in the portable build and the staged Core ML model in the darwin one; `encode` keeps its signature, so `recognize` and everything after it do not change. ONNX Runtime is already linked into the darwin build for language detection.

A model function is opened when a clip first needs it. A recording cut by VAD into pieces of at most 20 s opens three of the four; the fourth serves a single clip of 20 to 30 s and a piece with no pause.

## D4. The files: precompiled, from our own copy

`kesha install --gigaam` on a Mac downloads into `models/gigaam-multilingual-v2/`:

| Files | From | Bytes |
|---|---|---|
| `stage-00.mlmodelc` … `stage-04.mlmodelc`, compiled | `drakulavich/gigaam-multilingual-v2-coreml` (new) | 778,532,738 (weights 774,646,080) |
| `languages.f32` | the same | 11,264 |
| `gigaam_v4.onnx`, decoder, joint, vocabulary | `drakulavich/gigaam-multilingual-v2-onnx`, the pinned revision the other platforms use | 7,859,014 |

786,403,016 bytes against 804 MB on Linux, and the 796 MB ONNX encoder is not among them. Every file has a Pinned hash, as Cohere's compiled models do (`COHERE_FILES`).

ilsvls publishes `.mlpackage`, which Core ML has to compile before it loads. Our copy holds the compiled `.mlmodelc`, made once from the pinned `.mlpackage` files with their hashes checked. The alternative, compiling at install, leaves two copies of the weights on disk (778 MB more: the compiled set is as large as the source) or a cache without the files its hashes name, and adds a step that can fail after the download. A model compiled on one macOS loads on the other: in [run 50569747574](https://github.com/drakulavich/kesha-voice-kit/actions/runs/50569747574) the stages compiled on macOS 15.8.3 loaded on 26.7.3 and the reverse, with nothing compiled on the loading side and the same tokens on 6 of 6 Russian clips each way. Compiling copies `weight.bin` byte for byte, and only `model.mil` differs between the two systems' output, so the copy holds the macOS 15 compile, the oldest system the Engine runs on.

`models/gigaam-multilingual-v2/` holds different files on a Mac and elsewhere, so `GIGAAM_FILES` and `model-plan.json`'s list are per build: `gigaam` stays the portable list, `gigaamCoreml` is the Mac one. GigaAM counts as installed with every file of its build's list and the VAD model.

## D5. macOS 15

A model with several functions loads only on macOS 15 and later (`MLModelConfiguration.functionName`). The deployment target goes from 14.0 to 15.0 in the five places that set it. The release runner is already `macos-15` with Xcode 16.2, and a 15.0 target still takes Swift concurrency from the system.

A binary built for 15.0 does not start on macOS 14: dyld stops it before `main`. So the check is in the CLI, before the download: `kesha install` on a Mac whose Darwin kernel is older than 24 fails with `E_UNSUPPORTED_PLATFORM`. An Engine that is already installed is not touched by this change, and runs as before until the next `kesha install`.

The alternative, staying on 14.0 and checking the system version when GigaAM loads, keeps macOS 14 for everything else at the price of a second support matrix. The maintainer allowed the floor to move on 2026-12-20.

## D6. A CLI released before GigaAM

A CLI up to 2.10 passes `--asr auto` to a Mac Engine whenever it has Cohere, and takes an `asr` event that names any model but `parakeet` and `cohere` for a broken line (`E_INTERNAL`). The portable Engine tells such a CLI by the absence of `--asr`; on a Mac that test fails.

So the Engine gets a value, `--asr auto-v2`, which means Parakeet, Cohere or GigaAM. `--asr auto` goes back to its 2.10 meaning, Parakeet or Cohere, on every platform. The CLI passes `auto-v2` to an Engine whose `describe` lists `transcribe.gigaam`, and `auto` otherwise. No released Engine lists that feature, so nothing in the field has to accept both. That holds only while GigaAM is unreleased: this change lands in 2.11.0, the release that first ships GigaAM. If 2.11.0 goes out without it, `auto` has to keep picking GigaAM on the portable Engine.

A fourth model costs one more value. `auto-v2` is never widened to mean it, since a CLI that sends `auto-v2` knows three names.

Alternatives: a second flag for "the caller knows GigaAM" (two flags to keep in step); a protocol bump (the older CLI then refuses the whole Engine over one optional model); nothing (Russian fails with `E_INTERNAL` for a 2.10 CLI on a Mac with GigaAM installed).

## D7. Speech with no pause longer than 30 s

VAD never cuts inside speech, so a piece can be longer than 30 s: Podlodka 454 has one of 69 s. The largest function takes 30.72 s, and the ONNX encoder loses words past 30 s. Such a piece is cut into equal parts of at most 30 s (69 s gives three of 23 s), on every platform, in `transcribe_gigaam`. A word at a cut can be lost or split; that is not measured (Open Issues), and it replaces a pass that is known to lose words.

## D8. `--speakers`

Speaker labels exist only on a Mac, so they never met GigaAM. The GigaAM path returns before the diarization step. With `--speakers` the Engine routes as if GigaAM were not installed. Speaker labels on GigaAM are their own change.

## Cost

- Disk: about 786 MB when installed, nothing otherwise.
- Memory: a peak footprint of 222 MB for one clip and 586 MB over a run that opened all four functions (prototype, GPU); the ONNX prototype used 1,137 MB for one clip.
- Time: the table in D2. A file without `--lang` still pays for one language detection first.
- First run after an install: 4.3 s (prototype), then 0.47 s.

## Open Issues

- The precompiled stages were loaded on the CPU of hosted runners, on macOS 15.8.3 and 26.7.3, through two of the four functions. The GPU, the other two functions and earlier 15.x releases are not checked; 6.5 to 6.7 of tasks.md cover the first two.
- Speed is measured on an M5 Max only. A slower GPU, and a real Mac on macOS 15, are not measured: hosted runners compute on the CPU.
- On the GPU only Russian is measured. Belarusian and Kazakh are measured on the CPU in CI.
- Cutting a pause-free piece into equal parts (D7) is not measured.
- The first run after an install is slow (4.3 s). `kesha install` has a warm-up step for other models; whether GigaAM joins it is left to the implementation, since it changes no contract.
