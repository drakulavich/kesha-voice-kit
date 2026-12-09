## 1. Engine

- [ ] 1.1 `list_kokoro_voices` on darwin-arm64 resolves the ANE, ANE-zh and G2P directories once and keeps a catalog voice only when `missing_kokoro_assets_in` over those directories is empty; a directory that does not resolve (no `HOME`) lists none of its voices, since `missing_kokoro_assets` reads that case as nothing missing
- [ ] 1.2 An `#[ignore]` Rust test over explicit temporary directories (so a real `~/.cache/fluidaudio` cannot leak in) `list_voices_skips_uninstalled_ane_packs` under `coreml,system_kokoro`, added to the `just ane-tests` filter (the recipe that runs this build's tests on a Mac, #1567): with only the English bundle and `am_michael.bin` staged, the list holds `en-am_michael` and no `es-`, `fr-`, `hi-`, `it-`, `ja-`, `pt-` or `zh-` id; staging `em_alex.bin` adds `es-em_alex`

## 2. Docs

- [ ] 2.1 The `--list-voices` help line in `src/cli/say.ts` and docs/tts.md say the list holds installed voices

## 3. Definition of Done

- [ ] 3.1 `openspec validate list-installed-voices --strict` passes
- [ ] 3.2 `just ane-tests` passes on darwin-arm64 and runs `list_voices_skips_uninstalled_ane_packs` (CI on pull requests does not build `system_kokoro`)
- [ ] 3.3 With the built Engine, a fresh `KESHA_CACHE_DIR` and `kesha install --tts en`: `kesha say --list-voices | grep -cE '^(es|fr|hi|it|ja|pt|zh)-'` prints `0`, and `kesha say --list-voices | grep -c '^en-am_michael$'` prints `1`
- [ ] 3.4 `bun run check:fast` and CI green
