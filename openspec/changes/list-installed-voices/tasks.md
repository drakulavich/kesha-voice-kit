## 1. Engine

- [ ] 1.1 `list_kokoro_voices` on darwin-arm64 keeps a catalog voice only when `missing_kokoro_assets(lang, fluid_id)` is empty
- [ ] 1.2 A Rust test under `coreml,system_kokoro`: with only the English bundle and `am_michael.bin` staged, the list holds `en-am_michael` and no `es-`, `fr-`, `hi-`, `it-`, `ja-`, `pt-` or `zh-` id; staging `em_alex.bin` adds `es-em_alex`

## 2. Docs

- [ ] 2.1 The `--list-voices` help line in `src/cli/say.ts` and docs/tts.md say the list holds installed voices

## 3. Definition of Done

- [ ] 3.1 `openspec validate list-installed-voices --strict` passes
- [ ] 3.2 The test in 1.2 passes on darwin-arm64: `cd rust && cargo nextest run --no-default-features --features coreml,system_kokoro -E 'test(list_voices_skips_uninstalled_ane_packs)'` (CI on pull requests does not build `system_kokoro`, so it runs on a Mac)
- [ ] 3.3 With the built Engine, a fresh `KESHA_CACHE_DIR` and `kesha install --tts en`: `kesha say --list-voices | grep -cE '^(es|fr|hi|it|ja|pt|zh)-'` prints `0`, `kesha status` lists no such id, and `kesha say --list-voices | grep -c '^en-am_michael$'` prints `1`
- [ ] 3.4 `bun run check:fast` and CI green
