## ADDED Requirements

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

#### Scenario: An upload

- GIVEN `kesha serve` runs with Parakeet as the only speech model
- WHEN Orca uploads a WAV
- THEN no Language detection (audio) runs, as for `kesha <file>`

> *Technical Note — `kesha <file>` sends `--lang-id` for `--verbose` without `--lang` (`src/cli/main.ts`); `uploadFlags` in `src/serve/resident.ts` never does; the routing's own detection is `route` in `rust/src/cli/transcribe.rs`.*

### Requirement: A requested audio language detection has a length limit only on an older Engine

An Engine with `transcribe.lang_id` SHALL report the audio language `--verbose` asks for whatever the duration. With an Engine without it, the CLI SHALL skip that detection, with a diagnostic, when the transcript is over 10 minutes (600 s). The transcription completes either way; without an audio result the language fields come from the text.

#### Scenario: Ira transcribes a 90-minute lecture with --json

- GIVEN a 90-minute audio file and an Engine without `transcribe.lang_id`
- WHEN Ira runs `kesha --json --verbose lecture.mp3`
- THEN the Engine audio lang-id call is skipped
- AND a `skip lang_id_audio` diagnostic is emitted to stderr naming the
  threshold
- AND the JSON result still includes a `lang` field (populated from text-lang
  or `tinyld`)
- AND the process exits 0

#### Scenario: Ira transcribes the same lecture on a current Engine

- GIVEN a 90-minute audio file and an Engine with `transcribe.lang_id`
- WHEN Ira runs `kesha --json --verbose lecture.mp3`
- THEN one Engine process transcribes it and reports the audio language in its `asr` event
- AND no `detect-lang` process starts

> *Technical Note — threshold: `AUDIO_LANG_ID_LONG_AUDIO_THRESHOLD_SECONDS =
> 10 * 60` (600 s), guard `shouldRunAudioLanguageDetection` in
> `src/cli/main.ts`, used only on the `detect-lang` fallback. In-process
> lang-id: `transcribe --lang-id` in `rust/src/cli/transcribe.rs`, result in the
> `asr` event (`rust/src/protocol/events.rs`). When the detection
> is asked for: "Audio language detection runs for routing or on request".*

### Requirement: Transcription output carries the detected languages

The CLI SHALL populate language fields in transcription output whenever any of
`--verbose`, `--json`, `--toon`, or `--format transcript` is active
(the `wantsLangId` condition):

- `--format transcript` appends `[lang: <code>, confidence: <n>]` to the
  transcript text.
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

## MODIFIED Requirements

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

## REMOVED Requirements

### Requirement: Audio language detection is skipped for long transcripts

**Reason**: `--json` and `--lang` no longer ask for the detection (#1854, #1856), so four of its six scenarios are gone.
**Migration**: when it runs is "Audio language detection runs for routing or on request"; the limit is "A requested audio language detection has a length limit only on an older Engine".

### Requirement: Language detection results surface in transcription output

**Reason**: three of its scenarios compared `--lang` with the detected language, which nothing does any more (#1854).
**Migration**: the other six are in "Transcription output carries the detected languages".

### Requirement: `--lang` matches on the primary language subtag

**Reason**: nothing is compared with `--lang` any more (#1854).
**Migration**: `transcription`, "`--lang` is final", says how the code is read; a three-letter code such as `eng` is refused there.
