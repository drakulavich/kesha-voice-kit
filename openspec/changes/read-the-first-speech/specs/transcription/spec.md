## MODIFIED Requirements

### Requirement: Without `--lang`, the group of languages decides for GigaAM

With GigaAM installed and no `--asr`, `--lang` or `--speakers`, a Transcription SHALL run on GigaAM when the Audio language detection probabilities of its twelve languages add up to at least 0.6. Below that, unless a language outside the twelve has at least 0.8, Parakeet SHALL transcribe the opening, and the Transcription SHALL run on GigaAM when that text has Russian letters.

#### Scenario: What the opening is

- GIVEN GigaAM is installed and detection is unsure
- WHEN the VAD model finds the first speech between 5 and 60 seconds
- THEN the opening is the 10 seconds from there
- AND in any other case, or when the search fails, it is the first 10 seconds of the file

#### Scenario: A podcast opens with music

- GIVEN GigaAM is installed
- WHEN Maks transcribes a Russian podcast whose first word is at 17 seconds, detection is unsure, and Parakeet writes Russian text for the 10 seconds from there
- THEN the Transcription runs on GigaAM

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
- WHEN Maks transcribes a Russian note that detection gives `lt` 0.62, and Parakeet writes Russian text for its opening
- THEN the Transcription runs on GigaAM

#### Scenario: English with a Russian accent

- GIVEN GigaAM is installed
- WHEN Maks transcribes an English note that detection gives `be` 0.42, with the twelve languages at 0.55 together, and its opening reads as English
- THEN the Transcription runs on Parakeet

#### Scenario: Unsure Ukrainian and Bulgarian

- GIVEN GigaAM is installed, and no language has 0.8 or more
- WHEN the opening reads "Привіт, як справи", or detection's top language is `bg` and it reads "Здравей, как си"
- THEN the Transcription runs on Parakeet

#### Scenario: Bulgarian under another label

- GIVEN GigaAM is installed
- WHEN detection gives a Bulgarian recording `sl` 0.60, and its opening reads "Той е първи"
- THEN the Transcription runs on Parakeet

#### Scenario: Detection is sure of another language

- GIVEN GigaAM is installed
- WHEN detection gives a language outside GigaAM's twelve 0.8 or more
- THEN the Transcription runs on the model it would run on without GigaAM, and nothing is transcribed twice

#### Scenario: A long unsure recording

- GIVEN GigaAM is installed and detection is unsure about an hour-long recording
- WHEN Maks transcribes it
- THEN Parakeet transcribes at most 10 seconds of it before the model is picked

#### Scenario: The second look fails

- GIVEN GigaAM is installed and detection is unsure
- WHEN the opening gives no text, or transcribing them fails
- THEN the Transcription runs on Parakeet

> *Technical Note — `route` in `rust/src/cli/transcribe.rs`; the language hint and
> its values: design.md D2, D3 of add-gigaam-asr. The encoder per build, an older CLI on a Mac
> and `--speakers`: design.md D3, D6, D8 of gigaam-on-coreml. The sum, the second look and
> its letters: design.md D1 to D4 of route-by-language-group. The opening:
> design.md of read-the-first-speech.*
