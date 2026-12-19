## 1. The model in the Engine

- [x] 1.1 `GigaAmBackend`: preprocessor, encoder with the language vector, decoder, joint, RNN-T greedy search, word timings at 40 ms
- [x] 1.2 Reference transcripts and token ids from onnx-asr 0.13.0 for FLEURS clips in Russian, English and Kazakh; the Engine gives the same ids. The test needs the real 804 MB, so it runs in the weekly canary and not on pull requests; the greedy search and the language vector have tests without a model
- [ ] 1.3 The single-pass ceiling and the fixed window per model, in the four places design.md names

## 2. Install

- [ ] 2.1 Copy of the pinned files on Hugging Face with the license (needs the maintainer's word)
- [ ] 2.2 `GIGAAM_FILES`, Engine `install --gigaam`, `model-plan.json`
- [ ] 2.3 CLI: `kesha install --gigaam`, `--plan`, status, doctor, `--disk`, Core API `install({ gigaam })`

## 3. Routing

- [ ] 3.1 `route` with the two groups, the two thresholds and the hint. Detection runs when either optional model is installed: today it returns early without Cohere. `Route.language` keeps the detector's answer
- [ ] 3.2 `--asr gigaam`, `describe` with the gate of `--asr` and `--lang`, the `asr` event, the warning's hint

## 4. Docs

- [ ] 4.1 README, `docs/languages.md`, `docs/stt.md`, `docs/api.md`, `docs/errors.md`, NOTICES, CHANGELOG, the decision log and the glossary's Backend entry

## 5. Definition of Done

What each command prints on 2026-12-19 is in brackets.

- [ ] 5.1 `npx openspec validate add-gigaam-asr --strict` passes, and the specs are synced and archived
- [ ] 5.2 `jq '[.gigaam[].sizeBytes] | add' model-plan.json` prints at least 800,000,000 and at most 810,000,000 (fails, there is no such list)
- [ ] 5.3 In one run on a throwaway branch on Linux and Windows the Engine's token ids equal onnx-asr's on the reference clips; changing one expected id turns the test red
- [ ] 5.4 In one run with the built Engine on the whole FLEURS `ru_ru` test split: word error rate within 0.2 points of onnx-asr's 3.07% with GigaAM forced, and at least 97% of the clips go to GigaAM with no `--lang`
- [ ] 5.5 On the FLEURS `uk_ua` and `en_us` splits at most 1.5% of the clips go to GigaAM
- [ ] 5.6 A table test of `route` covers every edge of the diagram in design.md with both thresholds (`ru` at 0.49 and 0.5, `ja` at 0.79 and 0.8), with Cohere and GigaAM installed together and apart, and without `--asr auto`
- [ ] 5.7 A 20-minute Russian file transcribes whole with the VAD model not installed, with peak memory under 3 GB shown on the pull request; tests without the model cover the four places of 1.3 at 399 s and 401 s
- [ ] 5.8 `kesha-engine describe | jq '.features | index("transcribe.gigaam")'` prints a number in the portable Profile (`null`) and `null` in the darwin one
- [ ] 5.9 On FLEURS `ru_ru` the median time of a whole `kesha` run on GigaAM without `--lang` is at most twice Parakeet's in the same run, on Linux and Windows; both platforms' numbers are in the pull request
- [ ] 5.10 `just check` and CI green
