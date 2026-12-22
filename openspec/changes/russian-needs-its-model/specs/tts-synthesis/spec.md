## MODIFIED Requirements

### Requirement: Typographic quotes are not read aloud by macOS voices

On `macos-*` voices the Engine SHALL keep typographic quotation marks from
being spoken. The apostrophe `’` SHALL reach the voice unchanged.

#### Scenario: A company name in guillemets

- WHEN Maks runs `kesha say --voice macos-ru-RU "Офис «Ромашка»." --out o.wav`
- THEN the voice speaks "Офис Ромашка" and nothing for the guillemets

#### Scenario: An apostrophe inside a French word

- WHEN Ira runs `kesha say --voice macos-fr-FR "J’ai fini"`
- THEN `J’ai` reaches the voice with its apostrophe

> *Technical Note — `rust/src/tts/avspeech.rs::ascii_quotes` replaces
> `« » „ “ ” ‚ ‹ ›` with `"`, which Milena passes over in silence (#1701).*

### Requirement: Voice routing resolves --voice, then --lang, then Cyrillic text, then detected language, then the engine default

Voice routing SHALL run in the Engine and take the first of: an explicit `--voice`; `--lang` mapped
to its language default voice without Language detection (text), the Engine default if unmapped;
`ru` when most words are Cyrillic, without Language detection (text); a detection result at confidence 0.5
or more, mapped the same way; else the Default voice `en-am_michael`. One `kesha say` SHALL start one
Engine process besides the cached `describe`.

#### Scenario: Explicit voice beats explicit language

- WHEN Maks runs `kesha say --voice ru-giga-f01 --lang en "привет"`
- THEN synthesis uses `ru-giga-f01` (the `--voice` wins)
- AND `--lang` is still forwarded to the Engine as the G2P language override

#### Scenario: --lang skips detection on Linux

- GIVEN Ira's Linux runner, where macOS text-language detection is unavailable
- WHEN Ira runs `kesha say --lang ru "Сборка прошла успешно"`
- THEN the voice resolves to `ru-giga-m01` without any detection call
- AND the process exits 0

#### Scenario: Russian on a Mac without the Russian model

- GIVEN Maks's Mac without the Russian voice model
- WHEN Maks runs `kesha say "Привет, это Кеша"`, `kesha say "Да"` or `kesha say --lang ru "Привет"` with no `--voice`
- THEN the voice resolves to `ru-giga-m01`, as on Linux and Windows, never to a `macos-*` voice
- AND the run fails with `E_MODEL_MISSING` naming `kesha install --tts ru`
- AND stdout is empty and the process exits 1

#### Scenario: Russian on a Mac with the Russian model

- GIVEN Maks's Mac after `kesha install --tts ru`
- WHEN Maks runs `kesha say "Привет, это Кеша"` with no `--voice` or `--lang`
- THEN no text-language detection runs, because most of the words are Cyrillic
- AND the voice resolves to `ru-giga-m01`
- AND `kesha say` started exactly one Engine process besides the `describe` the CLI caches

#### Scenario: Low-confidence detection falls back to the engine default

- WHEN Sona synthesizes a short ambiguous string detected with confidence 0.3
- THEN routing maps it to no language voice
- AND the Engine synthesizes with its Default voice `en-am_michael`

#### Scenario: Inconclusive detection on mostly Cyrillic text routes to Russian

- GIVEN Ira's Linux runner with no `--voice` or `--lang` given
- WHEN Ira runs `kesha say "Ссылка на документ: docs.google.com/document/d/abc, пароль в 1Password."`
- THEN the voice resolves to `ru-giga-m01`, because most of the words are Cyrillic
  (#1387)

#### Scenario: A short Cyrillic word speaks Russian on macOS

- GIVEN Maks's Mac after `kesha install --tts ru`, and no `--voice` or `--lang` given
- WHEN Maks runs `kesha say "Привет"` or `kesha say "Да"`, which macOS text-language detection
  calls Bulgarian
- THEN the voice resolves to `ru-giga-m01` and the process exits 0

#### Scenario: Other Cyrillic languages speak with the Russian voice

- WHEN Ira runs `kesha say "Привіт, як справи у вас сьогодні?"` (Ukrainian) with no `--voice` or `--lang`
- THEN the Russian voice reads it
- AND `kesha say --lang uk "Привіт"` still takes the `--lang` path: `uk` has no voice, so the Engine default applies

#### Scenario: Native-script Japanese routes to a system voice on macOS

- GIVEN a Mac with a `ja-JP` AVSpeech voice installed
- WHEN Sona runs `kesha say "こんにちは世界"`
- THEN synthesis uses that `macos-*` voice and exits 0
- AND `--verbose` names the voice that spoke, as the Engine's `voice` event reported it

#### Scenario: The MCP tool reports the voice the Engine chose

- GIVEN Sona's agent calls `synthesize_speech` with Spanish text and no voice on darwin-arm64
- WHEN the synthesis succeeds
- THEN the reply's `voice` is `es-em_alex`, taken from the Engine's `voice` event

#### Scenario: The MCP tool reports the voice the caller named

- WHEN Sona's agent calls `synthesize_speech` with `voice: "es-em_alex"`
- THEN the reply's `voice` is `es-em_alex`

#### Scenario: An older Engine without voice routing

- GIVEN an Engine installed with `--engine-version` whose `describe` lacks `tts.voice_routing`
- WHEN Maks runs `kesha say "Hola"`
- THEN the CLI passes no `--voice` and the Engine speaks with `en-am_michael`
- AND the process exits 0

> *Technical Note — precedence and mapping: `rust/src/tts/voices.rs::route_voice`,
> called by `rust/src/cli/say.rs::run` for `--voice auto`; the CLI passes `auto`
> from `src/cli/say.ts` and `src/mcp/tools.ts` when `describe` lists
> `tts.voice_routing`, and reads the `voice` event (`rust/src/protocol/events.rs`).
> Native-script `ja`/`hi` text swaps the Kokoro voice for an installed AVSpeech
> voice of that locale on darwin when more of its letters are native than Latin
> (T2-10). Mostly Cyrillic words send the text to the `ru` row before any detection
> (#1387): Russian is the only Cyrillic voice, and macOS detection names
> one- and two-word Russian Bulgarian. The map (confidence < 0.5 → none; base code is lowercased and
> split on `-`/`_`):*
>
> | Detected/stated lang | darwin-arm64 | darwin-x64 (Intel macOS) | Linux / Windows |
> |---|---|---|---|
> | `en` | `en-am_michael` | `en-am_michael` | `en-am_michael` |
> | `ru` | `ru-giga-m01` | `ru-giga-m01` | `ru-giga-m01` |
> | `es` | `es-em_alex` | `es-em_alex` | `es-em_alex` |
> | `fr` | `fr-ff_siwis` | `fr-ff_siwis` | `fr-ff_siwis` |
> | `hi` | `hi-hm_omega` | *(unmapped)* | *(unmapped)* |
> | `it` | `it-im_nicola` | `it-im_nicola` | `it-im_nicola` |
> | `ja` | `ja-jm_kumo` | *(unmapped)* | *(unmapped)* |
> | `pt` | `pt-pm_alex` | `pt-pm_alex` | `pt-pm_alex` |
> | `zh` | `zh-zm_050` | *(unmapped)* | *(unmapped)* |
>
> *`*(unmapped)*` means the Engine's Default voice applies. The map does not look at which
> models are installed: a voice whose model is missing fails with `E_MODEL_MISSING`. Engine-side
> resolution of a named voice (`rust/src/tts/voices.rs::resolve_voice`) is
> unchanged: `en-*` → Kokoro; `es/fr/hi/it/ja/pt/zh-*` → FluidAudio Kokoro on
> the darwin-arm64 `system_kokoro` build, `es/fr/it/pt-*` → ONNX Kokoro
> elsewhere; `ru-*` → GigaEdge (the `giga-` infix is optional); `macos-*` → AVSpeech (suffix
> forwarded as identifier or language code; empty suffix rejected). The routing function takes
> the architecture as well as the platform, since the `hi`/`ja`/`zh` rows map on darwin-arm64 only.*

### Requirement: Default voices are male

Every Default voice SHALL be male: `en-am_michael`, `ru-giga-m01`,
`es-em_alex`, `it-im_nicola` and `pt-pm_alex`. There are two documented
female exceptions: `fr` defaults to `fr-ff_siwis` until a male French voice
exists, and on macOS Hindi in Devanagari routes to the AVSpeech voice `Lekha`.

#### Scenario: Default English voice is male

- WHEN Maks runs `kesha say "Good morning"` with no voice flags and English
  detected
- THEN synthesis uses `en-am_michael` (American male)

#### Scenario: French falls back to the documented female exception

- WHEN Ira runs `kesha say --voice fr- "Bonjour"` on a Linux runner
- THEN the Engine resolves the empty name to the language default `ff_siwis`
- AND this is the documented brand-rule exception, not a regression

#### Scenario: The documented exceptions are the only female defaults

- GIVEN a darwin-arm64 Mac, with or without the Russian model
- WHEN Ira lists the default voice of every routed language
- THEN every default is male except `fr-ff_siwis` and the darwin Devanagari `hi` route to Lekha

> *Technical Note — per-language defaults:
> `rust/src/tts/voices.rs::default_voice_for_lang`, with the brand-rule
> exception comment inline.
> The female voice `ru-giga-f01` is selectable via explicit
> `--voice`. Male because Kesha is a male brand voice. Why each exception:
> Kokoro v1.0 ships no male French voice; macOS ships no male `hi-IN` voice, so `Lekha` is the only one.*
