## ADDED Requirements

### Requirement: Russian speaks with a GigaEdge voice

The Engine SHALL offer two Russian voices, `ru-giga-m01` (male) and `ru-giga-f01` (female), on every
shipped platform, at 24 kHz. The same text, voice and rate SHALL give the same audio on every run of one
build.

#### Scenario: Maks speaks a sentence with a link and a command

- GIVEN `kesha install --tts ru` has run
- WHEN Maks runs `kesha say --voice ru-giga-m01 "Код лежит на github.com/drakulavich/kesha-voice-kit. Запусти npm install."`
- THEN the process exits 0 with no warning, and the audio names "гитхаб точка ком" and "эн-пи-эм инстол"

#### Scenario: Ira renders the same line twice

- WHEN Ira runs `kesha say --voice ru-giga-m01 "Сборка прошла" --out a.wav` and again with `--out b.wav`
- THEN `a.wav` and `b.wav` are byte-identical

### Requirement: The old Vosk voice names still speak

A Voice id the Vosk release accepted (`f01`–`f03`, `m01`, `m02` after `ru-vosk-` or `ru-`) SHALL be replaced by the
GigaEdge id of the same gender before any other check, so the run behaves as if the new id was given. Every such
id but `ru-f01` and `ru-m01` SHALL add one `warn` event naming the new id.
`kesha say --list-voices` SHALL NOT list the old ids.

#### Scenario: Sona's script still names the old voice

- WHEN Sona runs `kesha say --voice ru-vosk-m02 "Привет"`
- THEN `ru-giga-m01` speaks and the `voice` event names it
- AND stderr carries one warning that `ru-vosk-m02` is now `ru-giga-m01`, and the process exits 0

#### Scenario: The short form of an old name

- WHEN Sona runs `kesha say --voice ru-m02 "Привет"`
- THEN `ru-giga-m01` speaks with the same warning, and the process exits 0

#### Scenario: Latin text and a flag under an old name

- WHEN Sona runs `kesha say --voice ru-vosk-m02 --no-expand-abbrev "Install Kesha Voice Kit today"`
- THEN the text is spoken and the process exits 0
- AND stderr carries the rename warning and the warning that the flag does not apply

#### Scenario: A Vosk name that never existed

- WHEN Sona runs `kesha say --voice ru-vosk-m09 "Привет"`
- THEN the run fails with `E_VOICE_UNKNOWN` listing `ru-giga-m01` and `ru-giga-f01`, and exits 1

### Requirement: The voice model prepares Russian text

For `ru-giga-*` voices the voice model's own text preparation SHALL read numbers, dates, units, money,
abbreviations, Latin words and links, and SHALL place stress. The Engine SHALL pass it the text with only its
own common steps applied (emoji removal, SSML). A `+` before a vowel SHALL set the stress of that word.

#### Scenario: Maks names a ministry

- WHEN Maks runs `kesha say --voice ru-giga-m01 "Звонили из МВД"`
- THEN `МВД` is spelled ("эм-вэ-дэ") and the process exits 0

#### Scenario: A word in capitals is read as a word

- WHEN Maks runs `kesha say --voice ru-giga-m01 "ДА ЧТО ВЫ"`
- THEN `ДА`, `ЧТО` and `ВЫ` are read as words, not spelled

#### Scenario: A phone number is read in groups

- WHEN Maks runs `kesha say --voice ru-giga-m01 "+7 999 123-45-67"`
- THEN it is read "плюс семь, девятьсот девяносто девять, сто двадцать три, сорок пять, шестьдесят семь"

#### Scenario: Sona moves the stress

- WHEN Sona runs `kesha say --voice ru-giga-m01 "Открой гитх+аб"`
- THEN the stress falls on the second syllable of `гитхаб`

### Requirement: `--no-expand-abbrev` works for English on ONNX Kokoro and warns elsewhere

`--no-expand-abbrev` SHALL disable the automatic letter-spelling for English on ONNX Kokoro builds, while the
English IPA lexicon and `<say-as interpret-as="characters">` keep working. On every other path (FluidAudio
Kokoro, `ru-giga-*`, `macos-*` and the Romance normalizer inside CharsiuG2P) the Engine SHALL emit a `warn`
event, which the CLI SHALL render on stderr on a successful run.

#### Scenario: The flag on the Russian voice warns

- WHEN Maks runs `kesha say --voice ru-giga-m01 --no-expand-abbrev "ФСБ"`
- THEN `ФСБ` is still spelled and the process exits 0
- AND stderr carries one warning that the flag does not apply to this voice

#### Scenario: The flag on a system voice warns

- WHEN Sona runs `kesha say --voice macos-com.apple.voice.compact.ru-RU.Milena --no-expand-abbrev "ФСБ"`
- THEN synthesis succeeds with exit 0
- AND stderr carries one warning that the flag does not apply to this voice

## MODIFIED Requirements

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

#### Scenario: Auto-detection routes Russian to AVSpeech on macOS

- GIVEN Maks's Mac without the Russian voice model, and no `--voice` or `--lang` given
- WHEN Maks runs `kesha say "Привет, это Кеша"`
- THEN no text-language detection runs, because most of the words are Cyrillic
- AND the voice resolves to `macos-com.apple.voice.compact.ru-RU.Milena`
  (zero-install AVSpeech path)
- AND `kesha say` started exactly one Engine process besides the `describe` the CLI caches

#### Scenario: Russian on a Mac with the Russian model

- GIVEN Maks's Mac after `kesha install --tts ru`
- WHEN Maks runs `kesha say "Привет, это Кеша"` with no `--voice` or `--lang`
- THEN the voice resolves to `ru-giga-m01`

#### Scenario: Low-confidence detection falls back to the engine default

- WHEN Sona synthesizes a short ambiguous string detected with confidence 0.3
- THEN routing maps it to no language voice
- AND the Engine synthesizes with its Default voice `en-am_michael`

#### Scenario: Inconclusive detection on mostly Cyrillic text routes to Russian

- GIVEN Ira's Linux runner with no `--voice` or `--lang` given
- WHEN Ira runs `kesha say "Ссылка на документ: docs.google.com/document/d/abc, пароль в 1Password."`
- THEN the voice resolves to `ru-giga-m01`, because most of the words are Cyrillic
  (#1387); on a Mac without the Russian model the same text resolves to Milena

#### Scenario: A short Cyrillic word speaks Russian on macOS

- GIVEN Maks's Mac without the Russian voice model and with no `--voice` or `--lang` given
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
> | `ru`, model installed | `ru-giga-m01` | `ru-giga-m01` | `ru-giga-m01` |
> | `ru`, model not installed | `macos-com.apple.voice.compact.ru-RU.Milena` | `macos-com.apple.voice.compact.ru-RU.Milena` | `ru-giga-m01`, which fails with `E_MODEL_MISSING` |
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
> elsewhere; `ru-*` → GigaEdge (the `giga-` infix is optional; the five `ru-vosk-*` ids map to the voice
> of the same gender); `macos-*` → AVSpeech (suffix
> forwarded as identifier or language code; empty suffix rejected). The routing function takes
> the architecture as well as the platform, since the `hi`/`ja`/`zh` rows map on darwin-arm64 only.*

### Requirement: Default voices are male

Every Default voice SHALL be male: `en-am_michael`, `ru-giga-m01`,
`es-em_alex`, `it-im_nicola` and `pt-pm_alex`. There are three documented
female exceptions: `fr` defaults to `fr-ff_siwis` until a male French voice
exists; on macOS without the Russian model, `ru` with no `--voice` routes to AVSpeech
`macos-com.apple.voice.compact.ru-RU.Milena`, and Hindi in Devanagari routes to
the AVSpeech voice `Lekha`.

#### Scenario: Default English voice is male

- WHEN Maks runs `kesha say "Good morning"` with no voice flags and English
  detected
- THEN synthesis uses `en-am_michael` (American male)

#### Scenario: French falls back to the documented female exception

- WHEN Ira runs `kesha say --voice fr- "Bonjour"` on a Linux runner
- THEN the Engine resolves the empty name to the language default `ff_siwis`
- AND this is the documented brand-rule exception, not a regression

#### Scenario: The three documented exceptions are the only female defaults

- GIVEN a darwin-arm64 Mac without the Russian model
- WHEN Ira lists the default voice of every routed language
- THEN every default is male except `fr-ff_siwis`, the darwin `ru` route to Milena and the darwin Devanagari `hi` route to Lekha

> *Technical Note — per-language defaults:
> `rust/src/tts/voices.rs::default_voice_for_lang`, with the brand-rule
> exception comment inline.
> The female voice `ru-giga-f01` is selectable via explicit
> `--voice`. Male because Kesha is a male brand voice. Why each exception:
> Kokoro v1.0 ships no male French voice; Milena is the zero-install Russian
> path, used only until `kesha install --tts ru`; macOS ships no
> male `hi-IN` voice, so `Lekha` is the only one.*

### Requirement: TTS models are never auto-downloaded

Synthesis SHALL fail loudly, never download, when the required TTS model is
not in the Model cache. The failure carries Error code `E_MODEL_MISSING` and an
actionable `kesha install --tts` hint, and exits 1: the voice is rejected while
it is being resolved, before synthesis starts. The darwin-arm64 FluidAudio
Kokoro voices sit outside the Model cache and have a check of their own (next
requirement).

#### Scenario: Synthesis with installed models stays offline

- GIVEN the English Kokoro model is installed
- WHEN Ira runs `kesha say "ready" --out ready.wav` on an air-gapped runner
- THEN synthesis succeeds with no network access

#### Scenario: Missing Russian model

- GIVEN the Russian model is not installed
- WHEN Maks runs `kesha say --voice ru-giga-m01 "привет"`
- THEN stderr reads `voice 'ru-giga-m01' not installed. run: kesha install --tts ru`
  with Error code `E_MODEL_MISSING`
- AND the process exits 1 without downloading anything

#### Scenario: Mandarin voice on an English-only Apple Silicon install

- GIVEN a darwin-arm64 machine where only `kesha install --tts en` has run
- WHEN Maks runs `kesha say --voice zh-zm_050 "你好"`
- THEN stderr carries Error code `E_MODEL_MISSING`, names missing asset paths,
  and hints `kesha install --tts zh`
- AND the process exits 1 without downloading anything

> *Technical Note — model presence gates:
> `rust/src/tts/voices.rs::build_kokoro_voice` (ONNX Kokoro) and
> its Russian counterpart. `macos-*` voices need no model download.
> The darwin-arm64 pre-check is `rust/src/models/staging.rs::missing_kokoro_assets`,
> called from `rust/src/tts/fluid_kokoro.rs::with_kokoro` alongside
> `fluidaudio_rs::set_offline_mode(true)` — two defences because neither covers
> the other: the flag stops upstream's repo downloads but not its
> `AssetDownloader` (#823). Its required set is derived from the same staging
> manifests the install uses, so a manifest change cannot leave the check
> behind. The error is a `CodedError { ModelMissing }` that reaches the caller
> as `TtsError::Coded`, and `rust/src/cli/say.rs::exit_code_for_tts_err` maps
> `ModelMissing` to exit 1, the same as a voice-resolution failure; a file that exists but is truncated slips past and surfaces
> as the same message from FluidAudio's `AssetsUnavailable`. What install
> stages: installation spec, "On darwin-arm64, `--tts` stages FluidAudio's
> Kokoro assets outside the Model cache".*

### Requirement: Text normalization expands acronyms and numbers per language

Normalization SHALL run before G2P. English: uppercase tokens of 2–5
characters are letter-spelled unless they appear on the English stop-list or in
the IPA lexicon (which supplies a fixed pronunciation); currency amounts
(`$`, `€`, `£` followed by digits, with an optional decimal part) and
comma-grouped integers (`1,234,567`) are verbalized with their unit before the
text reaches any English engine, including the darwin-arm64 FluidAudio
handoff, and exactly once on every path.

#### Scenario: English initialism is letter-spelled, lexicon word is not

- WHEN Ira runs `kesha say "Parse the JSON with the IBM SDK"`
- THEN `JSON` is pronounced "jason" (IPA lexicon hit)
- AND `IBM` is spelled letter by letter
- AND `SDK` is spelled letter by letter

#### Scenario: Stop-listed word-acronym reads as a word

- WHEN Maks runs `kesha say "NASA launched it"`
- THEN `NASA` is read as a word, not "en a es a"

#### Scenario: Russian initialism vs pronounceable acronym

- WHEN Maks runs `kesha say --voice ru-giga-m01 "ФСБ и ВОЗ"`
- THEN `ФСБ` is spelled "эф-эс-бэ" and `ВОЗ` is read as a word

#### Scenario: Spanish numbers and acronyms

- WHEN Ira runs `kesha say --voice es-em_alex "El DNI cuesta 12 euros, dice la OTAN"`
- THEN `12` is expanded to "doce", `DNI` is spelled "de ene i"
- AND `OTAN` (stop-listed) is read as a word

#### Scenario: --no-expand-abbrev disables spelling but not the lexicon

- WHEN Sona runs `kesha say --no-expand-abbrev "EPAM hired IBM"`
- THEN `IBM` passes through unspelled
- AND `EPAM` still uses its IPA lexicon pronunciation

#### Scenario: --no-expand-abbrev on an engine that cannot honor it warns

- GIVEN the released darwin-arm64 build, whose `en-*` voices run on FluidAudio
- WHEN Sona runs `kesha say --voice en-am_michael --no-expand-abbrev "IBM"`
- THEN `IBM` is still spelled letter by letter, because the initialism rule
  lives inside FluidAudio's G2P
- AND the Engine emits a `warn` event naming where the flag does apply, which
  the CLI renders on stderr

#### Scenario: --no-expand-abbrev on an old engine warns instead of lying

- GIVEN an Engine whose describe document does not list `tts.en_acronym_expansion` in `features`
- WHEN Ira passes `--no-expand-abbrev`
- THEN the CLI omits the flag from the argv it spawns, because the schema row
  is `whenUngated: drop`, and renders one warning naming the flag and the
  features this build lacks — never a silent drop, never a refusal of a
  request the Engine can otherwise serve

#### Scenario: English currency is spoken with its unit

- WHEN Ira runs `kesha say --voice en-am_michael 'It costs $1,234.56' --out n.wav`
- THEN `n.wav` round-trips through ASR with the amount and the word "dollars"
- AND `$5` is read as "five dollars"
- AND `$1,234.56` reads "one thousand two hundred thirty four dollars and fifty six cents"

#### Scenario: A formatted Russian phone number is read digit by digit

- WHEN Maks runs `kesha say --voice ru-giga-m01 --ssml '<speak><say-as interpret-as="characters">79991234567</say-as></speak>' --out p.wav`
- THEN `p.wav` round-trips as eleven single digits
- AND the same number in plain text is read in groups

> *Technical Note — the `protocol-v4` delta (archived) wrote this scenario as
> a refusal, where the spec before it had drop-and-warn with a version remedy; the landed row is `whenUngated: drop` and the warning
> is built by `validateArgv` (`src/engine/describe.ts`, drop branch), so the
> main spec was corrected at the archive sync (PR #1191) rather than the code.*

> *Technical Note — English: 30-entry stop-list (OK/NO/GO/…/NASA/NATO/AIDS/
> OPEC/IKEA/ASCII/NAFTA/LASER/RADAR/SCUBA) and IPA lexicon (EPAM, JSON, JPEG,
> GIF, SQL, ASAP, CRUD, JWT, OAuth, Microsoft, Anthropic, Claude, Kubernetes,
> PostgreSQL, GraphQL, Linux, Tokio, macOS, Granola) in
> `rust/src/tts/en/acronym.rs` (`STOP_LIST`, `IPA_LEXICON`); the lexicon fires
> even with `--no-expand-abbrev` (test `ipa_fires_even_without_auto_expand`).
> Russian: the voice model's own text preparation. Romance languages: numbers 0–999,999
> (`rust/src/tts/normalize/numbers.rs`), letter tables and stop-lists
> `ES_STOP_LIST` = OTAN, OVNI, SIDA, OPEP, OEA, ONU, FIFA, OMS;
> `FR_STOP_LIST` = OTAN, OVNI, SIDA, FIFA, OPEP, ONU, OMS;
> `IT_STOP_LIST` = FIAT, NATO, FIFA, AIDS, ONU;
> `PT_STOP_LIST` = OTAN, OVNI, SIDA, AIDS, FIFA, ONU, OMS
> (`rust/src/tts/normalize/acronyms.rs`, the `*_STOP_LIST` constants beside
> the `*_LETTERS` tables) — curated seeds, not
> exhaustive. Six-plus-character all-caps words (UNESCO) pass through
> untouched. The hand-written capability gate of `--no-expand-abbrev` that
> `src/synth.ts` once carried (`applyNoExpandAbbrev`) is replaced by the
> generic `validateArgv` in `src/engine/describe.ts`.*

### Requirement: Script gates — unsupported writing systems fail fast

The Engine SHALL classify the input's letters by writing system, after NFKC
normalisation, before inference on every arm that phonemizes the text itself
(ONNX Kokoro, FluidAudio Kokoro and GigaEdge). When the dominant script (more than
half of the letters) is one the chosen voice's G2P cannot pronounce, the run
SHALL fail before any model loads with `E_SCRIPT_UNSUPPORTED` naming the script
and the voice, and the hint SHALL list installed voices that handle that
script.

#### Scenario: Maks synthesizes Mandarin on Apple Silicon

- WHEN Maks runs `kesha say --voice zh-zm_050 "你好，我叫凯沙"`
- THEN the Han text is synthesized with Mandarin G2P
- AND the process exits 0

#### Scenario: Devanagari fails fast

- WHEN Maks runs `kesha say --voice hi-hm_omega "नमस्ते"`
- THEN the run fails with `E_SCRIPT_UNSUPPORTED`
- AND the process exits 4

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
- AND the hint names an installed voice that can speak it, when one exists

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
darwin-arm64 (Han text, tone-aware Mandarin G2P, voice `zh-zm_050`). On
darwin-arm64 the hint for an unsupported script SHALL name the `macos-*`
voices for the matching locale.

#### Scenario: Mandarin with a Latin product name

- WHEN Maks runs `kesha say --voice zh-zm_050 "我用 Kesha"` on darwin-arm64
- THEN synthesis proceeds with no script warning and exits 0

#### Scenario: Fullwidth Latin on an English voice

- WHEN Sona runs `kesha say --voice en-am_michael "ｈｅｌｌｏ"`
- THEN the text passes the gate as Latin and synthesis exits 0

### Requirement: List installed voices

`kesha say --list-voices` SHALL print one installed Voice id per line, sorted,
to stdout and exit 0. The list covers installed Kokoro voices, the two
GigaEdge Russian voices when their model is installed, and the OS-provided
`macos-*` voices on macOS. With nothing installed stdout SHALL be empty, the
`kesha install --tts` hint SHALL be a `progress` event on stderr, and the
process SHALL still exit 0.

#### Scenario: Maks lists voices on Apple Silicon

- GIVEN Maks ran `kesha install --tts en es ru`
- WHEN Maks runs `kesha say --list-voices`
- THEN stdout lists `en-am_michael`, `es-em_alex`, `ru-giga-f01`, `ru-giga-m01`, and his
  installed `macos-*` voices, sorted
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
> AVSpeech enumeration is best-effort: a missing Sidecar still shows
> Kokoro/GigaEdge voices. The hint stays off stdout because stdout is the list,
> and a sentence there is a Voice id to every consumer of the list: the MCP
> `list_voices` tool reported it as one voice with an unknown model and no
> language (#1168).*

### Requirement: Supported SSML tags shape the audio

Under `--ssml` the Engine SHALL honor `<break time>` (silence, default 250 ms,
capped at 30 s), `<say-as interpret-as="characters">` (letter by letter),
`<phoneme alphabet="ipa" ph>` (bypasses G2P where the engine accepts IPA;
`alphabet` defaults to ipa), `<emphasis>` (`level="none"` strips `+`
markers) and `<prosody rate>` wrapping the whole
utterance. On a voice with no IPA input (darwin-arm64 FluidAudio Kokoro,
`ru-giga-*`) `<phoneme>` SHALL be stripped with one stderr warning and its text spoken.

#### Scenario: Sona spells an initialism with say-as

- WHEN Sona runs `kesha say --ssml '<speak><say-as interpret-as="characters">abc</say-as></speak>'`
- THEN the audio spells "a", "b", "c" letter by letter and the process exits 0

#### Scenario: A phoneme in another alphabet

- WHEN Maks passes `<speak><phoneme alphabet="x-sampa" ph="kES@">Kesha</phoneme></speak>`
- THEN stderr warns that the alphabet is not supported
- AND `Kesha` is spoken from its text and the process exits 0

#### Scenario: A phoneme on the Russian voice

- WHEN Maks runs `kesha say --ssml --voice ru-giga-m01 '<speak><phoneme alphabet="ipa" ph="ˈslovə">слово</phoneme></speak>'`
- THEN `слово` is spoken from its text and the process exits 0
- AND stderr carries one warning that the voice ignores `<phoneme>`

## REMOVED Requirements

### Requirement: `--no-expand-abbrev` disables letter-spelling where the engine allows it and warns elsewhere

**Reason**: The flag no longer reaches Russian, whose text the voice model prepares. Replaced by "`--no-expand-abbrev` works for English on ONNX Kokoro and warns elsewhere".

**Migration**: None. With a Russian voice the flag now warns and the run succeeds.

### Requirement: Russian normalization spells initialisms and reads phone numbers digit by digit

**Reason**: The GigaEdge text preparation reads initialisms, numbers and phone numbers itself. Running Kesha's rules before it would hide the number forms it needs for case agreement.

**Migration**: None. Initialisms are still spelled. A phone number is read in groups instead of digit by digit; `<say-as interpret-as="characters">` still reads single digits.
