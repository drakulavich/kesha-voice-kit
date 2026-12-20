Tracking issue: #1784
Consult: c-3ae21a93c2a8

## Why

With GigaAM installed, a file goes to it only when the one top label of Audio language detection is in its group at 0.5 or more. Short voice notes often miss that: of 784 private notes, 642 (82%) reach GigaAM, though nearly all seem to be Russian (12 are English by their transcripts). The votes split between Russian and Belarusian, or a short note is labelled Lithuanian. The rest are transcribed by Parakeet, which makes half as many word errors again on Russian. A person who installed GigaAM expects it to run on their Russian.

## What Changes

- The group decides, not one label: the probabilities of GigaAM's twelve languages are added up, and 0.6 or more sends the file to GigaAM.
- A file still unsure gets a second look: Parakeet transcribes the 10 seconds detection heard, and mostly Cyrillic text that is not Ukrainian or Bulgarian sends the file to GigaAM.
- The output names the model that ran and why: `asr` in `--json`, and a `--verbose` line.

## Non-goals

- Cohere's rule: the top label at 0.8 stays until its five languages are measured.
- Running both models and comparing their confidence; a prior from the person's history; a new detection model.
- Detection on speech instead of the head of the file (#1774).
- `--speakers` and `kesha record --live`: both stay as they are.

## Capabilities

### Modified Capabilities

- `transcription`: how a file without `--lang` reaches GigaAM, and what the output says about it.

## Impact

- Engine: `rust/src/lang_id.rs`, `rust/src/cli/transcribe.rs`, `rust/src/main.rs`, `rust/src/protocol/events.rs`.
- CLI: `src/engine/events.ts`, `src/transcribe.ts`, `src/types.ts`, `src/format.ts`, `src/lib.ts`, `src/cli/main.ts`.
