## 1. The new behaviour, test first

- [x] 1.1 `rust/src/tts/voices.rs`: the error of D1 on every build
- [x] 1.2 `rust/src/tts/voices.rs`, `rust/src/tts/script.rs`: the routing without the native-script override; the gate and the hint of D2
- [x] 1.3 `src/engine-install.ts`: the two retired files of D3

## 2. The removal

- [x] 2.1 Engine: `avspeech.rs`, `say-avspeech.swift`, `system_tts` in `Cargo.toml` and `build.rs`, their arms and tests, the two Error codes
- [x] 2.2 CLI: the Sidecar spec, `doctor`, the cache layout, the MCP model id, the crash hint in `src/synth.ts`, the `--no-expand-abbrev` help
- [x] 2.3 CI: `release.yml`, `smoke-engine-binary.sh`, `smoke-synthesis.ts`, `check-workflows.ts`, `release-manifest.mjs`, `filters.yml`, `flake.nix`, `nix-build.yml`
- [x] 2.4 Completions and the man page from their generators; README, `SKILL.md`, `CONTRIBUTING.md`, `docs/`, `.claude/`; a BREAKING entry in CHANGELOG
- [x] 2.5 The delta synced and archived; the notes, the Purpose and the glossary of the main specs

## 3. Definition of Done

What each prints today is in brackets.

- [x] 3.1 `cargo run -- say --voice macos-ru-RU "Привет"` in `rust/` prints the error of D1 and exits 1 (`E_UNSUPPORTED_PLATFORM`, exit 1)
- [x] 3.2 On a Mac, `kesha-engine say --voice auto --lang ja "水を飲む"` of a `darwin` build exits 4 with `E_SCRIPT_UNSUPPORTED` and empty stdout (Kyoko speaks, exit 0)
- [x] 3.3 Tests assert the code and the text of rows 1, 5, 7 and 10 and the two deleted files of row 12, and go red under `just mutate` of the `macos` arm, the hint, the gate's sum, the filter on the hint's voices and the retired list (no such tests)
- [x] 3.4 `git grep -il avspeech -- ':!openspec/changes' ':!CHANGELOG.md'` lists only the removal of D3, its test and its spec (61 files)
- [x] 3.5 `git grep -nE 'macos-[a-zA-Z*]' -- ':!openspec/changes' ':!CHANGELOG.md' | grep -v macos-latest` lists only the error of D1, its tests, its spec and prose where `macos-` is no voice id (121 lines)
- [x] 3.6 `cargo clippy --all-targets -- -D warnings` in `rust/` and `just verify-darwin-full` pass with no `system_tts` in `Cargo.toml` (the feature is there)
- [x] 3.7 The release rehearsal and the Nix build of the PR are green with no `say-avspeech` step (each has one)
- [x] 3.8 `bunx openspec validate remove-system-voices --strict` passes before the archive, `bun run check:specs` after it
