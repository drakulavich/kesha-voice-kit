## 1. The copy of the model

- [ ] 1.1 Compile the five stages of ilsvls `85430bb0` (hashes checked) and publish them with `languages.f32` and both MIT license texts as `drakulavich/gigaam-multilingual-v2-coreml`, on the maintainer's word
- [ ] 1.2 `GIGAAM_FILES` per build with Pinned hashes, `gigaamCoreml` in `model-plan.json`

## 2. The macOS floor

- [ ] 2.1 `MACOSX_DEPLOYMENT_TARGET` 15.0 in `release.yml`, `ci.yml`, `main.yml`, `cache-seed.yml`, `flake.nix`; the comments in `rust/Cargo.toml`, `rust/build.rs`, `justfile`
- [ ] 2.2 `kesha install` refuses macOS older than 15 before any download

## 3. The encoder in the Engine

- [ ] 3.1 `refactor:` `gigaam.rs` and the helpers it takes from `onnx.rs` compile in the darwin build; behaviour unchanged
- [ ] 3.2 `coreml.rs`: open a compiled model with a function name and compute units, predict from named arrays, read an output by its strides
- [ ] 3.3 The staged encoder: the smallest function that holds the clip, `features`, `mask` and `lang`, stage 1 on the CPU and the rest on `cpuAndGPU`, a function opened on first use
- [ ] 3.4 A piece of speech longer than 30 s goes in equal parts of at most 30 s

## 4. Routing and install

- [ ] 4.1 Before 2.11.0 is released: `--asr auto-v2`: the Engine picks GigaAM only under it; the CLI passes it to an Engine that lists `transcribe.gigaam`
- [ ] 4.2 `--speakers` routes as without GigaAM
- [ ] 4.3 The darwin Engine lists `transcribe.gigaam`, reports the model's state and installs it; the CLI's platform refusal for a Mac goes; `--plan`, status, doctor, `--disk`

## 5. Docs

- [ ] 5.1 README, `docs/languages.md`, `docs/stt.md`, `docs/api.md`, `docs/errors.md`, NOTICES, CHANGELOG, the glossary's Backend entry

## 6. Definition of Done

What each command prints on 2026-12-20 is in brackets.

- [ ] 6.1 `npx openspec validate gigaam-on-coreml --strict` passes, and the specs are synced and archived
- [ ] 6.2 `jq '[.gigaamCoreml[].sizeBytes] | add' model-plan.json` prints at least 780,000,000 and at most 795,000,000 (fails: `Cannot iterate over null`)
- [ ] 6.3 `grep -rn MACOSX_DEPLOYMENT_TARGET .github/workflows flake.nix | grep -c '14.0'` prints 0 (7)
- [ ] 6.4 `kesha-engine describe | jq '.features | index("transcribe.gigaam")'` prints a number in the darwin Profile (`null`)
- [ ] 6.5 In one CI run with the built darwin Engine on `macos-15`, on the whole FLEURS `ru_ru`, `be_by` and `kk_kz` test splits: word error rate within 0.2 points of 3.11%, 4.26% and 4.51%, the all-ONNX prototype's. macOS 26 is covered by the prototype (3.07%, 4.29%, 4.54% with these weights) and by 6.6
- [ ] 6.6 On Work Mac New, on the 97 Russian FLEURS clips of the prototype: at most 53 word errors of 1,883, and at least 90% of the texts equal to the ONNX Engine's on Linux
- [ ] 6.7 On Work Mac New, with the model prepared by an earlier run: the median of a whole `kesha-engine transcribe` run on GigaAM over the prototype's 2–5 s clips is under 0.8 s (prototype: 0.47 s; all-ONNX 1.53 s), and its peak memory footprint on a podcast of at least 40 minutes is under 1.5 GB
- [ ] 6.8 A table test of `route` covers `auto` and `auto-v2` with GigaAM and Cohere installed together and apart, `--speakers`, and both thresholds; under `auto` with GigaAM installed Russian goes to Parakeet
- [ ] 6.9 Tests without the model cover: the function chosen at 512, 513, 3,072 frames and the refusal above; the mask and the padding; the mean of two language rows; an output read by strides that are not contiguous; a 69 s piece in three parts
- [ ] 6.10 The weekly canary installs GigaAM on `macos-15` with `install --gigaam` and checks the text of the Russian clip, and one changed word in the expected text turns it red
- [ ] 6.11 A test of `kesha install` on a Darwin kernel older than 24 fails with `E_UNSUPPORTED_PLATFORM` before any request
- [ ] 6.12 `just check`, `just ane-tests` and CI green
