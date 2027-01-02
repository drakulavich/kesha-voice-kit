## 1. The Engine

- [x] 1.1 `pack_vad_windows` cuts at a long pause for GigaAM (D1)
- [x] 1.2 `transcribe_gigaam` looks for long pauses in audio of up to 30 s, and falls back to one pass (D2)

## 2. Docs

- [x] 2.1 `docs/languages.md`, `docs/stt.md`, `docs/vad.md`, `docs/decision-log.md`, CHANGELOG

## 3. Definition of Done

What each check gave before is in brackets.

- [x] 3.1 The rows of Examples are tests, red under `just mutate`
- [x] 3.2 The built Engine prints all 33 words of the 19 s piece of #2041 on Core ML and ONNX (22)
- [x] 3.3 It prints 512 words for the 300 s recording on both (453), with no phrase lost (6)
- [x] 3.4 On the workstation VAD adds at most 0.3 s to a 3 s and to a 19 s file. Measured: at most 0.18 s
- [x] 3.5 `openspec validate cut-gigaam-at-pauses --strict` passes
- [x] 3.6 The spec is synced and the change archived
