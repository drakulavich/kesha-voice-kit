## MODIFIED Requirements

### Requirement: Script gates — unsupported writing systems fail fast

The Engine SHALL classify the input's letters by writing system, after NFKC
normalisation, before inference on every voice. When more than half of the
letters are in scripts the chosen voice's G2P cannot pronounce, the run SHALL
fail before any model loads with `E_SCRIPT_UNSUPPORTED` naming the largest such
script (of two equal ones, the first in the text) and the voice. The hint SHALL
name Kesha's voices that speak the whole text, or say that there is none.

#### Scenario: Maks synthesizes Mandarin on Apple Silicon

- WHEN Maks runs `kesha say --voice zh-zm_050 "你好，我叫凯沙"`
- THEN the Han text is synthesized with Mandarin G2P
- AND the process exits 0

#### Scenario: Devanagari fails fast

- WHEN Maks runs `kesha say --voice hi-hm_omega "नमस्ते"`
- THEN the run fails with `E_SCRIPT_UNSUPPORTED`
- AND the process exits 4

#### Scenario: Kanji and kana in equal parts

- WHEN Sona runs `kesha say --voice ja-jm_kumo "水を飲む"`, two kanji and two kana
- THEN the run fails with `E_SCRIPT_UNSUPPORTED` naming Han and exits 4
- AND the hint names no voice, since `zh-zm_050` cannot read the kana

#### Scenario: Romanized Hindi passes the gate

- WHEN Maks runs `kesha say --voice hi-hm_omega "Namaste! Mera naam Kesha hai."`
- THEN synthesis proceeds (the gate checks script, not language)

#### Scenario: Castilian Spanish degrades with a note

- WHEN Ira runs `kesha say --lang es-ES "cielo"`
- THEN stderr carries a one-time note that Castilian (θ) pronunciation is
  unavailable and Latin-American phonology is used
- AND synthesis still succeeds with exit 0

#### Scenario: An English voice given Devanagari

- WHEN Maks runs `kesha say --voice en-am_michael 'नमस्ते'`
- THEN the run fails with `E_SCRIPT_UNSUPPORTED` naming Devanagari and `en-am_michael` within 200 ms
- AND the hint says that no voice here speaks it as written

#### Scenario: A Russian sentence naming an English product

- WHEN Ira runs `kesha say --voice ru-giga-m01 'Установи Kesha Voice Kit сегодня'`
- THEN synthesis proceeds, reads all three Latin words and exits 0 with no warning

#### Scenario: Mostly Latin text on the Russian voice

- WHEN Ira runs `kesha say --voice ru-giga-m01 'Install Kesha Voice Kit today'`
- THEN synthesis proceeds and exits 0 with no warning

#### Scenario: Emoji-only text

- WHEN Sona runs `kesha say --voice en-am_michael "🎉"`
- THEN stderr carries exactly one `error [E_SCRIPT_UNSUPPORTED]: …` line
- AND the input is not echoed back and no raw engine line appears

> *Technical Note — script gate:
> `rust/src/tts/fluid_kokoro.rs::ensure_script_supported`; zh Han is allowed for
> `zm_050`. Castilian degrade decision (#511 Phase-0 spike found no working θ
> tag in the klebster CharsiuG2P export):
> `rust/src/tts/charsiu/mod.rs::Charsiu::to_ipa`; `es-ES` is detected by
> `rust/src/tts/charsiu/mod.rs::is_castilian_region` while `es`/`es-419`/`es-MX`
> use the LatAm tag directly. zh runs off FluidAudio's separate Mandarin (`ANE-zh/`) bundle,
> which `kesha install --tts zh` stages like every other model — voice packs
> and pinyin dictionaries included (`rust/src/models/manifest.rs::ANE_ZH_FILES`,
> `ANE_ZH_G2P_ASSETS`, #823).*

### Requirement: Native-script Japanese and Hindi are refused, never spoken

Text that is mostly in Devanagari, kana or kanji and routes as Hindi or Japanese SHALL NOT be spoken by any
voice. A published Engine SHALL refuse it with `E_SCRIPT_UNSUPPORTED`, with `E_MODEL_MISSING` where the
route's voice is looked up on disk first and is not installed, or with `E_VOICE_UNKNOWN` where `--lang` names the
language and the platform has no voice for it. The same languages in Latin letters SHALL go to
their Kokoro voice where the platform has one.

#### Scenario: Maks pastes Hindi in Devanagari

- GIVEN Maks's Apple Silicon Mac
- WHEN Maks runs `kesha say "नमस्ते दुनिया"`
- THEN stderr says the text is mostly Devanagari script, which voice `hi-hm_omega` cannot phonemize, and
  `Transliterate the text into Latin script; no voice here speaks it as written.`
- AND stdout is empty and the process exits 4

#### Scenario: Sona's agent answers in Japanese

- WHEN Sona runs `kesha say --lang ja "こんにちは世界"` or `kesha say --lang ja "水を飲む"` on darwin-arm64
- THEN the run fails with `E_SCRIPT_UNSUPPORTED` naming `ja-jm_kumo` and exits 4

#### Scenario: Ira pipes Japanese on Linux

- GIVEN `kesha install --tts en` has run on Ira's Linux runner
- WHEN Ira runs `kesha say --lang ja "こんにちは"`
- THEN the run fails with `E_VOICE_UNKNOWN` and exits 1, since `ja` has no voice there, and the hint says that the Japanese voice needs an Apple Silicon Mac
- AND `kesha say "こんにちは"` without `--lang` fails with `E_SCRIPT_UNSUPPORTED` naming the Default voice `en-am_michael` and exits 4, or with `E_MODEL_MISSING` and exit 1 without the English model

#### Scenario: Romanized Hindi speaks

- GIVEN `kesha install --tts hi` has run on Maks's Mac
- WHEN Maks runs `kesha say --lang hi "Namaste dost, kaise ho?"`
- THEN synthesis uses `hi-hm_omega` and exits 0

> *Technical Note — the Kokoro `ja`/`hi` voices read Latin input only (#492). Route:
> `rust/src/tts/voices.rs::route_voice`; refusal: `rust/src/tts/script.rs::ensure_supported`.*

### Requirement: Voice routing takes --voice, then --lang, then Cyrillic text, then the detected language, then the Default voice

Voice routing SHALL run in the Engine and take the first of: an explicit `--voice`; `--lang` mapped
to its language default voice without Language detection (text), or refused with `E_VOICE_UNKNOWN` if unmapped;
`ru` when most words are Cyrillic, without Language detection (text); a detection result at confidence 0.5
or more, mapped to its voice; else the Default voice `en-am_michael`. One `kesha say` SHALL start one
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
- THEN the voice resolves to `ru-giga-m01`, as on Linux and Windows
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
- AND `kesha say --lang uk "Привіт"` takes the `--lang` path and is refused, since no voice is mapped to `uk`

#### Scenario: Maks states a language without a voice

- WHEN Maks runs `kesha say --lang de "Guten Tag"` on his Mac
- THEN the run fails with `E_VOICE_UNKNOWN`, a message naming `de` and the languages that have a voice here, and a hint to pass `--voice` with an id from `kesha say --list-voices`
- AND stdout is empty and the process exits 1

#### Scenario: Ira states a language that has a voice on another platform

- WHEN Ira runs `kesha say --lang hi "namaste"` on Linux
- THEN the run fails with `E_VOICE_UNKNOWN` and the hint says that the Hindi voice needs an Apple Silicon Mac and the Engine `kesha install` downloads there
- AND the process exits 1

#### Scenario: Maks runs a portable Engine on his Mac

- GIVEN an Engine built with the portable profile on Maks's Apple Silicon Mac, as the Nix flake builds it
- WHEN Maks runs `kesha say --lang hi "namaste"`
- THEN the run fails as on Linux, and the languages the message lists leave out `hi`, `ja` and `zh`

#### Scenario: Ira pipes kanji on Linux

- WHEN Ira runs `kesha say --voice en-am_michael "東京都庁"` on Linux
- THEN the run fails with `E_SCRIPT_UNSUPPORTED`, and the hint offers no `zh-zm_050`, which this build does not have
- AND on Maks's Mac the same hint offers `zh-zm_050`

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
> Mostly Cyrillic words send the text to the `ru` row before any detection
> (#1387): Russian is the only Cyrillic voice, and macOS detection names
> one- and two-word Russian Bulgarian. The map (confidence < 0.5 → none; base code is lowercased and
> split on `-`/`_`):*
>
> | Detected/stated lang | darwin-arm64 Engine | portable Engine, on any platform |
> |---|---|---|
> | `en` | `en-am_michael` | `en-am_michael` |
> | `ru` | `ru-giga-m01` | `ru-giga-m01` |
> | `es` | `es-em_alex` | `es-em_alex` |
> | `fr` | `fr-ff_siwis` | `fr-ff_siwis` |
> | `hi` | `hi-hm_omega` | *(unmapped)* |
> | `it` | `it-im_nicola` | `it-im_nicola` |
> | `ja` | `ja-jm_kumo` | *(unmapped)* |
> | `pt` | `pt-pm_alex` | `pt-pm_alex` |
> | `zh` | `zh-zm_050` | *(unmapped)* |
>
> *`*(unmapped)*`, like a language without a row, is refused when stated by `--lang` and gives the Engine's Default voice when detected. The map does not look at which
> models are installed: a voice whose model is missing fails with `E_MODEL_MISSING`. Engine-side
> resolution of a named voice (`rust/src/tts/voices.rs::resolve_voice`) is
> unchanged: `en-*` → Kokoro; `es/fr/hi/it/ja/pt/zh-*` → FluidAudio Kokoro on
> the darwin-arm64 `system_kokoro` build, `es/fr/it/pt-*` → ONNX Kokoro
> elsewhere; `ru-*` → GigaEdge (the `giga-` infix is optional). The `hi`/`ja`/`zh` rows
> follow the build, not the machine (`rust/src/tts/voices.rs::ANE_VOICES`, #1870).*
