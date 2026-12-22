## ADDED Requirements

### Requirement: Audio language detection runs whatever the length

With GigaAM named by `--asr` or `KESHA_ASR`, the CLI SHALL ask for no Language detection (audio), and the result has no `audioLanguage`. Otherwise, when a run wants the audio language, it SHALL be asked for whatever the duration: an Engine with `transcribe.lang_id` reports it with the Transcription, and for one without it the CLI starts `detect-lang`. Without an audio result the language fields come from the text.

#### Scenario: Ira transcribes a 90-minute lecture on an older Engine

- GIVEN a 90-minute audio file and an Engine without `transcribe.lang_id`
- WHEN Ira runs `kesha --json lecture.mp3`
- THEN the CLI runs `detect-lang` once, and the result has its `audioLanguage`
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

> *Technical Note — the `detect-lang` fallback is in `src/cli/main.ts::detectLanguages`; the detector hears
> 10 seconds and the decoder stops a second later (`rust/src/audio.rs::load_audio_truncated`), so the length costs little. In-process
> lang-id: `transcribe --lang-id` in `rust/src/cli/transcribe.rs`, result in the
> `asr` event (`rust/src/protocol/events.rs`). Audio lang-id is wanted when any of
> `--lang`, `--verbose`, `--json`, `--toon`, or `--format transcript` is
> active (`wantsLangId`, `src/cli/main.ts`) and GigaAM is not named.*

## REMOVED Requirements

### Requirement: Audio language detection is skipped for long transcripts

**Reason**: the 10-minute limit read the length from Segments, so it worked only with `--timestamps`, which is gone (#1864).
**Migration**: "Audio language detection runs whatever the length"; a run without `--timestamps` behaves as before.
