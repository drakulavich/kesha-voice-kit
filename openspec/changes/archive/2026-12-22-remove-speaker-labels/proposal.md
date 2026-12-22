Tracking issue: #1862
Consult: none: the user decided to remove the feature

## Why

Kesha is for talking with agents by voice, and nobody will use it to transcribe meetings of several people (the maintainer's decision, 2026-12-22). Speaker labels work on Apple Silicon only, are still a preview, and no agent path asks for them. They cost 1,536 lines in `rust/src/transcribe/diarize.rs`, a spec of 13 requirements, and a special case in the routing for every new speech model.

## What Changes

- **BREAKING**: `--speakers`, `kesha install --diarize` and `kesha init --diarize` are gone. Passing one exits 2 with an error that says speaker labels were removed in 2.13.0.
- **BREAKING**: `transcribe({ speakers })`, `install({ diarize })` and the `speaker` field of a Segment leave the Core API; the `speaker` field leaves the MCP tool.
- **BREAKING**: the Engine loses `transcribe --speakers`, `install --diarize`, the feature `transcribe.diarize`, the Error code `E_DIARIZE_TIMEOUT` and the four `KESHA_DIARIZE_*` variables.
- The next `kesha install` deletes the speaker-label model an earlier version left on disk.
- The routing loses its `--speakers` cases and nothing else.

## Non-goals

- A deprecation period, a hidden flag or a replacement for speaker labels.
- `--timestamps`, word timings, VAD and its two install paths (`--vad`, `--gigaam`), the three routing steps, TTS.
- The published Engines' recorded capabilities in `tests/fixtures/capabilities/`: the nightly job records them again after the release.

## Capabilities

### Modified Capabilities

- `speaker-diarization`: removed whole; the archive step deletes the directory.
- `cli-shell-integration`: the error for the two removed options.
- `installation`: no `--diarize`; any install removes the old model.
- `engine-contract`: one feature, one Error code and four variables fewer; the scenarios that used diarization as their example use Cohere or `record --live`.
- `transcription`: routing without `--speakers`.
- `programmatic-api`, `mcp-server`, `local-server`, `diagnostics`: the options, fields and report rows go.

Eight requirements only lose scenarios, which OpenSpec does not allow in a MODIFIED block, so each is replaced by one with a new name and is otherwise unchanged.

## Impact

- Engine: `rust/src/transcribe/diarize.rs`, `rust/tests/diarize_e2e.rs`, the Cargo feature `system_diarize`, and its arms in `models/`, `cli/`, `protocol/`, `fluid_stdout.rs`.
- CLI: `src/engine.ts`, `src/engine-install.ts`, `src/install-plan.ts`, `src/cli/{main,install,init,options}.ts`, `src/doctor.ts`, `src/status.ts`, `src/fluid-roots.ts`, `src/lib.ts`, completions, the man page.
- CI: the release smoke's check for `transcribe.diarize`, the diarize filter of the CoreML lane.
- Docs: README, `SKILL.md`, `CONTRIBUTING.md`, `NOTICES.md`, `docs/`, the issue template, CHANGELOG.
- #1855 (speaker labels with GigaAM) closes as not planned.
