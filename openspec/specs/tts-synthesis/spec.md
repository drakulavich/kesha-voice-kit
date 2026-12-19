# TTS Synthesis Specification

## Purpose

`kesha say` turns text into speech, entirely locally. Maks pipes Russian and
English replies into Telegram voice notes; Ira scripts batch narration in CI;
Sona calls the same path through the `say()` Core API and the MCP server. The
CLI resolves a Voice id, spawns the Engine, and streams audio bytes to stdout
(or `--out`), keeping stderr for progress and errors. Three TTS engines sit
behind one flag surface: Kokoro (Kokoro-82M, 24 kHz), GigaEdge (Russian,
24 kHz), and AVSpeech (macOS system voices via the
`say-avspeech` Sidecar).

## Non-Goals

- TTS never downloads the Engine or models (Never-auto-download rule); missing
  models fail with a `kesha install --tts` hint.
- No streaming synthesis — output is a finished audio file or byte buffer
  (`--stdin-loop` is an internal Engine mode, not a public contract).
- No voice cloning or custom voice training.
- Hindi and Japanese native-script synthesis are explicitly out of scope today
  (see Script gates below and Open Issues).
- Audio playback — `kesha say` produces bytes; playing them is the caller's job.

## Requirements

### Requirement: Synthesize text to speech with pipe-friendly output

The CLI SHALL synthesize the given text (the positional argument, else stdin)
and write the audio bytes to stdout, or with `--out
<path>` to that file, leaving stdout empty. Progress and errors SHALL go to
stderr. Text and flags SHALL be checked before any voice is resolved or
subprocess runs, each refusal as its scenario states. The text SHALL never be a
subprocess argument, so no input causes a spawn failure or stack trace. `Synthesizing …` SHALL print only after every
check passes.

#### Scenario: Maks pipes a voice note to a file

- GIVEN the Engine and English TTS models are installed
- WHEN Maks runs `kesha say "Hello from Kesha" > hello.wav`
- THEN `hello.wav` contains a playable WAV file
- AND nothing but audio bytes went to stdout
- AND the process exits 0

#### Scenario: Ira pipes text via stdin in CI

- WHEN Ira runs `echo "Build passed" | kesha say --out status.wav`
- THEN the text is read from stdin and synthesized into `status.wav`
- AND the `Synthesizing default voice -> status.wav...` progress line (voice
  label or `default voice`) goes to stderr
- AND the process exits 0

#### Scenario: No text and interactive stdin

- WHEN Maks runs `kesha say` in a terminal with no piped input
- THEN stderr explains that text or piped stdin is required
- AND the process exits 2 without spawning the Engine

#### Scenario: Text over the 5000-character limit

- WHEN Sona calls `say()` with a 5001-character string
- THEN the call fails with Error code `E_TEXT_TOO_LONG` naming the limit and
  the actual length
- AND the Exit code is 5 (CLI path) — distinct from generic invalid input

#### Scenario: Empty text after trimming

- WHEN Ira runs `printf '   ' | kesha say`
- THEN the run fails with `E_TEXT_EMPTY` and exits 2

#### Scenario: A megabyte on stdin is still a length error

- WHEN Ira runs `kesha say --out big.wav < big1mb.txt` with no `--voice` or `--lang`
- THEN stderr carries one `error [E_TEXT_TOO_LONG]: …` line and nothing else
- AND the process exits 5 without spawning any Engine subprocess

#### Scenario: A NUL byte in the text

- WHEN Maks runs `printf 'null\x00byte' | kesha say --out o.wav`
- THEN stderr carries one `error [E_INVALID_ARG]: text contains a NUL byte` line
- AND the process exits 2 without a stack trace

#### Scenario: An explicit empty argument does not wait on stdin

- WHEN a producer keeps a pipe open and runs `producer | kesha say ""`
- THEN the run fails at once with `E_TEXT_EMPTY` and exits 2
- AND no `Synthesizing …` line was printed

#### Scenario: A flag without its value

- WHEN Ira runs `kesha say hi --out`
- THEN stderr reads `error [E_INVALID_ARG]: --out needs a value`
- AND stdout is empty and the process exits 2 without spawning the Engine

#### Scenario: Every string flag needs a value

- WHEN Ira ends a `kesha say hi` command with any one of `--out`, `--voice`,
  `--lang`, `--format`, `--rate`, `--bitrate` or `--sample-rate` and no value
- THEN stderr reads `error [E_INVALID_ARG]: <flag> needs a value` for that flag
- AND stdout is empty and the process exits 2

#### Scenario: A character device as the output path

- WHEN Maks runs `kesha say "probe" --out /dev/stdout > out.bin`
- THEN the run fails with `E_INVALID_ARG` telling him to omit `--out` to write to stdout
- AND `out.bin` is empty and the process exits 2
- AND `/dev/null` and `/dev/fd/N` are refused the same way

#### Scenario: A FIFO as the output path keeps streaming

- GIVEN `mkfifo pipe.wav` and a reader on it
- WHEN Ira runs `kesha say "probe" --out pipe.wav`
- THEN the reader receives the WAV bytes and the process exits 0

> *Technical Note — the limit is `MAX_TEXT_CHARS = 5000`, counted in Unicode
> code points (`Array.from(text).length` / `chars().count()`), enforced in both
> the CLI (`src/synth.ts::MAX_TEXT_CHARS`, checked in `src/synth.ts::say`) and
> the Engine (`rust/src/tts/mod.rs::MAX_TEXT_CHARS`). TTY guard:
> `src/cli/say.ts::shouldRejectMissingSayText`. Stdin is trimmed before the
> empty check (`src/cli/say.ts::resolveText`,
> `rust/src/cli/say.rs::validate_text`). Text-language detection reads the text
> on stdin, which is why no input length or byte can fail the spawn. A
> character-device `--out` is refused because the Engine's stdout is the CLI's
> pipe and the bytes would be lost; a FIFO or a regular file is accepted.*

### Requirement: Emoji are not read aloud

The CLI SHALL drop emoji from the text before synthesis on every voice, keeping
`©`, `®` and `™`. Text made of emoji alone SHALL reach the Engine unchanged.

#### Scenario: An emoji in a Russian reply

- WHEN Ira runs `kesha say "Ты сегодня придёшь? 😊 Если нет, напиши"`
- THEN the voice speaks the sentence and nothing for the emoji

> *Technical Note — `src/synth.ts::dropEmoji` removes `\p{RGI_Emoji}` and
> any other `\p{Extended_Pictographic}` code point (#1388). Emoji-only text is
> left to the Engine as before (see the Emoji-only text scenario).*

### Requirement: Typographic quotes are not read aloud by macOS voices

On `macos-*` voices the Engine SHALL keep typographic quotation marks from
being spoken. The apostrophe `’` SHALL reach the voice unchanged.

#### Scenario: A company name in guillemets

- WHEN Maks runs `kesha say "Офис «Ромашка»." --out o.wav` and the macOS
  Russian voice speaks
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
> elsewhere; `ru-*` → GigaEdge (the `giga-` infix is optional); `macos-*` → AVSpeech (suffix
> forwarded as identifier or language code; empty suffix rejected). The routing function takes
> the architecture as well as the platform, since the `hi`/`ja`/`zh` rows map on darwin-arm64 only.*

### Requirement: An unknown Voice id fails with E_VOICE_UNKNOWN

An unparseable or unsupported Voice id SHALL fail with `E_VOICE_UNKNOWN` (exit 1), listing every
prefix the build routes.

#### Scenario: Unknown voice id

- WHEN Ira runs `kesha say --voice gibberish "test"`
- THEN the Engine reports that a Voice id must be in `lang-name` form, with
  Error code `E_VOICE_UNKNOWN`
- AND the process exits 1

#### Scenario: Unsupported voice language

- WHEN Maks runs `kesha say --voice de-something "Hallo"`
- THEN the run fails with `E_VOICE_UNKNOWN` listing the supported prefixes
- AND on the darwin-arm64 build that list includes `zh-*`, `ja-*` and `hi-*`
- AND the process exits 1

### Requirement: Native-script Japanese and Hindi route to a system voice on darwin-arm64

On darwin-arm64, Voice routing SHALL send `ja` and `hi` text whose dominant
script is native (kana/han, Devanagari) to an installed AVSpeech voice for that
locale, a male one when the machine has it, and SHALL keep romanized text on
the Kokoro voice.

#### Scenario: Devanagari Hindi speaks through Lekha

- GIVEN Maks's Mac with the `hi-IN` AVSpeech voice `Lekha` and no `--voice` given
- WHEN Maks runs `kesha say --lang hi "नमस्ते दोस्त"`
- THEN synthesis uses the `macos-*` voice `Lekha` and exits 0
- AND this is the documented Hindi exception to male defaults

#### Scenario: Romanized Hindi stays on Kokoro

- GIVEN Maks's Mac with no `--voice` given
- WHEN Maks runs `kesha say --lang hi "Namaste dost, kaise ho?"`
- THEN synthesis uses `hi-hm_omega`, not an AVSpeech voice

> *Technical Note — the Kokoro `ja`/`hi` voices handle Latin input only, which
> is why native-script text needs a system voice. macOS ships no male `hi-IN`
> voice, so Hindi falls to `Lekha`, a documented exception. Override:
> `rust/src/tts/voices.rs::route_voice` (T2-10).*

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

### Requirement: FluidAudio voice assets are checked on disk before synthesis

On darwin-arm64, before the FluidAudio bridge is initialized, synthesis SHALL
confirm that every asset the requested voice needs (its bundle's model chain,
that voice's own pack and the variant's G2P assets) is already on disk, and
refuse with `E_MODEL_MISSING` when any is absent. The message SHALL name the
first few missing paths, and the refusal exits 1.

#### Scenario: A staged voice synthesizes offline

- GIVEN a darwin-arm64 machine where `kesha install --tts it` has run
- WHEN Maks runs `kesha say --voice it-im_nicola "Ciao" --out ciao.wav` with no network
- THEN `ciao.wav` contains speech and nothing was fetched

#### Scenario: A deleted G2P asset is named, not fetched

- GIVEN a darwin-arm64 install where one G2P asset of the English variant was deleted after `kesha install --tts en`
- WHEN Ira runs `kesha say --voice en-am_michael "hi"`
- THEN stderr carries `E_MODEL_MISSING` naming the deleted path
- AND nothing is downloaded

> *Technical Note — refusing up front is what makes the Never-auto-download
> rule hold here, because upstream's asset downloader consults no offline
> switch and would otherwise fetch a voice pack that
> `kesha install --tts <other-lang>` never staged. Exit 1 follows "The exit
> code follows the Error code's class".*

### Requirement: Output formats — wav, ogg-opus, flac

The CLI SHALL produce one of three Output formats (TTS): **wav** (default;
IEEE-float mono at the engine's native sample rate), **ogg-opus** (mono Opus in
an OGG container), and **flac** (lossless 16-bit, native rate, no encoder
knobs). Without `--format` the format SHALL follow the `--out` extension
(`.wav` → wav; `.ogg`/`.opus`/`.oga` → ogg-opus; `.flac` → flac; anything else
→ wav). `opus` and `ogg` SHALL be aliases for `ogg-opus`. An unknown
`--format` value exits 2.

#### Scenario: Maks makes a Telegram-ready voice note

- WHEN Maks runs `kesha say --format ogg-opus "Уже еду" --out note.ogg`
- THEN `note.ogg` is a mono OGG/Opus file at 24 kHz, 32 kbps
- AND Telegram renders it as a native voice message

#### Scenario: Format inferred from the --out extension

- WHEN Ira runs `kesha say "done" --out done.opus`
- THEN the output is ogg-opus without any `--format` flag

#### Scenario: Alias accepted

- WHEN Sona passes `--format opus`
- THEN it is treated exactly as `--format ogg-opus`

#### Scenario: Unknown format

- WHEN Ira runs `kesha say --format mp3 "test"`
- THEN stderr lists the supported formats (wav, ogg-opus, flac)
- AND the process exits 2 without spawning the Engine

#### Scenario: Opus knobs rejected for WAV

- WHEN Maks runs `kesha say --bitrate 64000 "test" --out test.wav`
- THEN stderr explains `--bitrate` and `--sample-rate` are only valid with
  `--format ogg-opus`
- AND the process exits 2

#### Scenario: Bitrate out of the Opus range

- WHEN Ira runs `kesha say --format ogg-opus --bitrate 1000 "test"`
- THEN stderr reads `error [E_INVALID_ARG]: --bitrate must be between 6000 and 510000 bps`
- AND the process exits 2 without synthesizing anything

> *Technical Note — format parsing and aliases:
> `rust/src/tts/encode.rs::OutputFormat::from_str` mirrored in
> `src/cli/say.ts::parseFormatFlag`; extension inference:
> `rust/src/tts/encode.rs::format_from_extension`, resolution order
> (`--format` > `--out` extension > wav default):
> `rust/src/cli/say.rs::resolve_output_format`. Opus constraints: `OPUS_VALID_SR = {8000, 12000, 16000, 24000, 48000}`
> (`rust/src/tts/encode.rs::OPUS_VALID_SR`), bitrate `6000..=510000`
> (both checked in `rust/src/tts/encode.rs::encode_ogg_opus`), defaults 32000 bps
> / 24000 Hz (`rust/src/tts/encode.rs::OutputFormat::ogg_opus_default`). Native
> rates: Kokoro and GigaEdge 24 kHz, AVSpeech the voice's own (resampled for Opus, kept as-is for
> wav/flac). FLAC quantizes f32 to 16-bit PCM
> (`rust/src/tts/encode.rs::encode_flac`). The CLI pre-validates knob/format
> combinations (`src/cli/say.ts::resolveSayFlags`); the Engine repeats the check
> authoritatively.*

### Requirement: Opus encoder knobs are bounded and checked before synthesis

For ogg-opus, `--bitrate` SHALL accept 6000–510000 bps (default 32000) and
`--sample-rate` one of 8000/12000/16000/24000/48000 Hz (default 24000).
`--bitrate` or `--sample-rate` with any non-opus format SHALL exit 2. A
`--bitrate` out of range SHALL be rejected with `E_INVALID_ARG`, exit 2, by the
CLI before the spawn and by the Engine before synthesis, never after audio has
been produced.

#### Scenario: Ira asks for a high-quality note

- WHEN Ira runs `kesha say --format ogg-opus --bitrate 64000 --sample-rate 48000 "done" --out done.ogg`
- THEN `done.ogg` is mono OGG/Opus at 48 kHz, 64 kbps, and the process exits 0

#### Scenario: The Engine refuses a bitrate the CLI never saw

- WHEN a caller runs `kesha-engine say --format ogg-opus --bitrate 1000 "hi"` directly
- THEN stderr carries an `error` event with code `E_INVALID_ARG`
- AND the process exits 2 with no audio on stdout

### Requirement: Speaking rate is bounded

The CLI SHALL accept `--rate` between 0.5 and 2.0 inclusive (default 1.0) and
exit 2 for values outside that range or non-numeric values. The Engine SHALL
enforce the same bounds on every door (`say` and `--stdin-loop`), answering
`E_INVALID_ARG` exit 2 for a non-finite or out-of-range rate before any
synthesis engine is chosen. Any text the Engine can synthesize at rate 1.0
SHALL synthesize at every rate in the range.

#### Scenario: Slower narration

- WHEN Maks runs `kesha say --rate 0.8 "Read this slowly"`
- THEN synthesis runs at 0.8× speed and exits 0

#### Scenario: Rate out of range

- WHEN Ira runs `kesha say --rate 3.0 "test"`
- THEN stderr reads `--rate must be between 0.5 and 2.0.`
- AND the process exits 2

#### Scenario: Non-numeric rate

- WHEN Ira runs `kesha say --rate fast "test"`
- THEN stderr reads `--rate must be a finite number.`
- AND the process exits 2

#### Scenario: The Engine refuses a rate it cannot run

- WHEN a caller runs `kesha-engine say --rate 0 "hello"` directly
- THEN stderr carries one `error` event with code `E_INVALID_ARG` naming the 0.5–2.0 range
- AND the process exits 2 rather than dying with a signal and empty output

#### Scenario: Slow narration of a long paragraph

- GIVEN 600 words of unpunctuated English text
- WHEN Maks runs `kesha say --rate 0.5 "$(cat words.txt)" --out slow.wav`
- THEN the run exits 0 and every word of the input survives the ASR round trip of `slow.wav`

> *Technical Note — validation: `src/cli/say.ts::parseRateFlag`. The CLI omits
> `--rate` from the Engine argv when it equals 1.0
> (`src/synth.ts::buildSayArgs`). An SSML
> whole-utterance `<prosody rate>` multiplies with `--rate`; the product is
> clamped to 0.5–2.0 (`rust/src/tts/ssml/rate.rs`). For `macos-*` AVSpeech voices
> the multiplier is forwarded to the sidecar as `--rate <value>`
> (`rust/src/tts/avspeech.rs::synthesize`) and mapped piecewise-linearly onto
> `AVSpeechUtterance.rate` (user 0.5/1.0/2.0 → AVSpeech 0.0/0.5/1.0), #546.
> The Engine's own check means a caller that bypasses the CLI never reaches a
> trap. On the darwin-arm64 FluidAudio path the text is chunked by a budget
> that scales with the rate and the chunks are rejoined at their seams, so the
> upstream acoustic-frame cap is never visible to the user.*

### Requirement: SSML subset with strict root and graceful tag degradation

With `--ssml`, the input SHALL be parsed as SSML with a `<speak>` root
element; anything else fails with `E_SSML_INVALID`. Every parse error, a
malformed attribute such as `<break time="abc"/>` included, SHALL be
`E_SSML_INVALID` naming the tag and the accepted forms, never `E_INTERNAL`.
`<!DOCTYPE>` anywhere and relative-percent prosody rates (`+25%`/`-25%`) SHALL
be rejected the same way. AVSpeech (`macos-*`) voices SHALL reject `--ssml`
with `E_SSML_UNSUPPORTED`.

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

#### Scenario: AVSpeech rejects SSML

- WHEN Maks runs `kesha say --ssml --voice macos-en-US '<speak>hi</speak>'`
- THEN the run fails with `E_SSML_UNSUPPORTED`
- AND the process exits 4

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
> `rust/src/tts/ssml/walker.rs::span_priority`). AVSpeech rejection:
> `rust/src/tts/say.rs::say_avspeech`. FluidAudio Kokoro warn-skips `<phoneme>`
> (internal G2P only) and reads `<say-as characters>` content as plain text
> (`rust/src/tts/say.rs::FluidKokoroSink`).*

### Requirement: Supported SSML tags shape the audio

Under `--ssml` the Engine SHALL honor `<break time>` (silence, default 250 ms,
capped at 30 s), `<say-as interpret-as="characters">` (letter by letter),
`<phoneme alphabet="ipa" ph>` (bypasses G2P where the engine accepts IPA;
`alphabet` defaults to ipa), `<emphasis>` (`level="none"` strips `+`
markers) and `<prosody rate>` wrapping the whole
utterance. On a voice with no IPA input (darwin-arm64 FluidAudio Kokoro,
`ru-giga-*`) `<phoneme>` SHALL be stripped with one warning and its text spoken.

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

### Requirement: Unknown SSML content degrades to its text

Under `--ssml`, an unknown tag SHALL emit one stderr warning per tag name and
be stripped with its text content kept, and CDATA sections SHALL be spoken as
text. A document with no speakable content after parsing SHALL fail with
`E_TEXT_EMPTY`.

#### Scenario: Two unsupported audio tags keep their words

- WHEN Sona passes `<speak><audio src="x.wav">fallback words</audio> and <audio src="y.wav">more</audio></speak>`
- THEN stderr warns once that `<audio>` is not supported
- AND "fallback words and more" is synthesized

#### Scenario: A document with nothing to speak

- WHEN Ira runs `kesha say --ssml '<speak></speak>'`
- THEN the run fails with `E_TEXT_EMPTY` and exits 2

### Requirement: An SSML break adds exactly the silence it asks for

A `<break>` SHALL add exactly the silence it asks for, with the engine's own
edge padding trimmed from the synthesized runs on either side, so the break
length is the only gap.

#### Scenario: Ten half-second breaks add five seconds

- WHEN Maks puts ten `<break time="500ms"/>` between eleven words on `en-am_michael`
- THEN the file is about five seconds longer than the same words without breaks, not nine

#### Scenario: A break over the cap

- WHEN Ira passes `<speak>one <break time="60s"/> two</speak>`
- THEN the silence between the words lasts 30 s, the cap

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

### Requirement: Spanish, French, Italian and Portuguese normalization expands numbers and acronyms

For Spanish, French, Italian and Portuguese, Normalization SHALL expand
integers 0–999,999 to words and letter-spell 2–5-character uppercase acronyms
with that language's letter names, except the word-acronyms on that
language's stop-list.

#### Scenario: Ira narrates an Italian headline

- WHEN Ira runs `kesha say --voice it-im_nicola "La RAI ha 3 canali"`
- THEN `3` is read as "tre" and `RAI` is spelled with Italian letter names
- AND the process exits 0

#### Scenario: Stop-listed and long acronyms in Portuguese

- WHEN Ira runs `kesha say --voice pt-pm_alex "A FIFA e a UNESCO"`
- THEN `FIFA` (stop-listed) is read as a word
- AND `UNESCO` (six letters) passes through unspelled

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

### Requirement: Minority and unpronounceable scripts are reported, never internal errors

Synthesis SHALL proceed when only a minority of the letters are in a script the
voice cannot pronounce, and one `warn` event SHALL name the tokens
that will be mispronounced, for every such script the text contains. Text with
no pronounceable content at all (emoji only, punctuation only) and a single
token the G2P rejects SHALL be `E_SCRIPT_UNSUPPORTED`, never `E_INTERNAL` and
never a raw library line.

#### Scenario: An English sentence quoting a Russian word

- WHEN Ira runs `kesha say --voice en-am_michael "Maks always says привет to the team"`
- THEN synthesis proceeds and exits 0
- AND stderr carries one warning naming `привет`

#### Scenario: Punctuation-only text

- WHEN Sona runs `kesha say --voice en-am_michael "?!..."`
- THEN stderr carries exactly one `error [E_SCRIPT_UNSUPPORTED]: …` line
- AND no raw engine line appears

### Requirement: Castilian Spanish synthesizes with Latin-American phonology and a note

Castilian Spanish (`--lang es-ES`) SHALL synthesize with Latin-American
phonology (*seseo*) and print a one-time stderr note saying so.

#### Scenario: Ira narrates a Castilian place name

- GIVEN Ira's Linux runner
- WHEN Ira runs `kesha say --voice es-em_alex --lang es-ES "Zaragoza y Cáceres" --out z.wav`
- THEN `z.wav` contains speech and the process exits 0
- AND stderr carries the Castilian note exactly once

#### Scenario: Latin-American Spanish prints no note

- WHEN Ira runs `kesha say --voice es-em_alex --lang es-MX "cielo"`
- THEN stderr carries no Castilian note

> *Technical Note — the upstream CharsiuG2P export has no Castilian θ tag
> (#511), so θ cannot be produced.*

### Requirement: A listed voice has its models installed

A voice `kesha say --list-voices` prints SHALL NOT fail synthesis with
`E_MODEL_MISSING`. On darwin-arm64 a Kokoro voice is listed when its FluidAudio
bundle, text frontend and voice pack are all staged. Elsewhere it is listed when
its `.bin` pack and the shared `model.onnx` are cached, and for `es`, `fr`, `it`
and `pt` the CharsiuG2P model too.

#### Scenario: English only on Apple Silicon

- GIVEN Ira ran `kesha install --tts en` and nothing else
- WHEN Ira runs `kesha say --list-voices`
- THEN stdout lists `en-am_michael` and no `es-`, `fr-`, `hi-`, `it-`, `ja-`,
  `pt-` or `zh-` voice

#### Scenario: Voice pack without the model on Linux

- GIVEN Ira's cache holds `am_michael.bin` but no `model.onnx`
- WHEN Ira runs `kesha say --list-voices`
- THEN stdout lists no `en-` voice

#### Scenario: Spanish pack without its G2P model on Linux

- GIVEN Ira's cache holds `model.onnx`, `am_michael.bin` and `em_alex.bin` but no
  CharsiuG2P model
- WHEN Ira runs `kesha say --list-voices`
- THEN stdout lists `en-am_michael` and no `es-` voice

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

### Requirement: Exit codes distinguish failure classes

`kesha say` SHALL exit 0 on success; 1 for an operational failure (an unknown
or uninstalled voice, a model or sidecar missing where the run looks, on
every engine path); 2 for invalid input (bad, valueless or conflicting flags,
empty text, malformed SSML, an unwritable or device `--out`, a
rate or bitrate out of range); 4 for a synthesis failure the caller could not
avoid (an unsupported script or SSML on this engine, an uncoded internal
failure); and 5 when the text exceeds the length limit.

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

#### Scenario: A system voice that is not downloaded

- WHEN Ira runs `kesha say --voice macos-com.apple.voice.premium.en-US.Zoe "hi"`
- THEN the run fails with `E_VOICE_UNKNOWN` and a hint naming System Settings
- AND the process exits 1

#### Scenario: The sidecar is missing

- GIVEN `say-avspeech` was removed from beside the Engine binary
- WHEN Maks runs `kesha say --voice macos-com.apple.voice.compact.ru-RU.Milena "Привет"`
- THEN the run fails with `E_SIDECAR_MISSING` naming the sibling path and the reinstall hint
- AND the process exits 1

> *Technical Note — Engine map: `rust/src/cli/say.rs::exit_code_for_tts_err`,
> keyed on the Error code (`E_MODEL_MISSING`, `E_MODEL_DOWNLOAD`, `E_CACHE_CORRUPT`,
> `E_MODEL_LOAD`, `E_SIDECAR_MISSING`, `E_VOICE_UNKNOWN` → 1; `E_INVALID_ARG`,
> `E_SSML_INVALID`, `E_TEXT_EMPTY` → 2; `E_TEXT_TOO_LONG` → 5; every other code and
> an uncoded synthesis failure → 4). Voice
> resolution failures return 1 from `rust/src/cli/say.rs::resolve_voice`, which
> is where the `ModelMissing` bails in
> `rust/src/tts/voices.rs::build_kokoro_voice` (ONNX Kokoro) and
> `rust/src/tts/voices.rs::resolve_gigaedge` surface; `--model`/`--voice-file`
> and output-format errors return 2 from `resolve_voice` and
> `rust/src/cli/say.rs::run`.
> `E_SSML_UNSUPPORTED`, `E_SCRIPT_UNSUPPORTED` and the darwin-arm64 late
> `E_MODEL_MISSING` from `models::missing_kokoro_assets` all reach the caller as
> `TtsError::Coded`, so the code alone decides the exit: 4 for the first two, 1 for
> the missing pack. CLI side: `KeshaError`
> (`src/engine/events.ts`) carries the Engine exit code exactly as the removed
> `SayError` did, and
> `src/synth.ts::say` pre-checks empty text (2) and the length limit (5).*

### Requirement: The exit code follows the Error code's class

The Exit code SHALL be derived from the Error code's class, not from how far
the run got, so `E_MODEL_MISSING` exits 1 whether GigaEdge or the darwin-arm64
FluidAudio pre-check raised it. The CLI SHALL propagate the Engine's exit code
unchanged (`KeshaError.exitCode`), and its own pre-checks SHALL use the same
map.

#### Scenario: The CLI and the Engine agree on the length limit

- WHEN Sona calls `say()` with a 6000-character string, and Ira pipes the same text to `kesha-engine say` directly
- THEN both fail with `E_TEXT_TOO_LONG` and Exit code 5

#### Scenario: An Engine refusal reaches the caller unchanged

- WHEN the Engine refuses `kesha say --voice xx-none "hi"` with `E_VOICE_UNKNOWN`
- THEN `kesha say` exits 1, the Engine's own code
- AND `say()` rejects with a `KeshaError` whose `exitCode` is 1

### Requirement: Missing AVSpeech pieces name their remedy

A missing or non-executable `say-avspeech` Sidecar SHALL be
`E_SIDECAR_MISSING` (exit 1) naming the expected path beside the Engine
binary, never a build-machine path. A `macos-*` voice the machine has not
downloaded SHALL be `E_VOICE_UNKNOWN` (exit 1) with a hint naming System
Settings and `--list-voices`.

#### Scenario: A downloaded system voice speaks

- GIVEN Maks's Mac with `say-avspeech` beside the Engine binary
- WHEN Maks runs `kesha say --voice macos-com.apple.voice.compact.ru-RU.Milena "Привет" --out p.wav`
- THEN `p.wav` contains speech and the process exits 0

#### Scenario: A sidecar that is not executable

- GIVEN `say-avspeech` beside the Engine binary lost its execute bit
- WHEN Ira runs `kesha say --voice macos-com.apple.voice.compact.en-US.Samantha "hi"`
- THEN the run fails with `E_SIDECAR_MISSING` naming the path beside the Engine binary
- AND the process exits 1

### Requirement: Russian speaks with a GigaEdge voice

The Engine SHALL offer two Russian voices, `ru-giga-m01` (male) and `ru-giga-f01` (female), on every
shipped platform, at 24 kHz. `ru-giga-m01` SHALL be as loud as the male voice of 2.10.0, `ru-vosk-m02`.

#### Scenario: Maks speaks a sentence with a link and a command

- GIVEN `kesha install --tts ru` has run
- WHEN Maks runs `kesha say --voice ru-giga-m01 "Код лежит на github.com/drakulavich/kesha-voice-kit. Запусти npm install."`
- THEN the process exits 0 with no warning, and the audio names "гитхаб точка ком" and "эн-пи-эм инстол"

#### Scenario: Maks updates from 2.10.0

- GIVEN Maks listens to Russian replies at the volume set for `ru-vosk-m02`
- WHEN the same replies are spoken by `ru-giga-m01`
- THEN their average loudness is within 1 LU of the old voice, and no sample is clipped

### Requirement: The Vosk voice names are gone

A Voice id of the Vosk release (`ru-vosk-*`, `ru-m02`, `ru-f02`, `ru-f03`) SHALL fail like any other unknown
Russian voice, with an error that lists `ru-giga-m01` and `ru-giga-f01`.

#### Scenario: Sona's script still names the old voice

- WHEN Sona runs `kesha say --voice ru-vosk-m02 "Привет"`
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

## Open Issues

- **French default voice is female** (`fr-ff_siwis`) — documented brand-rule
  exception; Kokoro v1.0 ships no male French voice. Revisit when one exists.
- **Castilian θ gap (#511)** — `--lang es-ES` synthesizes Latin-American
  phonology with a one-time stderr note; the upstream CharsiuG2P export has no
  Castilian tag.
- **Hindi/Japanese native scripts** fail fast with `E_SCRIPT_UNSUPPORTED` on
  the darwin-arm64 FluidAudio build and have no voices at all on ONNX
  platforms; ja/hi are a future ONNX-CharsiuG2P effort.
