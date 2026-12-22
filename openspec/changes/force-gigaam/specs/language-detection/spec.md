## MODIFIED Requirements

### Requirement: Audio language detection is skipped for long transcripts

With GigaAM named by `--asr` or `KESHA_ASR`, the CLI SHALL ask for no Language detection (audio), and the
result SHALL have no `audioLanguage`. Otherwise, with an Engine that lacks `transcribe.lang_id`, the CLI SHALL skip the Language detection (audio)
call and log a diagnostic when the estimated transcript duration exceeds
10 minutes (600 s). With an Engine that has it, the CLI SHALL get the audio language from the
transcribing Engine for any duration. Either way the transcription completes; without an audio result the language
fields come from the text-language result or `tinyld`.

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

#### Scenario: Maks named GigaAM

- WHEN Maks runs `kesha --json --asr gigaam note.ogg` on Russian speech
- THEN no Language detection (audio) runs and the result has no `audioLanguage`
- AND `lang` is `ru`, from the text

#### Scenario: The expected language with GigaAM named

- WHEN Ira runs `kesha --asr gigaam --lang en note.ogg` on Russian speech
- THEN the transcript is printed, stderr carries the language-mismatch warning from the text, and the process exits 0

> *Technical Note — threshold: `AUDIO_LANG_ID_LONG_AUDIO_THRESHOLD_SECONDS =
> 10 * 60` (600 s), guard `shouldRunAudioLanguageDetection` in
> `src/cli/main.ts`, used only on the `detect-lang` fallback. In-process
> lang-id: `transcribe --lang-id` in `rust/src/cli/transcribe.rs`, result in the
> `asr` event (`rust/src/protocol/events.rs`). Audio lang-id is wanted when any of
> `--lang`, `--verbose`, `--json`, `--toon`, or `--format transcript` is
> active (`wantsLangId`, `src/cli/main.ts`) and GigaAM is not named.*
