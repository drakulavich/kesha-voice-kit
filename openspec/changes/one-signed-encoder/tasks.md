## 1. Measurement, before any product code

- [x] 1.1 Build the encoder by the recipe of D3, on a throwaway branch
- [x] 1.2 Measure every row of D4 on GitHub runners, with and without VNNI, and put the numbers in design.md: accuracy, AMX included, from Python on ONNX Runtime 1.32; request times through today's Engine (1.31) on machines without AMX
- [x] 1.3 Go on only when every bar of D4 is met (D5)

## 2. The change, after #1909

- [ ] 2.1 Publish the encoder and its recipe on Hugging Face
- [ ] 2.2 `ASR_FILES` pins the new encoder, `model-plan.json` has its size
- [ ] 2.3 `docs/decision-log.md` replaces the int8 decision; CHANGELOG names the one new download

## 3. Definition of Done

- [ ] 3.1 `Cargo.lock` holds an `ort` with ONNX Runtime 1.32 or later
- [ ] 3.2 CI transcribes the 20 fixtures with `--asr parakeet` on a runner with VNNI and no AMX, on one with AMX and on one without VNNI; each log names the processor's flags and the model, the word error rate of the Russian set is within the limit of the requirement, and no transcript is empty
- [ ] 3.3 The request times of D4, measured again with the Engine of 3.1 on a machine with VNNI and no AMX, one with AMX and one without VNNI, meet their bars against v2.13.0 and today's encoder
- [ ] 3.4 Rows 7 to 11 of design Examples hold on Linux x64, and rows 7 and 8 on Windows x64
- [ ] 3.5 `bunx openspec validate one-signed-encoder --strict`, `bun run check:specs` and `just check` pass; the spec is synced and archived; branch `spike-vnni` is deleted
