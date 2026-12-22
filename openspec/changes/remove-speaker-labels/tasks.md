## 1. The new behaviour, test first

- [ ] 1.1 `src/cli/options.ts`: the tail for the two removed options (D1)
- [ ] 1.2 `rust/src/models/`: any install removes the old model (D2); `src/fluid-roots.ts`: `kesha status --disk` and `kesha uninstall` still name the copy outside the cache

## 2. The removal

- [ ] 2.1 Engine: `diarize.rs`, `diarize_e2e.rs`, the feature `system_diarize`, the model manifest, paths, warm-up, the `speaker` field, the `--speakers` cases of `route`, `E_DIARIZE_TIMEOUT`, `KESHA_DIARIZE_*`
- [ ] 2.2 CLI and Core API: the options, the install plan and `model-plan.json`, `init`, `doctor`, `status`, the MCP schema
- [ ] 2.3 CI: the release smoke, the CoreML lane and its path filter
- [ ] 2.4 Completions and the man page from their generators; README, `SKILL.md`, `CONTRIBUTING.md`, `NOTICES.md`, `docs/`, the issue template, `.claude/`; a BREAKING entry in CHANGELOG
- [ ] 2.5 The delta synced and archived; `openspec/specs/speaker-diarization` deleted; GLOSSARY, README and the Purpose and Non-Goals of the other specs

## 3. Definition of Done

What each prints today is in brackets.

- [ ] 3.1 `bun bin/kesha.js --speakers x.wav` prints the error of D1 and exits 2 (`--speakers requires --json, --toon, or --format {json,toon}.`, exit 2)
- [ ] 3.2 `bun bin/kesha.js install --plan --diarize` prints the error of D1 and exits 2 (a plan with `Diarization Sortformer`, exit 0)
- [ ] 3.3 `git grep -il diariz -- ':!openspec/changes' ':!CHANGELOG.md'` lists only the error text of D1, the removal of D2, the two retired executables of D4, their tests and specs, and the three recorded documents in `tests/fixtures/capabilities/` (112 files)
- [ ] 3.4 `git grep -n -- '--speakers' -- ':!openspec/changes' ':!CHANGELOG.md'` lists only the tests and the spec of D1 (170 lines)
- [ ] 3.5 The rows of design Examples pass as tests: the two options in `tests/integration/cli-contracts.test.ts`, the old model in `rust/src/models/download.rs`, the rest in the suites that cover them today
- [ ] 3.6 Those tests go red under `just mutate` of each: the tail for a removed option, the removal step in `install`, each of the two directories, the entry for the copy outside the cache
- [ ] 3.7 `cargo clippy --all-targets -- -D warnings` in `rust/` and `just verify-darwin-full` pass, and `kesha-engine describe` has no `diariz` in it
- [ ] 3.8 `bunx openspec validate remove-speaker-labels --strict` passes before the archive, `bun run check:specs` after it
