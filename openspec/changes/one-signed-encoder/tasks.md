## 1. Measurement, before any product code

- [ ] 1.1 Build the encoder by the recipe of D3, on a throwaway branch
- [ ] 1.2 Measure every row of D4 on GitHub runners with ONNX Runtime 1.32, with and without VNNI, and put the numbers in design.md
- [ ] 1.3 Decide by D5

## 2. The change, after #1909

- [ ] 2.1 Publish the encoder and its recipe on Hugging Face
- [ ] 2.2 `ASR_FILES` pins the new encoder
- [ ] 2.3 `docs/decision-log.md` replaces the int8 decision; CHANGELOG names the one new download

## 3. Definition of Done

- [ ] 3.1 `Cargo.lock` holds an `ort` with ONNX Runtime 1.32 or later
- [ ] 3.2 CI transcribes the 20 fixtures through the Engine on a runner with VNNI and on one without; each log names the processor's flags, and no text is empty
- [ ] 3.3 The "Serve Latency" job on one machine with VNNI: the 10 s median is at least 1.2 times lower than with today's encoder
- [ ] 3.4 Rows 7 to 9 of design Examples hold on Linux x64, and `kesha install` works on Windows x64
- [ ] 3.5 `bunx openspec validate one-signed-encoder --strict`, `bun run check:specs` and `just check` pass; the spec is synced and archived; branch `spike-vnni` is deleted
