## ADDED Requirements

### Requirement: The unsupported-language warning reads the Engine's speech-model languages

The CLI SHALL decide whether audio is in a language Kesha can transcribe from the languages each speech model lists in the Engine's `describe`, and SHALL keep no language list of its own.

#### Scenario: Maks transcribes a Russian note

- GIVEN Parakeet lists `ru` in `describe`
- WHEN Maks runs `kesha --json note.ogg` and audio lang-id finds `ru` at 0.98
- THEN no unsupported-language warning is printed

#### Scenario: Japanese audio on a Mac without Cohere

- GIVEN Cohere lists `ja`, Parakeet does not, and Cohere is not installed
- WHEN Maks runs `kesha --json memo.ogg` on Japanese speech detected at 0.99
- THEN stderr carries the unsupported-language warning with the `kesha install --cohere` hint
- AND the process exits 0

#### Scenario: Confident text detection in a supported language keeps the warning off

- GIVEN Parakeet lists `en` and not `ja`
- WHEN Ira runs `kesha --json clip.ogg`, audio lang-id finds `ja` at 0.99 and text detection finds `en` at 0.6
- THEN no unsupported-language warning is printed

#### Scenario: Audio detection below 0.95 never warns

- WHEN Ira runs `kesha --json clip.ogg` and audio lang-id finds a language no model lists at 0.90
- THEN no unsupported-language warning is printed

#### Scenario: A language the Engine added

- GIVEN an Engine whose Parakeet entry lists a language the CLI release never named
- WHEN Ira transcribes audio in that language
- THEN no unsupported-language warning is printed

> *Technical Note — lists: `rust/src/models/manifest.rs::asr_languages` (Parakeet)
> and `COHERE_ONLY` + `SHARED` in `rust/src/cli/transcribe.rs` (Cohere), published
> as `asr.models` by `rust/src/capabilities.rs`; read by
> `src/language-routing.ts::unsupportedAudioLanguageWarning` and
> `src/asr-routing.ts::cohereAwareWarning`.*
