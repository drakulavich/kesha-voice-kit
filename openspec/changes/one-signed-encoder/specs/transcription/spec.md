## ADDED Requirements

### Requirement: The ONNX speech model reads speech on every x86-64 processor

The ONNX speech model that `kesha install` downloads SHALL give a text of the same quality on every x86-64 processor the Engine runs on, whichever 8-bit instructions that processor has. Ira does not choose a model for the processor, and moving an installed Model cache to another processor needs no new install.

#### Scenario: A processor with VNNI

- GIVEN Ira's CI runner is linux-x64 and its processor has VNNI
- WHEN Ira runs `kesha standup.ogg` on a recording with speech
- THEN stdout carries the transcript

#### Scenario: A processor without VNNI

- GIVEN the same Model cache on a linux-x64 runner whose processor has no VNNI
- WHEN Ira runs `kesha standup.ogg` on the same recording
- THEN stdout carries a transcript, not an empty line
- AND nothing is downloaded

> *Technical Note — sources: `rust/src/models/manifest.rs` (`ASR_FILES`, one encoder for every processor), `rust/src/backend/onnx.rs` (`load_session`). Signed `MatMul` weights stay between −64 and 64, so the sums of the kernels without VNNI fit 16 bits (design.md D1 of one-signed-encoder).*
