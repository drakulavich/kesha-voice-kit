## RENAMED Requirements

- FROM: `### Requirement: Voice routing resolves --voice, then --lang, then detected language, then Cyrillic text, then the engine default`
- TO: `### Requirement: Voice routing resolves --voice, then --lang, then Cyrillic text, then detected language, then the engine default`

## MODIFIED Requirements

### Requirement: Voice routing resolves --voice, then --lang, then Cyrillic text, then detected language, then the engine default

Voice routing SHALL run in the Engine and take the first of: an explicit `--voice`; `--lang` mapped
to its language default voice without Language detection (text), the Engine default if unmapped;
`ru` when most words are Cyrillic, without Language detection (text); a detection result at confidence 0.5
or more, mapped the same way; else the Default voice `en-am_michael`. One `kesha say` SHALL start one
Engine process besides the cached `describe`.

#### Scenario: Explicit voice beats explicit language

- WHEN Maks runs `kesha say --voice ru-vosk-f01 --lang en "привет"`
- THEN synthesis uses `ru-vosk-f01` (the `--voice` wins)
- AND `--lang` is still forwarded to the Engine as the G2P language override

#### Scenario: --lang skips detection on Linux

- GIVEN Ira's Linux runner, where macOS text-language detection is unavailable
- WHEN Ira runs `kesha say --lang ru "Сборка прошла успешно"`
- THEN the voice resolves to `ru-vosk-m02` without any detection call
- AND the process exits 0

#### Scenario: Auto-detection routes Russian to AVSpeech on macOS

- GIVEN Maks's Mac with no `--voice` or `--lang` given
- WHEN Maks runs `kesha say "Привет, это Кеша"`
- THEN no text-language detection runs, because most of the words are Cyrillic
- AND the voice resolves to `macos-com.apple.voice.compact.ru-RU.Milena`
  (zero-install AVSpeech path; `--voice ru-vosk-m02` opts into Vosk quality)
- AND `kesha say` started exactly one Engine process besides the `describe` the CLI caches

#### Scenario: Low-confidence detection falls back to the engine default

- WHEN Sona synthesizes a short ambiguous string detected with confidence 0.3
- THEN routing maps it to no language voice
- AND the Engine synthesizes with its Default voice `en-am_michael`

#### Scenario: Inconclusive detection on mostly Cyrillic text routes to Russian

- GIVEN Ira's Linux runner with no `--voice` or `--lang` given
- WHEN Ira runs `kesha say "Ссылка на документ: docs.google.com/document/d/abc, пароль в 1Password."`
- THEN the voice resolves to `ru-vosk-m02`, because most of the words are Cyrillic
  (#1387); on macOS the same text resolves to Milena

#### Scenario: A short Cyrillic word speaks Russian on macOS

- GIVEN Maks's Mac with no `--voice` or `--lang` given
- WHEN Maks runs `kesha say "Привет"` or `kesha say "Да"`, which macOS text-language detection
  calls Bulgarian
- THEN the voice resolves to `macos-com.apple.voice.compact.ru-RU.Milena` and the process exits 0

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
> | `ru` | `macos-com.apple.voice.compact.ru-RU.Milena` | `macos-com.apple.voice.compact.ru-RU.Milena` | `ru-vosk-m02` |
> | `es` | `es-em_alex` | `es-em_alex` | `es-em_alex` |
> | `fr` | `fr-ff_siwis` | `fr-ff_siwis` | `fr-ff_siwis` |
> | `hi` | `hi-hm_omega` | *(unmapped)* | *(unmapped)* |
> | `it` | `it-im_nicola` | `it-im_nicola` | `it-im_nicola` |
> | `ja` | `ja-jm_kumo` | *(unmapped)* | *(unmapped)* |
> | `pt` | `pt-pm_alex` | `pt-pm_alex` | `pt-pm_alex` |
> | `zh` | `zh-zm_050` | *(unmapped)* | *(unmapped)* |
>
> *`*(unmapped)*` means the Engine's Default voice applies. Engine-side
> resolution of a named voice (`rust/src/tts/voices.rs::resolve_voice`) is
> unchanged: `en-*` → Kokoro; `es/fr/hi/it/ja/pt/zh-*` → FluidAudio Kokoro on
> the darwin-arm64 `system_kokoro` build, `es/fr/it/pt-*` → ONNX Kokoro
> elsewhere; `ru-*` → Vosk (the `vosk-` infix is optional; speakers map `f01→0, f02→1, f03→2,
> m01→3, m02→4`, `rust/src/tts/voices.rs::resolve_vosk_ru`); `macos-*` → AVSpeech (suffix
> forwarded as identifier or language code; empty suffix rejected). The routing function takes
> the architecture as well as the platform, since the `hi`/`ja`/`zh` rows map on darwin-arm64 only.*
