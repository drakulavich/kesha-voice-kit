# Text-to-Speech

Kesha speaks back via Kokoro-82M (English, Spanish, French, Italian and Portuguese on every build; Hindi, Japanese and Chinese on Apple Silicon) and GigaEdge (Russian). Mostly Cyrillic text gets the Russian voice on every platform; on macOS other text gets a voice from its own language, and on Linux and Windows other languages need `--lang` or `--voice` (precedence below). On darwin-arm64 release builds, Kokoro runs through FluidAudio CoreML instead of the ONNX Kokoro model; Linux/Windows keep the ONNX path. See [where the files live](#where-the-files-live).

```bash
kesha say "Hello, world" > hello.wav
kesha say "Привет, мир" > privet.wav    # auto-routes to ru-giga-m01
echo "long text" | kesha say > reply.wav
kesha say --out reply.wav "text"
kesha say --out - "text" > reply.wav   # - means stdout; a file named - is ./-
kesha say --voice en-am_michael "text"    # explicit voice overrides auto-routing
kesha say --lang es "Hola, mundo" > hola.wav   # route by stated language, skip detection
kesha say --list-voices
```

Voice selection precedence: `--voice <id>` (explicit) → `--lang <code>` (route to that language's default voice, skipping detection — also the way to route on Linux/Windows, where text-language detection is macOS-only) → Russian when most words are Cyrillic, without detection, so Ukrainian or Bulgarian text is read by the Russian voice too ([#1387](https://github.com/drakulavich/kesha-voice-kit/issues/1387)) → macOS text-language auto-detection → engine default (`en-am_michael`, stderr then says so, on Linux and Windows only for text with letters outside ASCII). The Engine does this routing itself: with no `--voice` the CLI passes `--voice auto` and reads back the voice that spoke. Text that is mostly Devanagari, and Japanese in kana or kanji, is refused with `E_SCRIPT_UNSUPPORTED` ([languages.md](languages.md#text-to-speech)). A `--lang` whose language has no voice on the current platform (`de` anywhere, `hi` on Linux) fails with `E_VOICE_UNKNOWN`; to read the text with another language's voice, name it with `--voice`.

Output format: WAV (default, mono float32 — 24 kHz for Kokoro and GigaEdge), OGG/Opus (`--format ogg-opus`), and FLAC (`--format flac`) are all supported. An `--out` extension other than `.wav`, `.ogg`, `.opus`, `.oga` or `.flac` (such as `.mp3`) is refused with `E_INVALID_ARG`; a name with no extension gets WAV. MP3/AAC output were evaluated and rejected on licensing/patent grounds — see [docs/decision-log.md](decision-log.md).

## Installing TTS languages

`kesha install --tts [<lang>...]` installs TTS model packs for the requested languages. Bare `--tts` defaults to English only. Re-running adds to what is installed: already-cached packs are skipped. Only `--tts ru` removes something, the files of the old Vosk voice (`models/vosk-ru`, 937 MB), before it downloads the new one.

```bash
kesha install --tts              # English only (~326 MB on Linux/Windows, ~105 MB on Apple Silicon)
kesha install --tts en ru        # English + Russian (~326 MB + ~280 MB)
kesha install --tts es fr it pt  # Romance languages (shared ~100 MB CharsiuG2P ONNX pack + voice files)
```

**Platform availability:**

| Language | Code | All builds | darwin-arm64 only |
|----------|------|:----------:|:-----------------:|
| English | `en` | ✅ | |
| Spanish | `es` | ✅ | |
| French | `fr` | ✅ | |
| Italian | `it` | ✅ | |
| Portuguese | `pt` | ✅ | |
| Russian | `ru` | ✅ | |
| Hindi | `hi` | | ✅ |
| Japanese | `ja` | | ✅ |
| Chinese | `zh` | | ✅ |

Requesting a language unavailable on the current platform (e.g. `hi` on Linux) is a hard error — nothing is downloaded.

`kesha init` presents a multi-select checkbox of the languages available on your platform, with English pre-checked. Selecting none skips TTS entirely; Ctrl-C aborts init.

Grapheme-to-phoneme:
- **Kokoro on darwin-arm64** uses FluidAudio CoreML/ANE for English, Spanish, Hindi, Italian, Japanese, Mandarin Chinese, Brazilian Portuguese, and the single native French Kokoro voice.
- **English on other platforms** uses [misaki-rs](https://github.com/MicheleYin/misaki-rs) plus the ONNX Kokoro model.
- **Spanish, French, Italian and Portuguese on other platforms** use [CharsiuG2P](https://huggingface.co/klebster/g2p_multilingual_byT5_tiny_onnx) (the shared ~100 MB ONNX pack) plus the ONNX Kokoro model.
- **Russian** text is prepared by the voice's own code from the [GigaEdge SDK](https://github.com/salute-developers/giga-edge-sdk), compiled into the engine: numbers, Latin words, stress and homographs, with dictionaries and small ONNX models that come with the voice.
- **Other languages**: not supported by the on-disk engines we ship today — tracked per-language in [#212](https://github.com/drakulavich/kesha-voice-kit/issues/212).

Default voices are **male**, because Kesha is a male name: `en-am_michael` for English Kokoro, `ru-giga-m01` for Russian. Until `kesha install --tts ru` has run, Russian fails with `E_MODEL_MISSING`.

**Supported voices:**
- English: `en-am_michael` (default). Darwin FluidAudio builds expose the supported FluidAudio Kokoro English voices via `kesha say --list-voices`; ONNX builds also see any `.bin` voice you add under `~/.cache/kesha/models/kokoro-82m/voices/`.
- Apple Silicon Kokoro multilingual voices: `es-em_alex`, `hi-hm_omega`, `it-im_nicola`, `ja-jm_kumo`, `pt-pm_alex`, `zh-zm_050`, and `fr-ff_siwis`. The Spanish, Hindi, Italian, Japanese, Portuguese, and Chinese defaults are male; French auto-routes to `fr-ff_siwis` (female) because upstream Kokoro ships no native male French voice.
- Russian: `ru-giga-m01` (default, male) and `ru-giga-f01` (female), from Sber's [GigaEdge](https://huggingface.co/ai-sage/GigaEdge-Models). 7–10 s of speech takes 1.2–1.7 s on an M2 Mac, model load included. The `ru-vosk-*` names of earlier releases fail with `E_VOICE_UNKNOWN`, which lists the new ones.

### Where the files live

On Linux and Windows the TTS models land in Kesha's model cache. On darwin-arm64, `kesha install --tts` downloads the FluidAudio Kokoro files, checks each against its pinned SHA-256, and stages them where FluidAudio reads them, outside Kesha's model cache because FluidAudio resolves no other path. The first synthesis compiles them and downloads nothing ([#823](https://github.com/drakulavich/kesha-voice-kit/issues/823), [#856](https://github.com/drakulavich/kesha-voice-kit/issues/856)). The CoreML Kokoro bundles live under `<cache>/fluidaudio/kokoro-82m-coreml/`, or stay in FluidAudio's own `~/.cache/fluidaudio/Models/kokoro-82m-coreml/` on an install that already had them ([#688](https://github.com/drakulavich/kesha-voice-kit/issues/688)); the G2P assets beside them at `~/.cache/fluidaudio/Models/kokoro` never move, because upstream pins that path. `kesha install --plan --tts` prints the paths and sizes for your machine.

## English acronym auto-expansion

For `en-*` (Kokoro) voices, `kesha say` auto-expands all-uppercase Latin acronyms into a pronunciation Kokoro can render. Three cooperating tables pick the right path per token:

```bash
kesha say --voice en-am_michael 'The FBI is investigating.'
# audible: "The ef-bee-eye is investigating."

kesha say --voice en-am_michael 'EPAM partners with Anthropic.'
# audible: "EE-pam partners with an-THROP-ik."  (IPA injection bypasses G2P)

kesha say --voice en-am_michael 'Send JSON over HTTP.'
# audible: "Send JAY-son over aitch-tee-tee-pee."  (mixed: IPA + letter-spell)

kesha say --voice en-am_michael --no-expand-abbrev 'EPAM ...'
# IPA hits still fire (intent-explicit, parallel to <say-as>); letter-spell rule disabled.
```

- **Letter-spell rule** — uppercase Latin tokens 2–5 chars not on the stop-list and not in the lexicon get expanded letter-by-letter via the embedded letter-name table. Disable per call with `--no-expand-abbrev`.
- **`STOP_LIST`** (30 entries) — natural-English caps words pass through verbatim: `NASA`, `NATO`, `AIDS`, `OPEC`, `IKEA`, `ASCII`, `NAFTA`, `LASER`, `RADAR`, `SCUBA`, plus 20 emphatic length-2 caps (`OK`, `IT`, `IS`, …).
- **`IPA_LEXICON`** (19 entries) — case-sensitive token → IPA-phoneme map; hits emit a `Segment::Ipa` and bypass G2P entirely. Covers industry-pronunciation acronyms (`EPAM` /ˈiːpæm/, `JSON` /ˈdʒeɪsən/, `JPEG`, `GIF`, `SQL`, `ASAP`, `CRUD`, `JWT`, `OAuth`) AND mixed-case proper nouns (`Anthropic` /ænθɹˈɑpɪk/, `Microsoft`, `Claude`, `Kubernetes`, `PostgreSQL`, `GraphQL`, `Linux`, `Tokio`, `macOS`, `Granola`). IPA hits fire even with `--no-expand-abbrev`. Darwin FluidAudio builds phonemize text themselves, so the whole table is installed into their lexicon instead ([#818](https://github.com/drakulavich/kesha-voice-kit/issues/818)). `Kubernetes`, `Tokio`, `macOS` and `Anthropic` carry FluidAudio's own G2P output verbatim, so both engines say them the same way ([#846](https://github.com/drakulavich/kesha-voice-kit/issues/846)).

`<say-as interpret-as="characters">…</say-as>` always wins — letter-spells via the embedded table regardless of `--no-expand-abbrev`. Engine lists `tts.en_acronym_expansion` in `describe` ([#244](https://github.com/drakulavich/kesha-voice-kit/issues/244)).

### Where `--no-expand-abbrev` actually applies

The flag is accepted on every voice, but only one path can act on it — the rest spell initialisms inside an engine-owned G2P with no opt-out, and warn on stderr instead of ignoring the request in silence ([#842](https://github.com/drakulavich/kesha-voice-kit/issues/842)).

| Voice | Engine | `--no-expand-abbrev` |
| --- | --- | --- |
| `en-*` on ONNX builds (Linux, Windows, macOS without `system_kokoro`) | ONNX Kokoro | **honored** — suppresses the letter-spell rule; `IPA_LEXICON` hits still fire |
| `en-*` on the released darwin-arm64 build | FluidAudio Kokoro (ANE) | no-op — upstream `EnglishInitialisms` spells `FBI`/`IBM` in its own G2P and exposes no suppression knob. Per-word overrides go through the lexicon binding ([#818](https://github.com/drakulavich/kesha-voice-kit/issues/818)), which wins ahead of the initialism rule |
| `es`/`fr`/`it`/`pt` on ONNX builds | ONNX Kokoro + CharsiuG2P | no-op — the Romance normalizer runs unconditionally inside G2P, before the segment pipeline that reads the flag |
| `es`/`fr`/`it`/`pt`/`hi`/`ja`/`zh` on darwin-arm64 | FluidAudio Kokoro | no-op |
| `ru-giga-*` (every build) | GigaEdge | no-op — the voice's own text preparation decides what to spell |

Because the released macOS binary compiles `system_kokoro`, the same `kesha say --voice en-am_michael --no-expand-abbrev` suppresses spelling on Linux and does not on an Apple Silicon Mac. The engine says so on stderr; audio is byte-identical either way there.

## Russian text

Give a `ru-giga-*` voice the text as it is written. The model's own text preparation reads numbers, dates, units, money, abbreviations, Latin words and links, and chooses the case of a number from its sentence. Kesha adds no rules of its own:

```bash
kesha say --voice ru-giga-m01 'Звонили из ФСБ и ВОЗ, кабинет 405.'
# audible: "…из эф-эс-бэ и воз, кабинет четыреста пять"
kesha say --voice ru-giga-m01 'Код лежит на github.com, запусти npm install.'
# audible: "…гитхаб точка ком, запусти эн-пи-эм инстол"
kesha say --voice ru-giga-m01 '+7 999 123-45-67'
# audible: "плюс семь, девятьсот девяносто девять, сто двадцать три, сорок пять, шестьдесят семь"
```

- A phone number is read in groups. For digit by digit, use `--ssml` with `<say-as interpret-as="characters">79991234567</say-as>`.
- A `+` before a vowel sets the stress of that word, in plain text too: `гитх+аб`.
- `--no-expand-abbrev` has no effect here and warns.
- Of a link only the host is read: `github.com/drakulavich/kesha-voice-kit` sounds as "гитхаб точка ком". What follows `/`, `:`, `?` or `#` right after a name with a dot is dropped, so `say.ts:42` loses the line number. To have a path read, write it in words: `github.com слэш drakulavich` ([#1787](https://github.com/drakulavich/kesha-voice-kit/issues/1787)).
- Letters that Russian does not have, such as Ukrainian «і» and «ї», are dropped.

## SSML

`kesha say --ssml` accepts a subset of [SSML](https://www.w3.org/TR/speech-synthesis11/):

```bash
kesha say --ssml '<speak>Hello <break time="500ms"/> world.</speak>'
kesha say --ssml --voice ru-giga-m01 '<speak>Привет <break time="1s"/> мир.</speak>'
```

| Tag | Status |
|---|---|
| `<speak>` | ✅ required root: exactly one, closed, with every tag inside it closed and nothing but whitespace, comments, or processing instructions after `</speak>` (else `E_SSML_INVALID`) |
| `<break time="Nms"\|"Ns"\|default>` | ✅ inserts silence of the given duration, at most 30 s per break (a longer one is capped with a warning) |
| plain text inside `<speak>` | ✅ synthesized via the selected engine |
| `<say-as interpret-as="characters">…</say-as>` | ✅ honored on `ru-giga-*` (#232) and ONNX `en-*` (#244) — letter-spells via the embedded table; read as plain text with a stderr warning on Darwin FluidAudio Kokoro |
| `<say-as interpret-as="cardinal\|ordinal\|date\|telephone\|...">` | ⚠️ stripped with stderr warning (contained text still synthesized); separate concern |
| `<emphasis>` | ✅ honored on `ru-giga-*` (#233) — `+vowel` markers shift stress; `level="none"` suppresses. Stripped + warned on Kokoro (no `+`-marker analog) |
| `<phoneme alphabet="ipa" ph="…">` | ✅ honored on ONNX Kokoro — bypasses G2P, feeds IPA directly to inference (#193). Darwin FluidAudio Kokoro and `ru-giga-*` have no IPA input: the tag is stripped with one warning and the wrapped text is spoken. |
| `<prosody rate>` | ✅ honored on `ru-giga-*`, ONNX Kokoro and Darwin FluidAudio Kokoro voices when wrapping the whole utterance — see [Speech rate](#speech-rate-prosody-rate) (#236). Mid-utterance / sibling-flanked: warned + stripped. |
| `<prosody pitch/volume>` | ⚠️ stripped with stderr warning; tracked in [#236](https://github.com/drakulavich/kesha-voice-kit/issues/236) |
| `<!DOCTYPE>` | ❌ rejected (hardening against XXE) |

SSML is opt-in via the explicit `--ssml` flag — inputs that happen to contain `<angle brackets>` aren't misinterpreted as SSML.

## Russian word stress (`<emphasis>`)

For `ru-giga-*` voices, `<emphasis>` places the stress on the vowel after a `+`. The voice stresses words itself, so this is for correcting one:

```bash
kesha say --voice ru-giga-m01 --ssml \
  '<speak><emphasis>дом+а</emphasis></speak>'  # genitive до-МА́
kesha say --voice ru-giga-m01 --ssml \
  '<speak><emphasis level="none">дом+а</emphasis></speak>'  # the + is removed, the voice decides
```

Once-per-process stderr warning fires when `<emphasis>` content lacks any `+` marker. `<emphasis>` on Kokoro voices strips `+` and warns once (Kokoro has no `+`-marker analog). Engine lists `tts.ru_emphasis_marker` in its `describe` features ([#233](https://github.com/drakulavich/kesha-voice-kit/issues/233)).

## Speech rate (`<prosody rate>`)

Honored on `ru-giga-*` (GigaEdge) and every Kokoro voice (ONNX and darwin FluidAudio) when the `<prosody>` element wraps the WHOLE utterance:

```bash
kesha say --voice ru-giga-m01 --ssml \
  '<speak><prosody rate="slow">Привет, как дела.</prosody></speak>' --out slow.wav

kesha say --voice en-am_michael --ssml \
  '<speak><prosody rate="120%">Read this slightly fast.</prosody></speak>' --out fast.wav
```

**Supported values** (W3C SSML 1.1 rate attribute):

| Form | Examples | Effective multiplier |
|---|---|---|
| Named | `x-slow` `slow` `medium` `fast` `x-fast` `default` | 0.5 / 0.75 / 1.0 / 1.25 / 1.5 / 1.0 |
| Absolute percent | `100%` `150%` `200%` | `N / 100` |

Range clamped to 0.5×–2.0×; a value outside the range is clamped with a one-time `compose-rate-clamped` warning on stderr. `--rate <float>` (CLI flag) and `<prosody rate>` (SSML) compose multiplicatively — final speed = `cli_rate × ssml_rate`, then clamped.

**Not supported yet:**
- Relative percent (`+25%` / `-25%`) is NOT supported. The upstream `ssml-parser` strips the sign on parse, so `+N%` would silently produce the absolute `N%` rate. `kesha say --ssml` rejects relative-percent input with a clear error pointing users at absolute percent or named values. Tracked in [#236](https://github.com/drakulavich/kesha-voice-kit/issues/236).
- Mid-utterance prosody (`<speak>Hi <prosody rate="fast">there</prosody> bye</speak>`) emits a `prosody-mid-utterance` stderr warning and synthesizes the full text at default rate. A leading or trailing structural sibling (`<break/>`, `<say-as>`, `<phoneme>`) outside the `<prosody>` also triggers the mid-utterance path. Per-segment splitting first needs a check that boundary cuts don't click or pop ([#236](https://github.com/drakulavich/kesha-voice-kit/issues/236)).
- Nested `<prosody>` warns once (`prosody-nested`) and drops the inner attributes; inner content flows at the outer rate.
- Darwin FluidAudio Kokoro (`en-*` and the other Kokoro languages on darwin-arm64) honours `<break>` and whole-utterance `<prosody rate>`; `<say-as characters>` and `<phoneme>` are read as their plain text there, with one warning each.
- `<prosody pitch>` and `<prosody volume>` warn once and are stripped ([#236](https://github.com/drakulavich/kesha-voice-kit/issues/236)).

Engine lists `tts.prosody_rate` in `describe` ([#236](https://github.com/drakulavich/kesha-voice-kit/issues/236)).

## G2P backend (TTS)

| | espeak-ng (≤ v1.3.0) | CharsiuG2P ByT5-tiny (v1.4.0–v1.4.x) | v1.5.0 |
|---|---|---|---|
| English G2P | espeak subprocess | misaki-rs (embedded, post-#207) | misaki-rs (embedded) |
| Russian G2P | espeak subprocess | espeak subprocess (post-#210) | the voice model's own (vendored C++, ONNX stress models) |
| Linux runtime dep | `libespeak-ng1` (apt) | `libespeak-ng1` (apt, ru only) | none |
| macOS runtime dep | `espeak-ng` (brew) | `espeak-ng` (brew, ru only) | none |
| TTS install size | ~150 MB | ~490 MB | ~990 MB |

The "no system deps" brand promise is restored as of v1.5.0 — `kesha install --tts` is the only step. The espeak-ng subprocess fallback was retired in [#214](https://github.com/drakulavich/kesha-voice-kit/pull/214), which also dropped CharsiuG2P (ByT5-tiny ONNX) as it had no callers left. The English + Russian pipeline (misaki-rs + the Russian voice's own text code) is in-process; no subprocesses, no separate G2P install, no per-call session-load overhead. CharsiuG2P returned in [#509](https://github.com/drakulavich/kesha-voice-kit/pull/509) for `es`/`fr`/`it`/`pt` on ONNX builds — a downloaded ~100 MB model pack pulled in by `kesha install --tts <langs>`, not a system dependency, and English/Russian never touch it.

Out-of-vocabulary English words letter-spell via misaki's grapheme-rule fallback, which is good enough for ASR transcripts but occasionally awkward for proper nouns. Two ergonomic overrides:
- `<phoneme alphabet="ipa" ph="...">` (v1.4.1+, [#193](https://github.com/drakulavich/kesha-voice-kit/issues/193)) — bypass G2P, feed IPA directly to Kokoro.
- `IPA_LEXICON` (v1.10.0+, [#244](https://github.com/drakulavich/kesha-voice-kit/issues/244)) — case-sensitive token → IPA map for industry-pronunciation acronyms and mixed-case proper nouns. See [English acronym auto-expansion](#english-acronym-auto-expansion).
