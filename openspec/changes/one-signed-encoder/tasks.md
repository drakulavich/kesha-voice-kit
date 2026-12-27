## 1. Measurement, before any product code

- [x] 1.1 Build the encoder by the recipe of D3, on a throwaway branch
- [x] 1.2 Measure every row of D4 on GitHub runners with VNNI, with AMX and without VNNI: texts from Python on ONNX Runtime 1.32, request times through the released Engine (1.31)
- [ ] 1.3 The user accepts the one missed bar of D4, or the change stops (D5)

## 2. The change, after #1909

- [ ] 2.1 Publish the encoder and its recipe on Hugging Face
- [ ] 2.2 `ASR_FILES` pins the new encoder, `model-plan.json` has its size
- [ ] 2.3 `docs/decision-log.md` replaces the int8 decision; CHANGELOG names the one new download

## 3. Definition of Done

- [ ] 3.1 `Cargo.lock` holds an `ort` with ONNX Runtime 1.32 or later
- [ ] 3.2 One run on GitHub runners, not a permanent CI job, repeats D4 with the Engine of 3.1 on a machine with VNNI and no AMX, one with AMX and one without VNNI: the 20 fixtures meet the requirement, and the request times meet their bars against v2.13.0 and today's encoder
- [ ] 3.3 Rows 7 and 8 of design Examples hold on Linux x64, and row 7 on Windows x64
- [ ] 3.4 `bunx openspec validate one-signed-encoder --strict`, `bun run check:specs` and `just check` pass; the spec is synced and archived; branch `spike-vnni` is deleted
