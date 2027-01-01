Tracking issue: #2041

## Why

GigaAM drops whole phrases when one pass holds speech on both sides of a long pause. In a 300 s recording of ten joined clips 6 of 43 phrases were lost, and a 19 s file of three phrases lost the last one. The upstream fp32 model loses the same text on the same audio, so the input and the decoder are right: what Kesha can change is what one pass holds.

## What Changes

- On GigaAM speech is cut at every pause longer than 1 second, besides the limit of 20 seconds a piece.
- This holds for audio of up to 30 seconds too, which went to the model whole. Without such a pause, without speech, or when VAD cannot run, it still goes whole.

## Non-goals

- Parakeet and Cohere.
- `--no-vad`: up to 30 seconds it stays a single pass.
- Phrases the model drops with no long pause near them.

## Capabilities

### Modified Capabilities

- `transcription`: where speech is cut for GigaAM.

## Impact

- Engine: `transcribe_gigaam` and `pack_vad_windows` in `rust/src/transcribe/mod.rs`. No new flag, Error code or event.
- Time: one VAD run on a file of up to 30 seconds.
- Docs: `docs/languages.md`, `docs/stt.md`, `docs/vad.md`, `docs/decision-log.md`, CHANGELOG.
