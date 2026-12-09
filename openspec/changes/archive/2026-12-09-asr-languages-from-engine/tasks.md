## 1. Engine

- [x] 1.1 Parakeet's languages as `asr_languages()` in `rust/src/models/manifest.rs`; `asr.models` in `describe` with each model's languages and Cohere's state
- [x] 1.2 `transcribe --lang-id`: lang-id in process, reused from routing, `language` in the `asr` event; `transcribe.lang_id` feature

## 2. CLI

- [x] 2.1 `describeToCapabilities` reads `asr.models`
- [x] 2.2 `kesha` passes `--lang-id` when `wantsLangId` and the Engine has `transcribe.lang_id`; no `detect-lang` spawn then
- [x] 2.3 The warning and the Cohere hint read `describe`; `ASR_LANGUAGES`, `COHERE_ONLY_LANGUAGES` and `SHARED_LANGUAGES` go

## 3. Definition of Done

- [x] 3.1 `openspec validate asr-languages-from-engine --strict` passes
- [x] 3.2 `grep -cE 'ASR_LANGUAGES|COHERE_ONLY_LANGUAGES|SHARED_LANGUAGES' src/language-routing.ts src/asr-routing.ts` prints 0 for both files
- [x] 3.3 `cd rust && cargo nextest run describe_publishes_asr_languages` passes in CI: Parakeet's 25 codes, and Cohere's 14 on the CoreML build
- [x] 3.4 `bun test tests/unit/cli.test.ts -t "no detect-lang process"` passes: a fake Engine that logs its argv sees one `transcribe … --lang-id` and no `detect-lang` for `kesha --json note.ogg`
- [x] 3.5 `bun test tests/unit/language-routing.test.ts -t "languages from describe"` passes: with audio at 0.99, a language added only to a fake `describe` stops the warning; audio at 0.90 never warns; text `en` at 0.6 keeps it off
- [x] 3.6 `bun run check:fast` and CI green

## 4. Archive

- [x] 4.1 Drop the Open Issue "Audio language detection is skipped for transcripts over 10 minutes" from `openspec/specs/transcription/spec.md`: a current Engine reports the audio language for any duration
