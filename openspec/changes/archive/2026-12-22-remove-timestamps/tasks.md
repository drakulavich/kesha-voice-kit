## 1. The new behaviour, test first

- [x] 1.1 `src/cli/options.ts`: the tail for `--timestamps` (D1)
- [x] 1.2 `src/mcp/tools.ts`, `src/lib.ts`: `segments` absent, `timestamps` ignored (D2)
- [x] 1.3 The audio language on an older Engine at any length (D4)

## 2. The removal

- [x] 2.1 CLI and Core API: the flag, `transcribeEngineWithSegments` and its parser, the types; `transcribeWithSegments` becomes `transcribeRouted`, the schema pact
- [x] 2.2 `rust/tests/transcribe_stdin_loop.rs`: the unknown-flag request loses its `--json`, or it would pass for that flag alone
- [x] 2.3 Engine: `transcribe --json`, the two features, `TranscriptionSegment`, `WordTiming`, the word grouping of each Backend, the two duration helpers
- [x] 2.4 Completions and the man page from their generators; README, `SKILL.md`, `CONTRIBUTING.md`, `docs/`, the bug report template; a BREAKING entry in CHANGELOG
- [x] 2.5 The delta synced and archived; GLOSSARY, the feature table and the Technical Notes and Open Issues that name the removed code

## 3. Definition of Done

What each prints today is in brackets.

- [ ] 3.1 `bun bin/kesha.js --json --timestamps x.wav` prints the error of D1 and exits 2 (`x.wav: error [E_INPUT_NOT_FOUND]`, exit 1)
- [ ] 3.2 `git grep -n -- '--timestamps' -- ':!openspec/changes' ':!CHANGELOG.md'` lists only the error's tests, the spec of D1 and the demo video in `docs/assets/demo-video/` (57 lines)
- [ ] 3.3 `git grep -n 'transcribe\.words\|transcribe\.segments' -- ':!openspec/changes' ':!CHANGELOG.md'` lists only the three recorded documents in `tests/fixtures/capabilities/` (52 lines)
- [ ] 3.4 `git grep -nE 'WordTiming|TranscriptionSegment|WithSegments' -- rust src tests` finds nothing (it finds the code)
- [ ] 3.5 The rows of design Examples pass as tests, and those of 1.1 to 1.3 go red under `just mutate`
- [ ] 3.6 The built Engine's `describe` has no `json` under `transcribe` and neither feature (it has all three)
- [ ] 3.7 The transcripts recorded before the change equal those after it, for the repo's fixtures, a 3-minute file and a 27-minute one, with and without `--itn` and `--no-vad`: Parakeet on CoreML on this Mac
- [ ] 3.8 GigaAM's text: `rust/tests/gigaam_e2e.rs`, its expected texts unedited, in the `real-model-canary` job dispatched on this branch. Cohere's `cohere_e2e.rs` runs only on `main`; its backend changes one field and not the text
- [ ] 3.9 The Rust suite passes in CI on Windows and macOS, with every assertion on a text, a window or a seam kept
- [ ] 3.10 `cargo clippy --all-targets -- -D warnings` in `rust/`, `just verify-darwin-full` and `just check` pass
- [ ] 3.11 `bunx openspec validate remove-timestamps --strict` passes before the archive, `bun run check:specs` after it
