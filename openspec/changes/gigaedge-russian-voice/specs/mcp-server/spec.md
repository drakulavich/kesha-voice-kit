## MODIFIED Requirements

### Requirement: `synthesize_speech` reports the Voice id that spoke

`structuredContent.voice` from `synthesize_speech` SHALL be the Voice id that
actually synthesized the audio: the caller's when one was given, or the new id
when that one was renamed, and the auto-routed one otherwise. It SHALL be valid input to a follow-up call, never a
placeholder.

#### Scenario: Sona names the voice

- WHEN Sona calls `synthesize_speech` with `{ text: "Hello", voice: "en-am_michael" }`
- THEN `structuredContent.voice` is `en-am_michael`

#### Scenario: Sona names a renamed voice

- GIVEN the Russian GigaEdge model is installed
- WHEN Sona calls `synthesize_speech` with `{ text: "Привет", voice: "ru-vosk-m02" }`
- THEN `structuredContent.voice` is `ru-giga-m01`

#### Scenario: Sona reuses an auto-routed Russian voice

- GIVEN a Linux build with the Russian GigaEdge model installed
- WHEN Sona calls `synthesize_speech` with Russian text and no `voice`
- THEN `structuredContent.voice` is `ru-giga-m01`
- AND a follow-up call passing that `voice` succeeds with the same voice

> *Technical Note — auto-routing is `rust/src/tts/voices.rs::route_voice` in the Engine,
> which defaults English to `en-am_michael` and Russian to `ru-giga-m01` (Milena
> on a Mac without the Russian model). `src/synth.ts::sayRouted` reports the id the Engine's
> `voice` event names, so the reported id is the one that spoke (#942).*

### Requirement: `list_voices` returns installed voice metadata

The `list_voices` tool SHALL invoke the Engine's `say --list-voices` and return
`structuredContent.voices` — an array of objects each containing `voiceId`,
`modelId` (`"kokoro"` | `"gigaedge"` | `"vosk"` | `"avspeech"` | `"unknown"`), `modelName`,
`languageCode`, `languageName`, and `gender` (`"male"` | `"female"` | `null`).
`annotations.readOnlyHint` is `true`.

#### Scenario: Sona lists voices to pick one for Russian

- GIVEN the Russian GigaEdge model is installed
- WHEN Sona calls `list_voices`
- THEN `structuredContent.voices` includes an entry with `voiceId: "ru-giga-m01"`,
  `modelId: "gigaedge"`, `languageCode: "ru"`, and `gender: "male"`

#### Scenario: An older Engine still lists Vosk voices

- GIVEN an Engine installed with `--engine-version 2.10.0` and its Vosk model
- WHEN Sona calls `list_voices`
- THEN the entry for `ru-vosk-m02` has `modelId: "vosk"`

#### Scenario: Engine fails to list voices

- GIVEN the Engine is not installed
- WHEN Sona calls `list_voices`
- THEN the response has `isError: true`
- AND `content[0].text` begins with `list_voices failed:`

> *Technical Note — `list_voices` is registered by
> `src/mcp/tools.ts::registerTools`. `src/mcp/voices.ts::listVoices` maps the
> ids returned by `src/synth.ts::listVoiceIds`, which spawns `kesha-engine say
> --list-voices`, through `src/mcp/voices.ts::parseVoiceInfo` — that derives
> model, language, and gender from the Voice id prefix.*

### Requirement: `list_languages` returns aggregated language counts

The `list_languages` tool SHALL derive its data from `list_voices` and return
`structuredContent.languages` — an array sorted by `languageCode`, each entry
carrying `languageCode`, `languageName`, and `voiceCount`.

#### Scenario: Sona checks which languages are available

- GIVEN English (Kokoro) and Russian (GigaEdge) voices are installed
- WHEN Sona calls `list_languages`
- THEN the result contains entries for `"en-US"` (or `"en-GB"`) and `"ru"`
- AND each entry's `voiceCount` equals the number of installed voices for that
  language code

> *Technical Note — `list_languages` is registered by
> `src/mcp/tools.ts::registerTools`. `src/mcp/voices.ts::aggregateLanguages`
> groups by `languageCode` and sorts with `localeCompare`.*
