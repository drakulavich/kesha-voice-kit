# Speech-to-Text

The details behind the transcription bullets in the [README](../README.md#speech-to-text).

## Recording from the microphone (macOS)

`kesha record --out hello.wav` writes microphone audio to a WAV file (`kesha hello.wav` transcribes it). macOS prompts for microphone access on first use — grant it under System Settings → Privacy & Security → Microphone if it was denied. Linux, Windows and headless boxes do not capture the microphone; pass any existing audio file straight to `kesha` instead.

## Live dictation (darwin-arm64)

`kesha record --live` transcribes the mic as it captures and prints the transcript to stdout — no WAV in between, so it pipes (`kesha record --live | pbcopy`). To end after trailing silence, explicitly install VAD then opt in: `kesha install --vad && kesha record --live --auto-stop`. The defaults are 1,000 ms of silence after 250 ms of speech; tune them with `--auto-stop-silence-ms`, `--auto-stop-min-speech-ms`, and `--auto-stop-threshold`. Progress goes to stderr.

An interruption is recoverable: Ctrl-C (or SIGTERM) stops the session, still prints what you dictated, and exits 130/143, and the audio is spilled to a recovery WAV under `~/.cache/kesha/recordings/` — named on stderr when the session starts, deleted once the transcript has actually been delivered, kept if anything — a signal, a crash, a closed terminal, a dead pipe — got in the way first ([#962](https://github.com/drakulavich/kesha-voice-kit/issues/962)).

## Long and silence-heavy audio

Install VAD (`kesha install --vad`); Kesha auto-uses it past 120 s. Without VAD, long audio falls back to fixed ASR chunks. See [vad.md](vad.md).

On [GigaAM](languages.md#russian-and-eleven-more-languages) every file goes through VAD, which `kesha install --gigaam` brings along, and speech is cut at every pause longer than 1 s. A file of up to 30 s with no such pause, or where VAD hears no speech, is transcribed in a single pass, and `--no-vad` always does that. Over 30 s, speech that goes on for more than 30 s without a pause is cut into equal parts of at most 30 s, and if VAD hears no speech, the transcript is empty and stderr says so. `--no-vad` is refused there; add `--asr parakeet` for a single pass.

## Text-language detection

JSON and TOON results include `textLanguage` with a language code, confidence, and its `source`. On macOS Kesha uses Apple `NLLanguageRecognizer`; elsewhere it uses the bundled `tinyld` fallback, whose confidence scale is different. This is separate from `audioLanguage`, the language heard in the audio: it is there when Kesha detected it to pick the model, or when `--verbose` asked, and never with `--lang`.

## The speech model in JSON and TOON

In `--json` and `--toon` output, a file's entry carries `asr`: the `model` that ran (`parakeet`, `gigaam` or `cohere`) and the `reason`, such as `"asr": {"model": "gigaam", "reason": "audio"}`. `--verbose` prints the same pair.

| `reason` | What picked the model |
|---|---|
| `asked` | `--asr` or `KESHA_ASR` |
| `lang` | `--lang` |
| `audio` | audio language detection |
| `text` | Russian letters in the 10 s Parakeet read: the first ones, or from the first speech when it comes 5 to 60 s in |
| `default` | nothing did, so Parakeet ran |

## Warnings in JSON and TOON

In `--json` and `--toon` output, a file's entry carries `warnings`: the warnings Kesha printed to stderr for that file, verbatim, such as a truncated WAV or a failed audio language detection. The field is absent when there were none ([#1581](https://github.com/drakulavich/kesha-voice-kit/issues/1581)).

## Written-form numbers (`--itn`)

`--itn` rewrites what the model spells out — `"two hundred thirty two"` → `"232"`, `"five dollars and fifty cents"` → `"$5.50"`. Opt-in, every platform. English-only in practice; Russian and the rest pass through unchanged.

- Spoken punctuation names stay words (`"dot"`, `"comma"`, `"the period of growth"`) because Kesha transcribes speech rather than dictation — so `"example dot com"` keeps its words too ([#822](https://github.com/drakulavich/kesha-voice-kit/issues/822)).
- A sentence `"and"` survives the number that follows it (`"cats and three dogs"` → `"cats and 3 dogs"`), while an `"and"` the number owns still joins it (`"three hundred and five"` → `"305"`) ([#1000](https://github.com/drakulavich/kesha-voice-kit/issues/1000)) — and no longer splits the number around it (`"two hundred and thirty two"` → `"232"`, not `"230 2"`) ([#1006](https://github.com/drakulavich/kesha-voice-kit/issues/1006)).
- A hyphenated number reads the same as the spaced form (`"twenty-five apples"` → `"25 apples"`), while a hyphen between ordinary words is left alone (`"well-known"`, `"state-of-the-art"`, `"twenty-something"`) ([#1004](https://github.com/drakulavich/kesha-voice-kit/issues/1004)).

## A file name starting with `-`

Write it as `./-file.wav`, or put an option before `--` (`kesha --json -- -file.wav`). A bare `kesha -- -file.wav` fails with `unknown option`, because Bun drops a `--` that comes right after the command name ([#1464](https://github.com/drakulavich/kesha-voice-kit/issues/1464)).

## Output size: `--json` vs `--toon`

TOON is a compact, LLM-token-efficient encoding of the same data as `--json`. Size savings depend on how uniform the output array is.

| Output shape | Mode | Bytes | vs JSON |
|---|---|---|---|
| Plain 3-file batch (flat: `{file, text, lang}`) | `--json` | 252 | baseline |
| Plain 3-file batch | `--toon` (tabular form) | **117** | **−54%** |
| Full 3-file batch with nested `audioLanguage` + `textLanguage` | `--json` | 1261 | baseline |
| Full 3-file batch | `--toon` (block form) | **1077** | **−15%** |

Observations:

- **Flat uniform arrays compact the most** — TOON emits the field list exactly once as a schema header, then one row per object. Byte ratio ≈ token ratio for common LLM tokenizers.
- **Nested objects fall back to block form** — still smaller than JSON (no braces, no repeated key quotation), but the tabular multiplier doesn't apply.
- The savings are additive for longer batches because the schema header cost is amortized.
- Lossless: `JSON.parse(formatJsonOutput(x))` and `decode(formatToonOutput(x))` both return the same `TranscribeResult[]`.

When to use which:
- `--json` — anything that consumes JSON downstream (scripts, jq pipelines, webhooks).
- `--toon` — feeding multi-file results directly into an LLM (OpenClaw agents, custom pipelines, voice-message handlers) where token cost matters.
