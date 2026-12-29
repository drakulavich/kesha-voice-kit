## 1. Measurement, before any product code

- [x] 1.1 Build the encoder by the recipe of D3, on a throwaway branch
- [x] 1.2 Measure every row of D4 on GitHub runners with VNNI, with AMX and without VNNI: texts from Python on ONNX Runtime 1.32, request times through the released Engine (1.31)
- [x] 1.3 The user accepted the one lost capital letter of D4 (28 December 2026)

## 2. The change, after #1909

- [x] 2.1 Publish the encoder and its recipe on Hugging Face
- [x] 2.2 `ASR_FILES` pins the new encoder, `model-plan.json` has its size
- [x] 2.3 `docs/decision-log.md` replaces the int8 decision; CHANGELOG names the one new download

## 3. Definition of Done

- [x] 3.1 The Linux x64 and Windows x64 Engines link ONNX Runtime 1.32 or later: from `ort`, or from the copy that `rust/ci/onnxruntime.py` pins until `ort` ships it (#1967)
- [x] 3.2 One run on GitHub runners, not a permanent CI job, with the Engine of 3.1: the 20 fixtures meet the requirement on a machine with VNNI and no AMX, one with AMX and one without VNNI; on the one with VNNI a 10 s request to `kesha serve` is at least 1.2 times faster than with today's encoder
- [x] 3.3 `kesha install` over today's encoder replaces it on Linux x64 and Windows x64
- [x] 3.4 `bunx openspec validate one-signed-encoder --strict`, `bun run check:specs` and `just check` pass; the spec is synced and archived
- [ ] 3.5 Branch `spike-vnni` is deleted, after the merge
