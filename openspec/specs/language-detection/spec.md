# Language Detection Specification

## Purpose

Language detection answers the question "what language is this?" for both
audio files and plain text. Ira uses it in pipelines to route transcripts by
language. Sona uses the JSON output fields to tag structured results. Maks
gets a `[lang: ru, confidence: 1.00]` trailer on `--format transcript` output
without thinking about it.

Two independent sub-capabilities exist:

- **Language detection (audio)** — ECAPA-TDNN VoxLingua107 ONNX model;
  analyzes only the first 10 s of audio; returns `{code, confidence}`.
- **Language detection (text)** — macOS `NLLanguageRecognizer` via the
  `kesha-textlang` Sidecar (or legacy `swift -e` fallback); returns
  `{code, confidence}`; macOS only. Off macOS the CLI still reports a text
  language in transcription output, from its own `tinyld` fallback.

Both sub-capabilities are also called automatically during transcription when
structured output is requested (see the transcription spec for how results
surface in JSON/TOON/transcript-format output).

## Non-Goals

- The Engine's text detection is not available on Linux or Windows; the
  `detect-text-lang` subcommand returns an error there. Transcription output is
  not affected — the CLI falls back to `tinyld` and still reports a
  `textLanguage`.
- The audio model analyzes only the first 10 s; it does not summarize language
  across a full recording.
- Language detection does not translate or re-transcribe in a different
  language; it only identifies.
- The CLI-side `tinyld` text fallback is a best-effort safety net when the
  Engine text-lang call fails or is unavailable; it names itself in
  `textLanguage.source` and its confidence is not on the Engine's scale, so the
  two are not comparable.

## Requirements

### Requirement: Audio language detection returns a language code and confidence

The Engine's `detect-lang` subcommand SHALL accept one audio file path, run
the ECAPA-TDNN VoxLingua107 model on the first 10 s of audio, and print a
single-line JSON object `{"code":"<BCP-47-ish>","confidence":<float>}` to
stdout. Progress and errors go to stderr.

#### Scenario: Ira identifies the language of a call recording

- GIVEN the Lang-ID model is installed and `call.ogg` contains Russian speech
- WHEN Ira runs `kesha-engine detect-lang call.ogg`
- THEN stdout is `{"code":"ru","confidence":0.97}` (exact value varies)
- AND the process exits 0

#### Scenario: Audio file does not exist

- WHEN Ira runs `kesha-engine detect-lang missing.ogg`
- THEN an error naming the missing file is printed to stderr
- AND the process exits 1
- AND the error fires before the model is consulted (input validation first)

#### Scenario: Lang-ID model not installed

- GIVEN the Lang-ID model is absent from the Model cache
- WHEN Ira runs `kesha-engine detect-lang call.ogg` on a valid audio file
- THEN the Engine reports `E_MODEL_MISSING` and suggests `kesha install`
- AND the process exits 1

> *Technical Note — model: ECAPA-TDNN VoxLingua107, 107 languages, first-10-s
> window. Source: `rust/src/lang_id.rs::MAX_SECONDS` = 10.0 and
> `rust/src/audio.rs::load_audio_truncated`. ONNX input: `"waveform"`
> `[1, samples]` float32; output: `"language_probs"` `[1, 107]` float32. Error
> code: `E_MODEL_MISSING` from `rust/src/errors.rs`. CLI dispatch:
> `rust/src/cli/detect_lang.rs`.*

### Requirement: Text language detection returns a language code and confidence on macOS

The Engine's `detect-text-lang` subcommand SHALL accept a text argument, pass
it to the `kesha-textlang` Sidecar (or the legacy `swift -e` path when the
sidecar is absent), and print `{"code":"<code>","confidence":<float>}` to
stdout. The subcommand SHALL fail with an error on non-macOS platforms. It
SHALL fail with an error when the text is empty or whitespace-only.

#### Scenario: Sona identifies the language of a transcript fragment

- GIVEN the engine runs on macOS
- WHEN Sona runs `kesha-engine detect-text-lang "Привет, как дела?"`
- THEN stdout is `{"code":"ru","confidence":0.99}` (value varies)
- AND the process exits 0

#### Scenario: Empty text is rejected

- WHEN Ira runs `kesha-engine detect-text-lang "   "`
- THEN an error `detect-text-lang requires non-empty text` is printed to stderr
- AND the process exits 1

#### Scenario: Non-macOS platform

- GIVEN `kesha-engine` is the Linux ONNX build
- WHEN Ira runs `kesha-engine detect-text-lang "hello"`
- THEN the Engine reports that `detect-text-lang` is only available on macOS
- AND the process exits 1

> *Technical Note — empty-text guard: `rust/src/cli/detect_text_lang.rs::run`.
> Non-macOS error: `rust/src/text_lang.rs::detect_text_language`. Sidecar
> path (`system_text_lang` feature):
> `rust/src/text_lang.rs::detect_text_language`; resolves `kesha-textlang`
> sibling-of-exe first, then build-time `OUT_DIR` fallback. Legacy `swift -e`
> path (no feature): `rust/src/text_lang.rs::detect_text_language`.*

### Requirement: Text language falls back to `tinyld` and names its source

When the Engine text-lang call fails or is unavailable, which is every non-macOS platform, the CLI SHALL use its `tinyld` result instead. `textLanguage` SHALL carry a `source` field naming the detector behind it, `"engine"` or `"tinyld"`, and its `confidence` SHALL NOT be compared across sources. `audioLanguage` has one source and carries no such field.

#### Scenario: Ira's Mac uses the Engine detector

- GIVEN Ira runs on macOS with the Engine's text detection available
- WHEN Ira runs `kesha --json call.ogg`
- THEN `textLanguage.source` is `"engine"` and `textLanguage.confidence` is the Engine's score
- AND `audioLanguage` has no `source` field

#### Scenario: The Engine text call fails on macOS

- GIVEN Ira runs on macOS and the Engine text-lang call fails
- WHEN Ira runs `kesha --json call.ogg`
- THEN `textLanguage.source` is `"tinyld"` with `tinyld`'s own score
- AND the process exits 0

> *Technical Note — the scores are on different scales: `NLLanguageRecognizer`'s
> probability for `"engine"`, `tinyld`'s n-gram accuracy for `"tinyld"`. Sources:
> `src/engine.ts::detectTextLanguageEngine` and
> `src/language-routing.ts::detectTextLanguageFallback`.*

### Requirement: A long transcript is cut to what the Engine's text detection accepts

From a transcript over 20,000 bytes the CLI SHALL drop leading whitespace and send the Engine's text detection at most the first 20,000 bytes of the rest, cut between characters. A shorter transcript SHALL go unchanged.

#### Scenario: Sona transcribes a long meeting on macOS

- GIVEN Sona runs on macOS and the transcript of `meeting.ogg` is 54,000 bytes
- WHEN Sona runs `kesha --json meeting.ogg`
- THEN `textLanguage.source` is `"engine"`
- AND stderr has no `Text language detection failed` warning

> *Technical Note — the Engine refuses more than
> `rust/src/cli/detect_text_lang.rs::MAX_STDIN_BYTES` with `E_TEXT_TOO_LONG`;
> `src/engine.ts::textLangSample` cuts to it.*

### Requirement: Only a confident detection names `lang`

The top-level `lang` SHALL NOT be named by a `tinyld` guess whose confidence is below 0.5; an Engine text result is not floored. `audioLanguage` SHALL name `lang` when the unsupported-language warning fires, or when no text result did and its confidence is at least 0.5; otherwise `lang` is `""`. A floored guess stays unchanged in `textLanguage` or `audioLanguage`, and `--verbose` marks its line "below the 0.5 floor, ignored for lang".

#### Scenario: A confident tinyld guess names the language

- GIVEN Sona runs on Linux and `tinyld` scores the transcript `de` at 0.9
- WHEN Sona runs `kesha --json de.ogg`
- THEN `lang` is `de`, taken from `textLanguage`

#### Scenario: A weak Engine text result still names the language

- GIVEN Ira runs on macOS and the Engine scores a short transcript `fr` at 0.3
- WHEN Ira runs `kesha --json --verbose fr.ogg`
- THEN `lang` is `fr`, because the floor applies only to `tinyld`
- AND stderr's `Text language` line carries no floor mark

#### Scenario: Speech Kesha cannot transcribe is named by the audio

- GIVEN Parakeet is the only speech model
- WHEN Maks runs `kesha --json --verbose memo.ogg`, audio lang-id finds `zh` at 0.99 and the Engine calls the unreliable text `vi` at 0.63
- THEN `lang` is `zh` and stderr carries the unsupported-language warning

#### Scenario: Silence stays out of `lang`

- GIVEN `silence.wav` holds no speech, so audio lang-id returns its no-signal prior `nn` at 0.27
- WHEN Maks runs `kesha --json --verbose silence.wav`
- THEN `lang` is `""` and `audioLanguage` still reports `nn` at 0.27

> *Technical Note — an Engine text result is not floored because its
> probability is on another scale than `tinyld`'s. Source:
> `LANG_CONFIDENCE_FLOOR` and `routeLanguage` in `src/language-routing.ts`.*

### Requirement: Audio language detection runs for routing or on request

Without `--lang`, `kesha <file>` and `kesha serve` SHALL run Language detection (audio) when GigaAM or Cohere is installed and neither `--asr` nor `KESHA_ASR` names the model, and `kesha <file>` SHALL also run it when `--verbose` asks. In every other run, and always with `--lang`, it SHALL not run. The output format SHALL not decide it. `--json` and `--toon` SHALL carry the result as `audioLanguage` whenever it ran and found a language.

#### Scenario: Only Parakeet is installed

- GIVEN neither GigaAM nor Cohere is installed
- WHEN Ira runs `kesha note.ogg`, `kesha --json note.ogg` or `kesha --format transcript note.ogg`
- THEN no Language detection (audio) runs, and the JSON result has no `audioLanguage`

#### Scenario: Ira asks for the language

- GIVEN neither GigaAM nor Cohere is installed
- WHEN Ira runs `kesha --json --verbose note.ogg`
- THEN the result has `audioLanguage`, and stderr has the `Audio language` line

#### Scenario: The routing needs the language

- GIVEN GigaAM is installed
- WHEN Maks runs `kesha note.ogg`, and then `kesha --json note.ogg`
- THEN each run detects the language once, and the JSON result has `audioLanguage`

#### Scenario: The model is named

- WHEN Maks runs `kesha --json --asr gigaam note.ogg` or `kesha --json --asr parakeet note.ogg` on Russian speech
- THEN no Language detection (audio) runs, the result has no `audioLanguage`, and `lang` is `ru`, from the text
- AND with `--verbose` added, the detection runs and the result has `audioLanguage`

#### Scenario: The language is named

- WHEN Ira runs `kesha --json --verbose --lang ru note.ogg`
- THEN no Language detection (audio) runs, and stderr has no `Audio language` line

> *Technical Note — `kesha <file>` sends `--lang-id` for `--verbose` without `--lang` (`src/cli/main.ts`); `uploadFlags` in `src/serve/resident.ts` never does; the routing's own detection is `route` in `rust/src/cli/transcribe.rs`.*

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

### Requirement: Transcription output carries the detected languages

The CLI SHALL populate language fields in transcription output whenever any of
`--verbose`, `--json`, `--toon`, or `--format transcript` is active
(the `wantsLangId` condition):

- `--format transcript` appends `[lang: <code>, confidence: <n>]` to the
  transcript text, with the `lang` of JSON.
- `--json` / `--toon` include `lang`, and language detection sub-fields in
  each result object; `audioLanguage` only when Language detection (audio) ran.

#### Scenario: Maks checks language on a voice note

- WHEN Maks runs `kesha --format transcript note.ogg`
- THEN the output ends with a `[lang: ru, confidence: 1.00]` trailer
- AND no error is printed to stderr

#### Scenario: Sona reads language fields from JSON

- WHEN Sona runs `kesha --json call.ogg`
- THEN the result object includes a `lang` string field and the process exits 0

#### Scenario: Sona tells a fallback detection from an unsure one

- GIVEN Sona runs on Linux, where the Engine has no text detection
- WHEN Sona runs `kesha --json call.ogg`
- THEN `textLanguage.source` is `"tinyld"` and `textLanguage.confidence` is
  `tinyld`'s own score, not a placeholder `0`
- AND the same command on macOS reports `textLanguage.source` `"engine"`, so a
  genuinely unsure Engine detection is distinguishable from a fallback one

#### Scenario: A weak tinyld guess does not name the language

- GIVEN Sona runs on Linux and `hi.ogg` transcribes to two words that
  `tinyld` scores `ber` at 0.33
- WHEN Sona runs `kesha --json --verbose hi.ogg`
- THEN `lang` is `""` while `textLanguage` still reports `ber` at 0.33 from
  `tinyld`
- AND stderr's `Text language` line says the guess was below the 0.5 floor
  and ignored for lang
- AND `kesha --format transcript hi.ogg` prints the text with no `[lang: …]`
  trailer

#### Scenario: Silence gets no nationality

- GIVEN `silence.wav` holds no speech, so audio lang-id returns its prior
  (`nn` at 0.27) and the transcript is empty
- WHEN Maks runs `kesha --json --verbose silence.wav`
- THEN `lang` is `""` while `audioLanguage` still reports `nn` at 0.27
- AND stderr's `Audio language` line says the guess was below the 0.5 floor
  and ignored for lang

#### Scenario: Confident audio backs a weak text guess

- GIVEN Sona runs on Linux, `tinyld` scores the short transcript below 0.5
  and audio lang-id returns `en` at 0.99
- WHEN Sona runs `kesha --json --verbose call.ogg`
- THEN `lang` is `en`, taken from `audioLanguage`

#### Scenario: Only the text can name the language

- GIVEN Sona runs on Linux with Parakeet alone, and `tinyld` scores the transcript below 0.5
- WHEN Sona runs `kesha --json call.ogg`
- THEN `lang` is `""` and the result has no `audioLanguage`

> *Technical Note — `wantsLangId` trigger: `src/cli/main.ts`. `tinyld`
> fallback: `detectTextLanguageFallback` in `src/language-routing.ts`, reading the top
> `detectAll` entry's `accuracy` and tagging it `source: "tinyld"`. Text-lang
> engine call: `detectTextLanguageEngine`, tagged `source: "engine"` at the
> call site. Shape: `TextLangDetectResult` in `src/types.ts` (#941). Floor: `LANG_CONFIDENCE_FLOOR` and `routeLanguage` in
> `src/language-routing.ts`.*

## Open Issues

- The 10 s audio window means accent-switched recordings (language changes
  after the first 10 s) may be mis-identified. No plan to extend the window
  today.
