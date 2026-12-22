## ADDED Requirements

### Requirement: The macOS system voices are gone

Kesha SHALL speak only with its own voices. A Voice id that starts with `macos-` SHALL fail with
`E_VOICE_UNKNOWN` and an error that says macOS system voices were removed in 2.13.0, the same on every
platform. No voice list SHALL name one.

#### Scenario: Maks's script still names a system voice

- WHEN Maks runs `kesha say --voice macos-ru-RU "Привет"`
- THEN stderr reads `error [E_VOICE_UNKNOWN]: macOS system voices were removed in 2.13.0 (got 'macos-ru-RU'). run: kesha say --list-voices`
- AND stdout is empty and the process exits 1

#### Scenario: The same id on Linux

- WHEN Ira runs `kesha say --voice macos-en-US "Build passed"` on her Linux runner
- THEN the run fails with the same code and text, and exits 1

#### Scenario: Codes only system voices raised

- WHEN Sona reads `errors` in the describe document
- THEN it lists neither `E_SIDECAR_MISSING` nor `E_SSML_UNSUPPORTED`

> *Technical Note — `rust/src/tts/voices.rs::resolve_voice`.*

### Requirement: Native-script Japanese and Hindi are refused, never spoken

Text that is mostly in Devanagari, kana or kanji and routes as Hindi or Japanese SHALL NOT be spoken by any
voice. A published Engine SHALL refuse it with `E_SCRIPT_UNSUPPORTED`, or with `E_MODEL_MISSING` where the
route's voice is looked up on disk first and is not installed. The same languages in Latin letters SHALL go to
their Kokoro voice where the platform has one.

#### Scenario: Maks pastes Hindi in Devanagari

- GIVEN Maks's Apple Silicon Mac
- WHEN Maks runs `kesha say "नमस्ते दुनिया"`
- THEN stderr says the text is mostly Devanagari script, which voice `hi-hm_omega` cannot phonemize, and
  `Transliterate the text into Latin script; no Kesha voice speaks it as written.`
- AND stdout is empty and the process exits 4

#### Scenario: Sona's agent answers in Japanese

- WHEN Sona runs `kesha say --lang ja "こんにちは世界"` or `kesha say --lang ja "水を飲む"` on darwin-arm64
- THEN the run fails with `E_SCRIPT_UNSUPPORTED` naming `ja-jm_kumo` and exits 4

#### Scenario: Ira pipes Japanese on Linux

- GIVEN `kesha install --tts en` has run on Ira's Linux runner
- WHEN Ira runs `kesha say --lang ja "こんにちは"`
- THEN the run fails with `E_SCRIPT_UNSUPPORTED` naming the Default voice `en-am_michael` and exits 4
- AND without the English model it fails with `E_MODEL_MISSING` and exits 1

#### Scenario: Romanized Hindi speaks

- GIVEN `kesha install --tts hi` has run on Maks's Mac
- WHEN Maks runs `kesha say --lang hi "Namaste dost, kaise ho?"`
- THEN synthesis uses `hi-hm_omega` and exits 0

> *Technical Note — the Kokoro `ja`/`hi` voices read Latin input only (#492). Route:
> `rust/src/tts/voices.rs::route_voice`; refusal: `rust/src/tts/script.rs::ensure_supported`.*

### Requirement: Voice routing takes --voice, then --lang, then Cyrillic text, then the detected language, then the Default voice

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
- AND `kesha say --lang uk "Привіт"` still takes the `--lang` path: `uk` has no voice, so the Engine default applies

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
> elsewhere; `ru-*` → GigaEdge (the `giga-` infix is optional). The routing function takes
> the architecture as well as the platform, since the `hi`/`ja`/`zh` rows map on darwin-arm64 only.*

### Requirement: SSML has a strict root and degrades gracefully

With `--ssml`, the input SHALL be parsed as SSML with a `<speak>` root
element; anything else fails with `E_SSML_INVALID`. Every parse error, a
malformed attribute such as `<break time="abc"/>` included, SHALL be
`E_SSML_INVALID` naming the tag and the accepted forms, never `E_INTERNAL`.
`<!DOCTYPE>` anywhere and relative-percent prosody rates (`+25%`/`-25%`) SHALL
be rejected the same way.

#### Scenario: Maks adds a pause and a phoneme override

- WHEN Maks runs
  `kesha say --ssml '<speak>Kesha <break time="500ms"/> <phoneme alphabet="ipa" ph="ˈkeʃa">Kesha</phoneme></speak>'`
- THEN the output contains 500 ms of silence at the break position
- AND on ONNX Kokoro the phoneme content is synthesized from the given IPA, bypassing G2P
- AND on darwin-arm64 FluidAudio Kokoro the word `Kesha` is spoken from its text with one warning

#### Scenario: Missing speak root

- WHEN Ira runs `kesha say --ssml 'Hello <break/> world'`
- THEN the run fails with `E_SSML_INVALID` (`SSML must start with a <speak>
  element`)
- AND the process exits 2

#### Scenario: Unknown tag is stripped, text survives

- WHEN Sona passes `<speak><voice name="x">keep this text</voice></speak>`
- THEN stderr warns once that `<voice>` is not supported
- AND "keep this text" is still synthesized

#### Scenario: DOCTYPE rejected

- WHEN Ira passes SSML containing `<!DOCTYPE foo [...]>`
- THEN the run fails with `E_SSML_INVALID` (`DOCTYPE declarations are not
  supported`) — defense against XXE/billion-laughs

#### Scenario: Relative prosody percentage rejected

- WHEN Maks passes `<speak><prosody rate="+25%">faster</prosody></speak>`
- THEN the run fails with `E_SSML_INVALID` suggesting an absolute percentage
  (`125%`) or a named value instead

#### Scenario: A break is exactly as long as asked

- WHEN Ira compares `<speak>one two</speak>` with `<speak>one <break time="1s"/> two</speak>` on `en-am_michael`
- THEN the second file is longer by about one second, within 150 ms
- AND `<break time="0ms"/>` adds no measurable silence

#### Scenario: A malformed break attribute

- WHEN Sona runs `kesha say --ssml '<speak>one <break time="abc"/> two</speak>'`
- THEN the run fails with `E_SSML_INVALID` naming `<break time>` and the accepted `Nms` / `Ns` forms
- AND the process exits 2

#### Scenario: CDATA is spoken

- WHEN Maks runs `kesha say --ssml '<speak><![CDATA[hello there]]></speak>' --out c.wav`
- THEN `c.wav` round-trips through ASR as "hello there"

#### Scenario: A lone phoneme on darwin still produces audio

- GIVEN the darwin-arm64 FluidAudio build
- WHEN Ira runs `kesha say --ssml '<speak><phoneme ph="ˈkeʃa">Kesha</phoneme></speak>' --out p.wav`
- THEN `p.wav` contains speech and stderr warns once that the text is read instead of the IPA
- AND the process exits 0

> *Technical Note — parser and hardening: `rust/src/tts/ssml/mod.rs::parse`
> (the `<speak>` root check, `rust/src/tts/ssml/mod.rs::contains_doctype`, and
> the relative-rate rejection via `rust/src/tts/ssml/rate.rs::find_relative_rate`).
> Tag behavior table:*
>
> | Tag | Behavior |
> |---|---|
> | `<break time>` | silence; default 250 ms (`rust/src/tts/ssml/segment.rs::DEFAULT_BREAK`); capped at `MAX_BREAK_SECS = 30.0` (`rust/src/tts/say.rs::MAX_BREAK_SECS`) |
> | `<say-as interpret-as="characters">` | letter-spell; other `interpret-as` values warn-strip |
> | `<phoneme alphabet="ipa">` | `ph` fed verbatim to the tokenizer; non-ipa alphabets warn-strip |
> | `<emphasis>` | `+` stress markers honored on `ru-giga-*` only; `level="none"` suppresses them everywhere |
> | `<prosody rate>` | whole-utterance only; mid-utterance warn-strips; multiplies `--rate`, clamped 0.5–2.0 |
> | anything else | warn once per tag name, strip, keep inner text |
>
> *Inner structural tags win over an enclosing `<emphasis>` (the span sort in
> `rust/src/tts/ssml/mod.rs::parse`, keyed by
> `rust/src/tts/ssml/walker.rs::span_priority`). FluidAudio Kokoro warn-skips `<phoneme>`
> (internal G2P only) and reads `<say-as characters>` content as plain text
> (`rust/src/tts/say.rs::FluidKokoroSink`).*

### Requirement: Exit codes tell the failure classes apart

`kesha say` SHALL exit 0 on success; 1 for an operational failure (an unknown
or uninstalled voice, a model missing where the run looks, on
every engine path); 2 for invalid input (bad, valueless or conflicting flags,
empty text, malformed SSML, an unwritable or device `--out`, a
rate or bitrate out of range); 4 for a synthesis failure the caller could not
avoid (an unsupported script, an uncoded internal failure); and 5 when the text exceeds the length limit.

#### Scenario: Exit-code contract in a script

- GIVEN a shell script that branches on `$?`
- WHEN it runs `kesha say "hi"` / `--voice xx-none "hi"` / `--rate 9 "hi"` /
  `--voice hi-hm_omega "नमस्ते"` / a 6000-character input
- THEN it observes exit codes 0, 1, 2, 4, and 5 respectively

#### Scenario: Unexpected internal error maps to 4

- WHEN the Engine subprocess dies without emitting an `error` event
- THEN the CLI reports the captured stderr and exits with the Engine's nonzero
  code, or 4 when no `KeshaError` carried one

#### Scenario: A missing FluidAudio voice pack is operational, not internal

- GIVEN the darwin-arm64 build without the Italian voice pack staged
- WHEN Maks runs `kesha say --voice it-im_nicola "Ciao"`
- THEN the run fails with `E_MODEL_MISSING` and the `kesha install --tts it` hint
- AND the process exits 1, the same code the GigaEdge path uses

> *Technical Note — Engine map: `rust/src/cli/say.rs::exit_code_for_tts_err`,
> keyed on the Error code (`E_MODEL_MISSING`, `E_MODEL_DOWNLOAD`, `E_CACHE_CORRUPT`,
> `E_MODEL_LOAD`, `E_VOICE_UNKNOWN` → 1; `E_INVALID_ARG`,
> `E_SSML_INVALID`, `E_TEXT_EMPTY` → 2; `E_TEXT_TOO_LONG` → 5; every other code and
> an uncoded synthesis failure → 4). Voice
> resolution failures return 1 from `rust/src/cli/say.rs::resolve_voice`, which
> is where the `ModelMissing` bails in
> `rust/src/tts/voices.rs::build_kokoro_voice` (ONNX Kokoro) and
> `rust/src/tts/voices.rs::resolve_gigaedge` surface; `--model`/`--voice-file`
> and output-format errors return 2 from `resolve_voice` and
> `rust/src/cli/say.rs::run`.
> `E_SCRIPT_UNSUPPORTED` and the darwin-arm64 late
> `E_MODEL_MISSING` from `models::missing_kokoro_assets` both reach the caller as
> `TtsError::Coded`, so the code alone decides the exit: 4 for the first, 1 for
> the missing pack. CLI side: `KeshaError`
> (`src/engine/events.ts`) carries the Engine exit code exactly as the removed
> `SayError` did, and
> `src/synth.ts::say` pre-checks empty text (2) and the length limit (5).*

### Requirement: `--no-expand-abbrev` works for English on ONNX Kokoro only

`--no-expand-abbrev` SHALL disable the automatic letter-spelling for English on ONNX Kokoro builds, while the
English IPA lexicon and `<say-as interpret-as="characters">` keep working. On every other path (FluidAudio
Kokoro, `ru-giga-*` and the Romance normalizer inside CharsiuG2P) the Engine SHALL emit a `warn`
event, which the CLI SHALL render on stderr on a successful run.

#### Scenario: The flag on the Russian voice warns

- WHEN Maks runs `kesha say --voice ru-giga-m01 --no-expand-abbrev "ФСБ"`
- THEN `ФСБ` is still spelled and the process exits 0
- AND stderr carries one warning that the flag does not apply to this voice

## MODIFIED Requirements

### Requirement: Default voices are male

Every Default voice SHALL be male: `en-am_michael`, `ru-giga-m01`,
`es-em_alex`, `it-im_nicola` and `pt-pm_alex`. There is one documented
female exception: `fr` defaults to `fr-ff_siwis` until a male French voice
exists.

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
- THEN every default is male except `fr-ff_siwis`

> *Technical Note — per-language defaults:
> `rust/src/tts/voices.rs::default_voice_for_lang`, with the brand-rule
> exception comment inline.
> The female voice `ru-giga-f01` is selectable via explicit
> `--voice`. Male because Kesha is a male brand voice. Why the exception:
> Kokoro v1.0 ships no male French voice.*

### Requirement: Script gates — unsupported writing systems fail fast

The Engine SHALL classify the input's letters by writing system, after NFKC
normalisation, before inference on every arm that phonemizes the text itself
(ONNX Kokoro, FluidAudio Kokoro and GigaEdge). When more than half of the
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
- AND the hint says that no Kesha voice speaks it as written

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

### Requirement: Each voice family has a fixed set of scripts its G2P handles

The script gate SHALL treat `en-*`, `es-*`, `fr-*`, `it-*`, `pt-*`, `hi-*` and
`ja-*` voices as Latin, `ru-giga-*` as Cyrillic and Latin, and `zh-*` as Han and Latin,
with fullwidth Latin counting as Latin. Chinese SHALL be supported natively on
darwin-arm64 (Han text, tone-aware Mandarin G2P, voice `zh-zm_050`).

#### Scenario: Mandarin with a Latin product name

- WHEN Maks runs `kesha say --voice zh-zm_050 "我用 Kesha"` on darwin-arm64
- THEN synthesis proceeds with no script warning and exits 0

#### Scenario: Fullwidth Latin on an English voice

- WHEN Sona runs `kesha say --voice en-am_michael "ｈｅｌｌｏ"`
- THEN the text passes the gate as Latin and synthesis exits 0

### Requirement: List installed voices

`kesha say --list-voices` SHALL print one installed Voice id per line, sorted,
to stdout and exit 0. The list covers installed Kokoro voices and the two
GigaEdge Russian voices when their model is installed. With nothing installed stdout SHALL be empty, the
`kesha install --tts` hint SHALL be a `progress` event on stderr, and the
process SHALL still exit 0.

#### Scenario: Maks lists voices on Apple Silicon

- GIVEN Maks ran `kesha install --tts en es ru`
- WHEN Maks runs `kesha say --list-voices`
- THEN stdout lists `en-am_michael`, `es-em_alex`, `ru-giga-f01` and `ru-giga-m01`, sorted, and no `macos-*` voice
- AND the process exits 0

#### Scenario: Nothing installed yet

- GIVEN a fresh machine with no TTS models
- WHEN Ira runs `kesha say --list-voices`
- THEN stdout is empty
- AND stderr carries a `progress` event reading `No voices installed. Run: kesha install --tts`
- AND the process exits 0

> *Technical Note — enumeration: the `list_voices` branch of
> `rust/src/cli/say.rs::run`; the CLI passes the Engine's stdout ids and exit
> code through (`src/synth.ts::listVoiceIds`, shared by the `kesha say` flag
> and the MCP `list_voices` tool: blank lines dropped, a non-event stderr line
> is `E_INTERNAL`). Under `--quiet` the hint is silenced like any other
> progress event, so a fresh machine prints nothing and exits 0. Partial GigaEdge
> installs advertise no `ru-giga-*` voices (same cache gate as synthesis); on darwin-arm64 a FluidAudio voice is listed only when its bundle, text frontend and pack are all present in directories that resolve, the files synthesis checks before it loads a model; an unresolvable directory (no `HOME`) lists none (#1695).
> The hint stays off stdout because stdout is the list,
> and a sentence there is a Voice id to every consumer of the list: the MCP
> `list_voices` tool reported it as one voice with an unknown model and no
> language (#1168).*

## REMOVED Requirements

### Requirement: Typographic quotes are not read aloud by macOS voices

**Reason**: There are no macOS voices.

**Migration**: None.

### Requirement: Native-script Japanese and Hindi route to a system voice on darwin-arm64

**Reason**: There is no voice for these scripts any more.

**Migration**: Transliterate the text into Latin letters.

### Requirement: Missing AVSpeech pieces name their remedy

**Reason**: The `say-avspeech` Sidecar is gone, and `E_SIDECAR_MISSING` with it.

**Migration**: None.

### Requirement: Voice routing resolves --voice, then --lang, then Cyrillic text, then detected language, then the engine default

**Reason**: It loses the scenario that sent native-script Japanese to a system voice.

**Migration**: The requirement "Voice routing takes --voice, …" replaces it, otherwise unchanged.

### Requirement: SSML subset with strict root and graceful tag degradation

**Reason**: It loses the refusal of SSML by system voices, and `E_SSML_UNSUPPORTED` with it.

**Migration**: "SSML has a strict root and degrades gracefully" replaces it, otherwise unchanged.

### Requirement: Exit codes distinguish failure classes

**Reason**: It loses the two scenarios about system voices.

**Migration**: "Exit codes tell the failure classes apart" replaces it, otherwise unchanged.

### Requirement: `--no-expand-abbrev` works for English on ONNX Kokoro and warns elsewhere

**Reason**: It loses the scenario about a system voice.

**Migration**: "`--no-expand-abbrev` works for English on ONNX Kokoro only" replaces it, otherwise unchanged.
