Tracking issue: #1907. Blocked by: #1909 (ONNX Runtime 1.32)
Consult: c-631baa73c957

## Why

On Linux and Windows the Parakeet encoder takes 515 of the 831 ms of a 10 s request (#1833). Since version 1.25 ONNX Runtime runs unsigned 8-bit weights, which ours are, on a slower kernel ([onnxruntime#34035](https://github.com/microsoft/onnxruntime/issues/34035)). With signed `MatMul` weights the encoder alone was 1.7 to 2.5 times faster on processors with VNNI.

Full 8-bit signed weights give empty text on a processor without VNNI. Weights limited to 7 bits (−64 to 64) cannot overflow there, so one file can serve every processor.

## What Changes

- The encoder that `kesha install` downloads on Linux and Windows gets signed 7-bit `MatMul` weights. Its quantized convolutions stay unsigned 8-bit, and the 29 fp32 ones stay fp32.
- The file replaces today's one: same name, the same 655 MB, a new Pinned hash. The next `kesha install` downloads it once.
- It ships only in an Engine with ONNX Runtime 1.32 or later.

This revises #1907, which asked the Engine to choose the weights at each start and to keep today's weights without VNNI.

## Non-goals

- Choosing weights by processor, a second encoder on disk, or changing weights in memory.
- GigaAM, the decoder, and the Core ML models of a Mac.
- The time to load the model (#1908).

## Capabilities

### Modified Capabilities

- `transcription`: the ONNX speech model gives the same quality of text on every x86-64 processor.

## Impact

- `rust/src/models/manifest.rs` (URL and Pinned hash), `model-plan.json` (its size), the model card on Hugging Face, `docs/decision-log.md`, CHANGELOG.
