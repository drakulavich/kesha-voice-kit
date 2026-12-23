## MODIFIED Requirements

### Requirement: `list_voices` returns installed voice metadata

The `list_voices` tool SHALL invoke the Engine's `say --list-voices` and return
`structuredContent.voices` — an array of objects each containing `voiceId`,
`modelId` (`"kokoro"` | `"gigaedge"` | `"unknown"`), `modelName`,
`languageCode`, `languageName`, and `gender` (`"male"` | `"female"` | `null`).
`annotations.readOnlyHint` is `true`.

#### Scenario: Sona lists voices to pick one for Russian

- GIVEN the Russian GigaEdge model is installed
- WHEN Sona calls `list_voices`
- THEN `structuredContent.voices` includes an entry with `voiceId: "ru-giga-m01"`,
  `modelId: "gigaedge"`, `languageCode: "ru"`, and `gender: "male"`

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
