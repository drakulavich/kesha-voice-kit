## ADDED Requirements

### Requirement: The ONNX speech model reads speech on every x86-64 processor

The ONNX speech model that `kesha install` downloads SHALL read speech on every x86-64 processor the Engine runs on, whichever 8-bit instructions it has: the word error rate over the ten Russian benchmark fixtures is at most 15%, and no transcript of the ten Russian and ten English ones is empty. Ira does not choose a model for the processor, and a Model cache moved to another processor needs no new install.

#### Scenario: A processor with VNNI

- GIVEN a linux-x64 runner whose processor reports VNNI
- WHEN Ira runs `kesha --asr parakeet` on the Russian and the English benchmark fixtures
- THEN the word error rate of the Russian set against its reference texts is at most 15%
- AND no transcript is empty

#### Scenario: A processor without VNNI

- GIVEN the same Model cache on a linux-x64 runner whose processor does not report VNNI
- WHEN Ira runs the same command
- THEN the word error rate of the Russian set is at most 15%
- AND no transcript is empty
- AND nothing is downloaded

> *Technical Note — sources: `rust/src/models/manifest.rs` (`ASR_FILES`, one encoder for every processor), `rust/src/backend/onnx.rs` (`load_session`). Signed `MatMul` weights stay between −64 and 64, so the sums of the kernels without VNNI fit 16 bits (design.md D1 of one-signed-encoder).*
