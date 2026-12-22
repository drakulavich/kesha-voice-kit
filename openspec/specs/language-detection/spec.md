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

### Requirement: Audio language detection is skipped for long transcripts

With GigaAM named by `--asr` or `KESHA_ASR`, the CLI SHALL ask for no Language detection (audio), and the result has no `audioLanguage`. Otherwise an Engine with `transcribe.lang_id` reports the audio language for any duration, and without it the CLI skips the detection, with a diagnostic, when the transcript is over 10 minutes (600 s). The transcription completes either way; without an audio result the language fields come from the text.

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

### Requirement: Language detection results surface in transcription output

The CLI SHALL populate language fields in transcription output whenever any of
`--lang`, `--verbose`, `--json`, `--toon`, or `--format transcript` is active
(the `wantsLangId` condition):

- `--format transcript` appends `[lang: <code>, confidence: <n>]` to the
  transcript text.
- `--json` / `--toon` include `lang`, and language detection sub-fields in
  each result object.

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

#### Scenario: --lang mismatch triggers a warning, not a failure

- GIVEN `ru.ogg` contains Russian speech detected with confidence above 0.8
- WHEN Ira runs `kesha --lang en ru.ogg`
- THEN the transcript is still printed and the process exits 0
- AND stderr carries a language-mismatch warning

#### Scenario: Russian detected as Belarusian does not warn

- GIVEN `note.ogg` contains Russian speech that audio lang-id calls `be` at 0.88
- WHEN Ira runs `kesha --json --lang ru note.ogg`
- THEN `audioLanguage` still reports `be` at 0.88
- AND stderr carries no language-mismatch warning from the audio

#### Scenario: A weak tinyld guess does not name the language

- GIVEN Sona runs on Linux and `hi.ogg` transcribes to two words that
  `tinyld` scores `ber` at 0.33
- WHEN Sona runs `kesha --json --verbose hi.ogg`
- THEN `lang` is `""` while `textLanguage` still reports `ber` at 0.33 from
  `tinyld`
- AND stderr's `Text language` line says the guess was below the 0.5 floor
  and ignored for lang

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
- WHEN Sona runs `kesha --json call.ogg`
- THEN `lang` is `en`, taken from `audioLanguage`

#### Scenario: A regional --lang matches its primary language

- GIVEN `note.ogg` contains English speech
- WHEN Ira runs `kesha --lang en-US note.ogg` (or `--lang EN`, or `--lang en_us`)
- THEN no language-mismatch warning is printed
- AND the process exits 0

> *Technical Note — `wantsLangId` trigger: `src/cli/main.ts`. `tinyld`
> fallback: `detectTextLanguageFallback` in `src/cli/main.ts`, reading the top
> `detectAll` entry's `accuracy` and tagging it `source: "tinyld"`. Text-lang
> engine call: `detectTextLanguageEngine`, tagged `source: "engine"` at the
> call site. Shape: `TextLangDetectResult` in `src/types.ts` (#941). `--lang`
> matching: `primaryLanguageSubtag` and `checkLanguageMismatch` in
> `src/cli/main.ts`. Floor: `LANG_CONFIDENCE_FLOOR` and `routeLanguage` in
> `src/language-routing.ts`.*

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

### Requirement: Only a confident detection names `lang`

The top-level `lang` SHALL NOT be named by a `tinyld` guess whose confidence is below 0.5; an Engine text result is not floored. `audioLanguage` SHALL name `lang` only when no text result did and its confidence is at least 0.5; otherwise `lang` is `""`. A floored guess stays unchanged in `textLanguage` or `audioLanguage`, and `--verbose` marks its line "below the 0.5 floor, ignored for lang".

#### Scenario: A confident tinyld guess names the language

- GIVEN Sona runs on Linux and `tinyld` scores the transcript `de` at 0.9
- WHEN Sona runs `kesha --json de.ogg`
- THEN `lang` is `de`, taken from `textLanguage`

#### Scenario: A weak Engine text result still names the language

- GIVEN Ira runs on macOS and the Engine scores a short transcript `fr` at 0.3
- WHEN Ira runs `kesha --json --verbose fr.ogg`
- THEN `lang` is `fr`, because the floor applies only to `tinyld`
- AND stderr's `Text language` line carries no floor mark

#### Scenario: Silence stays out of `lang`

- GIVEN `silence.wav` holds no speech, so audio lang-id returns its no-signal prior `nn` at 0.27
- WHEN Maks runs `kesha --json silence.wav`
- THEN `lang` is `""` and `audioLanguage` still reports `nn` at 0.27

> *Technical Note — an Engine text result is not floored because its
> probability is on another scale than `tinyld`'s. Source:
> `LANG_CONFIDENCE_FLOOR` and `routeLanguage` in `src/language-routing.ts`.*

### Requirement: `--lang` matches on the primary language subtag

The `--lang` comparison SHALL be case-insensitive and SHALL compare only the primary language subtag, treating `_` as `-`: `en-US`, `EN` and `en_us` all match a detected `en`. Codes are ISO 639-1; a three-letter code such as `eng` is not recognised and SHALL warn like any other mismatch. The warning quotes the code as typed.

#### Scenario: Ira passes a British English tag

- GIVEN `note.ogg` contains English speech
- WHEN Ira runs `kesha --lang EN-gb note.ogg`
- THEN no language-mismatch warning is printed
- AND the process exits 0

#### Scenario: Ira passes a three-letter code

- GIVEN `note.ogg` contains English speech
- WHEN Ira runs `kesha --lang eng note.ogg`
- THEN stderr carries a language-mismatch warning quoting `eng`
- AND the transcript is still printed and the process exits 0

> *Technical Note — `primaryLanguageSubtag` and `checkLanguageMismatch` in
> `src/cli/main.ts`.*

## Open Issues

- The 10 s audio window means accent-switched recordings (language changes
  after the first 10 s) may be mis-identified. No plan to extend the window
  today.
