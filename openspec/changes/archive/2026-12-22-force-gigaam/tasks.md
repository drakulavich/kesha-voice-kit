## 1. Preparation

- [x] 1.1 `refactor:` `AsrModel` and `RanAsrModel` become one type, the Engine options in `src/engine.ts` included (D5)

## 2. The change

- [x] 2.1 Engine: `--asr gigaam` in `AsrArg` and `route`, with the two refusals (D2, D4)
- [x] 2.2 CLI: the resolver of `--asr` and `KESHA_ASR`, and the predicate for the audio language (D1, D3)
- [x] 2.3 `kesha serve` sends the flags of the resolved model
- [x] 2.4 Completions, the man page, the docs of the proposal, CHANGELOG; the `serve-latency` job gets a run with `KESHA_ASR=gigaam` and `--runs 20`, without `--stages`

## 3. Definition of Done

What each prints today is in brackets, on the workstation with 2.13.0-beta.1.

- [x] 3.1 `kesha --json --asr gigaam 01-poverkhnost-luny.ogg` prints the text of the run without `--asr`, `"asr": {"model": "gigaam", "reason": "asked"}` and no `audioLanguage` (`--asr "gigaam" is not a speech model`, exit 2); so does `KESHA_ASR=gigaam kesha --json` (the variable is ignored: `reason` is `audio`, `audioLanguage` is `be`). Measured: both print the text, `asked` and no `audioLanguage`
- [x] 3.2 On the ten `tests/fixtures/benchmark` files, `--asr gigaam` prints the same text as the run that detection sends to GigaAM. Measured: 10 of 10 the same, all ten sent to GigaAM by detection
- [x] 3.3 On the workstation a cold Engine run on that file is at least 80 ms faster with `--asr gigaam` than with `--asr auto`, medians of five (454 ms with `auto`, #1846). Measured: 400 ms with `auto`, 306 ms with `gigaam`, 94 ms faster
- [ ] 3.4 The `serve-latency` job on the branch gives a p50 of at most 400 ms for 10 s of Russian with `KESHA_ASR=gigaam` (569 ms with detection, #1833)
- [x] 3.5 The rows of design Examples pass: routing and refusals as `route` tests in nextest, the rest on the fake Engine in `tests/integration/`
- [x] 3.6 Those tests go red under `just mutate` of each: the variable's precedence, the predicate of D3 in `kesha <file>` and in `kesha serve`, the `--speakers` refusal
- [x] 3.7 `bunx openspec validate force-gigaam --strict` passes, and the spec is synced and archived
