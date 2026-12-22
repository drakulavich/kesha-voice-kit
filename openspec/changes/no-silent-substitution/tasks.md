## 1. The change

- [ ] 1.1 Engine `route`: a stated language is served or refused, for `auto` and for each named model (D1, D5; rows 1 to 10)
- [ ] 1.2 Engine `route` and `execute`: `--speakers` with GigaAM installed (D2, D3; rows 11 to 17), and the warning on a failed detection (D7; row 27)
- [ ] 1.3 Engine `say --voice auto`: a stated language without a voice (D6; rows 28 to 31)
- [ ] 1.4 CLI: `--verbose` without `--lang` is what sends `--lang-id`; the mismatch warning, `checkLanguageMismatch` and `wantsAudioLanguage` go (D4; rows 18 to 24)
- [ ] 1.5 `kesha serve` sends an upload without `--lang-id` (rows 25, 26)
- [ ] 1.6 Help text of `--lang` and `--verbose`, the docs of the proposal, the mention of the mismatch warning in the Open Issues of `mcp-server`, CHANGELOG with the three breaking changes

## 2. Definition of Done

`F` is `tests/fixtures/benchmark/01-poverkhnost-luny.ogg`. In brackets: what each prints today with the CLI of main at 929f745f and Engine 2.12.0, Parakeet alone, on an Apple Silicon Mac.

- [ ] 2.1 `kesha --lang kk F` exits 1 with `E_MODEL_MISSING` naming `kesha install --gigaam` and an empty stdout (the text, two mismatch warnings, exit 0)
- [ ] 2.2 `kesha --asr parakeet --lang ja F` exits 2 with `E_INVALID_ARG` (the text, two mismatch warnings, exit 0)
- [ ] 2.3 `kesha --lang en F` prints the text and no line with `expected language` (two such lines)
- [ ] 2.4 `kesha --json F` has no `audioLanguage`, and `kesha --json --verbose F` has it (both have `be` 0.85)
- [ ] 2.5 `kesha say --lang de "Guten Tag"` exits 1 with `E_VOICE_UNKNOWN` and an empty stdout (`Voice: en-am_michael`, exit 0)
- [ ] 2.6 An upload of `F` to `kesha serve` with Parakeet alone logs no `lang=` (`model=parakeet reason=default lang=be`)
- [ ] 2.7 On a Mac with GigaAM and diarization, `kesha --json --speakers F` has one entry in `warnings` that names GigaAM and Parakeet, and the same run on `tests/fixtures/benchmark-en/01-check-email.ogg` has none (not run: neither Mac has both; by the code, no entry)
- [ ] 2.8 Each row of design Examples has a test: routing and refusals as `route` tests in nextest, what `execute` returns for rows 11, 14 and 27 as Rust tests of the function that builds it, row 27 also through a built Engine on 10 ms of silence, and the CLI's part on the fake Engine in `tests/`
- [ ] 2.9 Those tests go red under `just mutate` of: the refusal of a stated language, the `--speakers` warning and the failed-detection warning in the Engine, the `--verbose` condition of `--lang-id`, the flags of an upload, the voice refusal
- [ ] 2.10 The `route` tests `auto_routes_by_the_models_installed_and_their_thresholds` and `unsure_speech_goes_to_gigaam_by_the_group_or_by_its_russian_letters` pass with their cases unedited, so the three steps are as they were
- [ ] 2.11 `bunx openspec validate no-silent-substitution --strict` passes, and the spec is synced and archived
