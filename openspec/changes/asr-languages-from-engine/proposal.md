## Why

The CLI decides which languages Kesha can transcribe from two lists it keeps by hand. `ASR_LANGUAGES` in `src/language-routing.ts` (Parakeet's 25 languages) drives the unsupported-language warning. `COHERE_ONLY_LANGUAGES` and `SHARED_LANGUAGES` in `src/asr-routing.ts` copy `COHERE_ONLY` and `SHARED` in `rust/src/cli/transcribe.rs`. When a model or a language is added on one side only, the CLI warns about audio the Engine transcribed or says nothing about audio it could not. #1673 moved the model choice into the Engine for this reason, and these lists are what remains on the CLI side. The CLI also starts a separate `detect-lang` process for the audio language, even though the Engine that just transcribed the file holds the lang-id model.

## What Changes

- `describe` publishes each speech model's languages under `asr.models`: `[{"name":"parakeet","languages":[…25 codes]},{"name":"cohere","languages":[…14 codes],"state":"installed"}]`. Parakeet's list moves from the CLI into the Engine (`rust/src/models/manifest.rs`, next to `tts_languages`).
- `kesha-engine transcribe --lang-id` runs Audio language detection inside the same process. The `asr` event then always carries `language` when lang-id found one.
- The CLI passes `--lang-id` whenever it wants the audio language today (`wantsLangId`), reads it from the `asr` event, and starts no `detect-lang` process. The unsupported-language warning and its `kesha install --cohere` hint read the languages from `describe`.
- `src/language-routing.ts` and `src/asr-routing.ts` hold no language list.

## Non-goals

- Changing which languages each model supports, or the warning's wording and thresholds (0.95 audio, 0.5 text).
- Running lang-id on a plain `kesha file.ogg` that asks for no language. The CLI asks for it in the same cases as today.
- Text language detection (`detect-text-lang`) stays a separate call.
- An Engine without `transcribe.lang_id` (only `--engine-version <older>` gives one) keeps today's `detect-lang` process. That Engine's `describe` has no `asr.models`, so the warning there names no languages and gives no Cohere hint.

## Capabilities

### Modified Capabilities

- `language-detection`: audio lang-id runs in the transcribing Engine; the long-transcript skip applies only to an older Engine.
- `transcription`: the unsupported-language warning reads the Engine's languages.

## Impact

- Engine: `rust/src/capabilities.rs`, `rust/src/protocol/describe.rs`, `rust/src/models/manifest.rs`, `rust/src/cli/{args,transcribe}.rs`, `rust/src/protocol/events.rs`.
- CLI: `src/language-routing.ts`, `src/asr-routing.ts`, `src/cli/main.ts`, `src/transcribe.ts`, `src/engine.ts`, `src/engine-health.ts` (`describeToCapabilities`).
- Docs: `docs/languages.md` is generated from, or checked against, `describe`'s lists.
