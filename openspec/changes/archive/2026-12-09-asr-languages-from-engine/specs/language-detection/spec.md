## MODIFIED Requirements

### Requirement: Audio language detection is skipped for long transcripts

During transcription with an Engine that lacks `transcribe.lang_id`, the CLI SHALL skip the Language detection (audio)
call and log a diagnostic when the estimated transcript duration exceeds
10 minutes (600 s). With an Engine that has it, the CLI SHALL get the audio language from the
transcribing Engine for any duration. The transcription itself still completes; without an audio result the language
fields in the output are populated from the text-language result or the
`tinyld` fallback instead.

#### Scenario: Ira transcribes a 90-minute lecture with --json

- GIVEN a 90-minute audio file and an Engine without `transcribe.lang_id`
- WHEN Ira runs `kesha --json lecture.mp3`
- THEN the Engine audio lang-id call is skipped
- AND a `skip lang_id_audio` diagnostic is emitted to stderr naming the
  threshold
- AND the JSON result still includes a `lang` field (populated from text-lang
  or `tinyld`)
- AND the process exits 0

#### Scenario: Ira transcribes the same lecture on a current Engine

- GIVEN a 90-minute audio file and an Engine with `transcribe.lang_id`
- WHEN Ira runs `kesha --json lecture.mp3`
- THEN one Engine process transcribes it and reports the audio language in its `asr` event
- AND no `detect-lang` process starts
- AND with `--lang en` on Russian speech detected above 0.8, stderr carries the language-mismatch warning

#### Scenario: A plain transcription asks for no lang-id

- WHEN Maks runs `kesha note.ogg` with no `--lang`, `--verbose` or structured format on a current Engine
- THEN the CLI passes no `--lang-id`, so `--lang-id` adds no Language detection (audio)
- AND a CoreML Engine with Cohere installed still runs the detection its `--asr auto` routing needs

#### Scenario: Short recording triggers audio lang-id normally

- GIVEN a 3-minute voice note
- WHEN Maks runs `kesha --json note.ogg`
- THEN audio lang-id runs and the result populates the `lang` field

> *Technical Note — threshold: `AUDIO_LANG_ID_LONG_AUDIO_THRESHOLD_SECONDS =
> 10 * 60` (600 s), guard `shouldRunAudioLanguageDetection` in
> `src/cli/main.ts`, used only on the `detect-lang` fallback. In-process
> lang-id: `transcribe --lang-id` in `rust/src/cli/transcribe.rs`, result in the
> `asr` event (`rust/src/protocol/events.rs`). Audio lang-id is wanted when any of
> `--lang`, `--verbose`, `--json`, `--toon`, or `--format transcript` is
> active (`wantsLangId`, `src/cli/main.ts`).*
