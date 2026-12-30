# TTS Synthesis Specification

## Purpose

`kesha say` turns text into speech, entirely locally. Maks pipes Russian and
English replies into Telegram voice notes; Ira scripts batch narration in CI;
Sona calls the same path through the `say()` Core API and the MCP server. The
CLI resolves a Voice id, spawns the Engine, and streams audio bytes to stdout
(or `--out`), keeping stderr for progress and errors. Two TTS engines sit
behind one flag surface: Kokoro (Kokoro-82M, 24 kHz) and GigaEdge (Russian,
24 kHz).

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
> its Russian counterpart.
> The darwin-arm64 pre-check is `rust/src/models/staging.rs::missing_kokoro_assets`,
> called from `rust/src/tts/fluid_kokoro.rs::open_bridge` alongside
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
> rates: Kokoro and GigaEdge 24 kHz (resampled for Opus, kept as-is for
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
> clamped to 0.5–2.0 (`rust/src/tts/ssml/rate.rs`).
> The Engine's own check means a caller that bypasses the CLI never reaches a
> trap. On the darwin-arm64 FluidAudio path the text is chunked by a budget
> that scales with the rate and the chunks are rejoined at their seams, so the
> upstream acoustic-frame cap is never visible to the user.*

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

- WHEN Maks runs `kesha say --voice ru-giga-m01 "МРТ и ВОЗ"`
- THEN `МРТ` is spelled "эм-эр-тэ" and `ВОЗ` is read as a word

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

#### Scenario: A fraction sign is read as a fraction on Apple Silicon

- WHEN Ira runs `kesha say --voice en-am_michael "Add 1½ cups"` on darwin-arm64
- THEN `1½` is read as "one and a half", not "eleven two"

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
- THEN the text passes the gate as Latin and is spoken as `hello`, and
  synthesis exits 0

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

#### Scenario: Maks names an office by its abbreviation

- WHEN Maks runs `kesha say --voice ru-giga-m01 "Звонили из МФЦ"`
- THEN `МФЦ` is spelled ("эм-эф-цэ") and the process exits 0

#### Scenario: A word in capitals is read as a word

- WHEN Maks runs `kesha say --voice ru-giga-m01 "ДА ЧТО ВЫ"`
- THEN `ДА`, `ЧТО` and `ВЫ` are read as words, not spelled

#### Scenario: A phone number is read in groups

- WHEN Maks runs `kesha say --voice ru-giga-m01 "+7 999 123-45-67"`
- THEN it is read "плюс семь, девятьсот девяносто девять, сто двадцать три, сорок пять, шестьдесят семь"

#### Scenario: Sona moves the stress

- WHEN Sona runs `kesha say --voice ru-giga-m01 "Открой гитх+аб"`
- THEN the stress falls on the second syllable of `гитхаб`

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

### Requirement: A fallback to the Default voice is named on stderr

When routing falls back to the Default voice, stderr SHALL carry one line that names it, `--lang <code>`
and `--voice <id>`: after a detection that gave no voice, and, where Language detection (text) is
unsupported, when the spoken text has a letter outside ASCII. A failed detection on macOS keeps its own
warning instead.

#### Scenario: A detected language without a voice

- WHEN Maks runs `kesha say "Guten Tag, wie geht es dir?"` on his Mac
- THEN stderr says that no voice was chosen and that `en-am_michael` reads the text
- AND the text is synthesized

#### Scenario: Plain ASCII text on Linux

- WHEN Ira runs `kesha say "Build passed"` with no `--voice` or `--lang`
- THEN no line about the voice is printed

#### Scenario: Accented text on Linux

- WHEN Ira runs `kesha say "¿Qué tal?"` with no `--voice` or `--lang`
- THEN stderr says that `en-am_michael` reads the text and names `--lang <code>`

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

- WHEN Maks runs `kesha say --voice ru-giga-m01 --no-expand-abbrev "МРТ"`
- THEN `МРТ` is still spelled and the process exits 0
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
