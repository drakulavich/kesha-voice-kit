Tracking issue: #1864
Consult: none: the user decided to remove the feature

## Why

Kesha is the ears and the voice of an agent, and an agent in a conversation needs the text of a voice message, not when each word was said (the maintainer's decision, 2026-12-22). Timestamps serve subtitles and the editing of recordings, which Kesha is not for. They cost a second Transcription path, two Engine features, word timing code in every Backend, a parameter of the MCP tool and a field of every structured output.

## What Changes

- **BREAKING**: `--timestamps` is gone. Passing it exits 2 with an error that says timestamps were removed in 2.13.0.
- **BREAKING**: `segments`, with its word timings, leaves `--json`, `--toon`, the Core API and the MCP tool `transcribe_audio`; the option `timestamps` and the types `TranscriptionSegment` and `WordTiming` leave the Core API, the parameter `timestamps` leaves the MCP tool.
- **BREAKING**: the Engine loses `transcribe --json` and the features `transcribe.segments` and `transcribe.words`. Its `transcribe` prints the text, as it does today without `--json`.
- An older Engine without `transcribe.lang_id` is asked for the audio language whatever the length of the file. The 10-minute limit read the length from Segments, so it worked only with `--timestamps`.

The transcript text does not change for any input.

## Non-goals

- A deprecation period, a hidden flag or a replacement for timestamps.
- How the Engine cuts long audio (VAD windows, fixed windows and the trim at their seams), `--vad`, `--no-vad`, `--itn`, `--format transcript`, `record --live`, `kesha serve`, the three routing steps.
- When the audio language is asked for: #1860 changes that.
- Rendering the README demo video again. Its source types the command without the flag; the rendered files need a release build of the video crate.
- The published Engines' recorded capabilities in `tests/fixtures/capabilities/`: the nightly job records them again after the release.

## Capabilities

### Modified Capabilities

- `cli-shell-integration`: the error for the removed option.
- `transcription`: no Segments in the output; `--itn` reads the whole transcript.
- `programmatic-api`, `mcp-server`: the option, the field and the types go.
- `engine-contract`: one flag and two features fewer.
- `language-detection`: the 10-minute limit goes.
- `audio-ingest`: nothing requires a measured duration any more.

Five requirements lose scenarios, which OpenSpec does not allow in a MODIFIED block, so each is replaced by one with a new name.

## Impact

- Engine: `rust/src/transcribe/{mod,itn}.rs`, `rust/src/backend/{mod,onnx,gigaam,fluidaudio,cohere}.rs`, `rust/src/cli/{args,transcribe}.rs`, `rust/src/{capabilities,audio,main,transcribe_loop}.rs`.
- CLI: `src/cli/{main,options}.ts`, `src/engine.ts`, `src/transcribe.ts`, `src/lib.ts`, `src/types.ts`, `src/mcp/tools.ts`, `src/serve/server.ts`, completions, the man page.
- Docs: README, `SKILL.md`, `CONTRIBUTING.md`, `docs/{stt,api,openclaw,use-cases,errors}.md`, the bug report template, the demo video's source, CHANGELOG.
