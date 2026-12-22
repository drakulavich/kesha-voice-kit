@AGENTS.md

# Commands

- Edit only in a worktree: `just worktree <slug>` from the root checkout, which stays on `main` (#1070).
- Before a push: `just check` (lint, versions, recipes, TS tests); Rust: `just rust-test <filter>`.

# Gotchas

- Prove a guard with `just mutate`, never a hand edit: it refuses a pattern that matches nothing and restores the file (#1075).
- Never plain `cargo test`, in `just mutate` too: tests that redirect fd 1 and 2 break each other in one process, on `main` as well; `cargo nextest run` gives each its own.
- A flaky or timing-out test is a defect: fix it or quarantine it behind an issue, never skip it or trust a green re-run (#841, #1160).
- PR CI only lints the darwin CoreML and `system_kokoro` code: run their tests with `just ane-tests` on an arm64 Mac after `kesha install --tts en`.
- From a source checkout, `kesha install` asks for main's unreleased engine version: pass `--engine-version` a published release, as `.github/scripts/install-kesha-backend.sh` does.
- Every Greptile finding but a P3 turns CI red until its thread has a reply or is resolved; resolving does not re-run the check. Its confidence score clears none (#1065).
