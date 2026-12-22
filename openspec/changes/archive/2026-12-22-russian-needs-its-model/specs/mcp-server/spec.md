## MODIFIED Requirements

### Requirement: `synthesize_speech` reports the Voice id that spoke

`structuredContent.voice` from `synthesize_speech` SHALL be the Voice id that
actually synthesized the audio: the caller's when one was given, and the
auto-routed one otherwise. It SHALL be valid input to a follow-up call, never a
placeholder.

#### Scenario: Sona names the voice

- WHEN Sona calls `synthesize_speech` with `{ text: "Hello", voice: "en-am_michael" }`
- THEN `structuredContent.voice` is `en-am_michael`

#### Scenario: Sona reuses an auto-routed Russian voice

- GIVEN a Linux build with the Russian GigaEdge model installed
- WHEN Sona calls `synthesize_speech` with Russian text and no `voice`
- THEN `structuredContent.voice` is `ru-giga-m01`
- AND a follow-up call passing that `voice` succeeds with the same voice

> *Technical Note — auto-routing is `rust/src/tts/voices.rs::route_voice` in the Engine,
> which defaults English to `en-am_michael` and Russian to `ru-giga-m01`.
> `src/synth.ts::sayRouted` reports the id the Engine's `voice` event names, so the reported
> id is the one that spoke (#942).*
