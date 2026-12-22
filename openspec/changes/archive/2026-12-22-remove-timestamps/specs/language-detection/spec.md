## ADDED Requirements

### Requirement: A requested audio language detection runs whatever the length

An Engine with `transcribe.lang_id` SHALL report the audio language `--verbose` asks for with the Transcription. For one without it the CLI SHALL start `detect-lang`. Neither depends on the duration. Without an audio result the language fields come from the text.

#### Scenario: Ira asks for the language of a 90-minute lecture on an older Engine

- GIVEN a 90-minute audio file and an Engine without `transcribe.lang_id`
- WHEN Ira runs `kesha --json --verbose lecture.mp3`
- THEN the CLI runs `detect-lang` once, and the result has its `audioLanguage`
- AND the process exits 0

#### Scenario: Ira transcribes the same lecture on a current Engine

- GIVEN a 90-minute audio file and an Engine with `transcribe.lang_id`
- WHEN Ira runs `kesha --json --verbose lecture.mp3`
- THEN one Engine process transcribes it and reports the audio language in its `asr` event
- AND no `detect-lang` process starts

> *Technical Note — the `detect-lang` fallback is in `src/cli/main.ts::detectLanguages`; the detector hears
> 10 seconds and the decoder stops a second later (`rust/src/audio.rs::load_audio_truncated`), so the length costs little. In-process
> lang-id: `transcribe --lang-id` in `rust/src/cli/transcribe.rs`, result in the
> `asr` event (`rust/src/protocol/events.rs`). When the detection
> is asked for: "Audio language detection runs for routing or on request".*

## REMOVED Requirements

### Requirement: A requested audio language detection has a length limit only on an older Engine

**Reason**: the 10-minute limit read the length from Segments, so it worked only with `--timestamps`, which is gone (#1864).
**Migration**: "A requested audio language detection runs whatever the length"; a run without `--timestamps` behaves as before.
