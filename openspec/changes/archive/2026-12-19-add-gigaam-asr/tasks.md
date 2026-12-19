## 1. The model in the Engine

- [x] 1.1 `GigaAmBackend`: preprocessor, encoder with the language vector, decoder, joint, RNN-T greedy search, word timings at 40 ms
- [x] 1.2 Token ids equal to onnx-asr 0.13.0's on FLEURS clips in Russian, English and Kazakh, shown once on Linux and Windows (run 50503612484)
- [x] 1.3 GigaAM goes through VAD above 30 s of decoded audio; `--no-vad` is refused above it; pieces of at most 20 s; no speech gives an empty transcript. The 400 s ceiling, the fixed windows, the language slots nobody can ask for and the id fixture with its download script go
- [x] 1.4 The weekly canary transcribes one Russian clip of `tests/fixtures/benchmark` on the real model and checks its text

## 2. Install

- [x] 2.1 Copy of the pinned files on Hugging Face with the licenses: `drakulavich/gigaam-multilingual-v2-onnx` at `788cdd586e55a3f3dfb5883af90c42549d77b83f`
- [x] 2.2 `GIGAAM_FILES`, Engine `install --gigaam` with VAD, `model-plan.json`
- [x] 2.3 CLI: `kesha install --gigaam`, `--plan`, status, doctor, `--disk`, Core API `install({ gigaam })`
- [x] 2.4 The weekly canary installs the model with `install --gigaam`, and `rust/ci/download-gigaam.sh` with its second list of hashes goes

## 3. Routing

- [x] 3.1 `route` with the two groups, the two thresholds and the hint. Detection runs when either optional model is installed: today it returns early without Cohere. `Route.language` keeps the detector's answer
- [x] 3.2 `describe` with the gate of `--asr` and `--lang`, the `asr` event, the warning's hint

## 4. Docs

- [x] 4.1 README, `docs/languages.md`, `docs/stt.md`, `docs/api.md`, `docs/errors.md`, NOTICES, CHANGELOG, the decision log and the glossary's Backend entry

## 5. Definition of Done

What each command prints on 2026-12-19 is in brackets.

- [x] 5.1 `npx openspec validate add-gigaam-asr --strict` passes, and the specs are synced and archived
- [x] 5.2 `jq '[.gigaam[].sizeBytes] | add' model-plan.json` prints at least 800,000,000 and at most 810,000,000 (fails, there is no such list)
- [x] 5.3 The canary's text check passes on the real model, and one changed word in the expected text turns it red
- [x] 5.4 In one run with the built Engine on the whole FLEURS `ru_ru` test split: word error rate within 0.2 points of onnx-asr's 3.15% with `--lang ru`, and at least 97% of the clips go to GigaAM with no `--lang`
- [x] 5.5 On the FLEURS `uk_ua` and `en_us` splits at most 1.5% of the clips go to GigaAM
- [x] 5.6 A table test of `route` covers every edge of the diagram in design.md with both thresholds (`ru` at 0.49 and 0.5, `ja` at 0.79 and 0.8), with Cohere and GigaAM installed together and apart, and without `--asr auto`
- [x] 5.7 A podcast of at least 40 minutes transcribes on GigaAM with word errors no worse than Parakeet's in the same run and peak memory under 3 GB; tests without the model cover 1.3: 30 s and just above it with and without `--no-vad`, a file whose header gives no length, the 20 s pieces, and no speech
- [x] 5.8 `kesha-engine describe | jq '.features | index("transcribe.gigaam")'` prints a number in the portable Profile (`null`) and `null` in the darwin one
- [x] 5.9 On FLEURS `ru_ru` the median time of a whole `kesha` run on GigaAM without `--lang` is at most twice Parakeet's in the same run, on Linux and Windows; both platforms' numbers are in the pull request
- [ ] 5.10 `just check` and CI green
