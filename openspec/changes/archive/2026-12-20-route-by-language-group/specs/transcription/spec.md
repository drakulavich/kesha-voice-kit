## MODIFIED Requirements

### Requirement: Russian and eleven more languages run on GigaAM when it is installed

With GigaAM installed, on Linux, Windows and darwin-arm64, a Transcription SHALL run on GigaAM when its language is Russian, Belarusian, Kazakh, Kyrgyz, Uzbek, Tajik, Azerbaijani, Georgian, Armenian, Bashkir, Tatar or Turkmen. `--lang`'s primary subtag names the language when given; without it, the next requirement decides. Every other file, and a run with `--speakers`, is routed as if GigaAM were not installed.

#### Scenario: Maks transcribes a Russian voice note

- GIVEN Maks ran `kesha install --gigaam` and `note.ogg` holds Russian speech
- WHEN Maks runs `kesha note.ogg` and Audio language detection gives `be` 0.44 and `ru` 0.30
- THEN the Transcription runs on GigaAM and the transcript is Russian text
- AND the process exits 0

#### Scenario: Maks transcribes a Russian voice note on a Mac

- GIVEN Maks ran `kesha install --gigaam` on an Apple Silicon Mac and `note.ogg` holds Russian speech
- WHEN Maks runs `kesha note.ogg`
- THEN the Transcription runs on GigaAM and the transcript is Russian text
- AND the process exits 0

#### Scenario: Ira transcribes a Kazakh recording

- GIVEN GigaAM is installed and `call.wav` holds Kazakh speech
- WHEN Ira runs `kesha --json call.wav`
- THEN the Transcription runs on GigaAM
- AND no unsupported-language warning is printed

#### Scenario: Ukrainian and English stay on Parakeet

- GIVEN GigaAM is installed
- WHEN Maks transcribes a file whose language is detected as `uk` or `en` at 0.9
- THEN the Transcription runs on Parakeet

#### Scenario: An unsure detection

- GIVEN GigaAM is installed
- WHEN Audio language detection gives `ru` 0.45, with the twelve languages at 0.50 together, and the first 10 seconds read as English
- THEN the Transcription runs on Parakeet

#### Scenario: Ira names the language

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --lang ru-RU call.wav`
- THEN the Transcription runs on GigaAM, and Audio language detection does not run to pick the model
- AND English words in the speech are kept

#### Scenario: Maks keeps a Russian note on Parakeet

- GIVEN GigaAM is installed
- WHEN Maks runs `kesha --asr parakeet note.ogg` on Russian speech
- THEN the Transcription runs on Parakeet

#### Scenario: GigaAM is not installed

- GIVEN a file of GigaAM or of the VAD model is missing
- WHEN Maks transcribes Russian speech
- THEN the Transcription runs on Parakeet as before

#### Scenario: GigaAM and Cohere on one Mac

- GIVEN Maks installed both GigaAM and Cohere on an Apple Silicon Mac
- WHEN Maks transcribes a Russian note and then a Japanese one
- THEN the Russian note runs on GigaAM and the Japanese one on Cohere

#### Scenario: Speaker labels

- GIVEN GigaAM is installed on an Apple Silicon Mac
- WHEN Maks runs `kesha --speakers meeting.m4a` on Russian speech
- THEN the Transcription runs on Parakeet and every Segment carries its Speaker

#### Scenario: Word timings

- WHEN Sona runs `kesha --json --timestamps note.ogg` on GigaAM
- THEN each Segment carries its `words`, and every word lies inside its Segment

#### Scenario: A CLI released before GigaAM

- GIVEN GigaAM is in the Model cache and an older CLI drives the new Engine on Linux or Windows
- WHEN Ira runs `kesha --json note.ogg` on Russian speech
- THEN the Transcription runs on Parakeet
- AND the process exits 0

## ADDED Requirements

### Requirement: Without `--lang`, the group of languages decides for GigaAM

With GigaAM installed and no `--asr`, `--lang` or `--speakers`, a Transcription SHALL run on GigaAM when the Audio language detection probabilities of its twelve languages add up to at least 0.6. Below that, unless a language outside the twelve has at least 0.8, Parakeet SHALL transcribe the first 10 seconds, and the Transcription SHALL run on GigaAM when that text has Russian letters.

#### Scenario: What counts as Russian letters

- GIVEN GigaAM is installed and detection is unsure
- WHEN more than half of the words that hold a letter hold a Cyrillic one, none of `і ї є ґ` occurs, every `ъ` stands before `е ё ю я`, and, if detection's top language is `bg`, at least one of `ы э ё` occurs, all of them in either case
- THEN the text has Russian letters and the Transcription runs on GigaAM
- AND any other text, such as "Привет hello", leaves it on Parakeet

#### Scenario: The votes split between Russian and Belarusian

- GIVEN GigaAM is installed
- WHEN Maks transcribes a note that detection gives `be` 0.44 and `ru` 0.30
- THEN the Transcription runs on GigaAM and Parakeet does not run

#### Scenario: A short Russian note labelled Lithuanian

- GIVEN GigaAM is installed
- WHEN Maks transcribes a Russian note that detection gives `lt` 0.62, and Parakeet writes Russian text for its first 10 seconds
- THEN the Transcription runs on GigaAM

#### Scenario: English with a Russian accent

- GIVEN GigaAM is installed
- WHEN Maks transcribes an English note that detection gives `be` 0.42, with the twelve languages at 0.55 together, and its first 10 seconds read as English
- THEN the Transcription runs on Parakeet

#### Scenario: Unsure Ukrainian and Bulgarian

- GIVEN GigaAM is installed, and no language has 0.8 or more
- WHEN the first 10 seconds read "Привіт, як справи", or detection's top language is `bg` and they read "Здравей, как си"
- THEN the Transcription runs on Parakeet

#### Scenario: Bulgarian under another label

- GIVEN GigaAM is installed
- WHEN detection gives a Bulgarian recording `sl` 0.60, and its first 10 seconds read "Той е първи"
- THEN the Transcription runs on Parakeet

#### Scenario: Detection is sure of another language

- GIVEN GigaAM is installed
- WHEN detection gives a language outside GigaAM's twelve 0.8 or more
- THEN the Transcription runs on the model it would run on without GigaAM, and nothing is transcribed twice

#### Scenario: A long unsure recording

- GIVEN GigaAM is installed and detection is unsure about an hour-long recording
- WHEN Maks transcribes it
- THEN Parakeet transcribes at most its first 10 seconds before the model is picked

#### Scenario: The second look fails

- GIVEN GigaAM is installed and detection is unsure
- WHEN the first 10 seconds give no text, or transcribing them fails
- THEN the Transcription runs on Parakeet

### Requirement: The output names the speech model and why it ran

`--json`, `--toon` and the Core API SHALL give each result `asr` with the `model` that ran and the `reason`, the first that holds: `asked` when the user named the model, `lang` when `--lang` picked an optional model, `audio` when Audio language detection did, `text` when the second look did, else `default`. `--verbose` SHALL print the same pair. An Engine that reports no reason gives `model` alone.

#### Scenario: Ira checks which model ran

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --json note.ogg` on Russian speech that detection is sure of
- THEN the result holds `"asr": {"model": "gigaam", "reason": "audio"}`

#### Scenario: A note the second look promoted

- GIVEN GigaAM is installed
- WHEN the text of the first 10 seconds sends a note to GigaAM
- THEN the result holds `"asr": {"model": "gigaam", "reason": "text"}`

#### Scenario: Ira names both the model and the language

- WHEN Ira runs `kesha --json --asr parakeet --lang ru note.ogg`
- THEN the result holds `"asr": {"model": "parakeet", "reason": "asked"}`

#### Scenario: `--lang` names a language of Parakeet

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --json --lang en note.ogg`
- THEN the result holds `"asr": {"model": "parakeet", "reason": "default"}`

#### Scenario: Neither optional model is installed

- WHEN Maks runs `kesha --json note.ogg`
- THEN the result holds `"asr": {"model": "parakeet", "reason": "default"}`

#### Scenario: An Engine released before the reason

- GIVEN Engine 2.11.0 with GigaAM installed
- WHEN Ira runs `kesha --json note.ogg` on Russian speech whose top label is `ru` at 0.9
- THEN the result holds `"asr": {"model": "gigaam"}`
- AND the process exits 0
