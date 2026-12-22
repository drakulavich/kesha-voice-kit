## Data

Nothing is added and nothing is on disk. In `--json` a result loses `segments`: one object per Segment and, inside it, one per word. For the 4-second `01-check-email.ogg` that is 16 word objects beside 83 characters of text. In the describe document `transcribe.json` and two features go. The diagnostic log's `engine.exit` line loses `segmentCount`, which is 0 today unless `--timestamps` is passed, and `command.start` loses `timestamps`.

## Decisions

**D1. `--timestamps` fails as `--speakers` does.** It leaves the option table, so `src/cli/options.ts` refuses it before any file is opened: `E_INVALID_ARG`, exit 2, with the tail `(timestamps were removed in 2.13.0)`. The table of removed options holds the words for each. The check does not look at the command, so `kesha say --timestamps` says the same.
Rejected: ignoring the flag with a warning. A script that reads `segments` would then fail later, on a missing key, with exit 0 from Kesha.

**D2. `segments` is an absent key everywhere, and an MCP client that still sends `timestamps` gets the text.** The MCP tool's `outputSchema` has `text` alone. The SDK drops an argument the input schema does not name, as it does for any other, and the client reads the tool's schema again on each connection. In the Core API `timestamps` becomes a type error, and at run time it is ignored like any key it does not know.
Rejected: `"segments": []`, which reads as "no speech". Rejected: `isError` for `timestamps`, which needs the removed parameter in the code and refuses a text the agent can use.

**D3. The Engine loses `transcribe --json` whole; the protocol stays 4 and `MIN_ENGINE_VERSION` stays 1.26.0.** The CLI passes `--json` to the Engine only for `--timestamps`: plain `kesha --json` reads the Engine's text and builds the JSON itself. So nothing is left that sends the flag, and #1862's reasoning holds: `describe` tells a CLI what an Engine takes, and a new protocol number would make every mixed pair refuse each other.

| Pair | What happens |
|---|---|
| CLI 2.12, Engine 2.13 | everything works but `--json --timestamps`, `transcribe({ timestamps: true })` and the MCP tool with `timestamps`: `E_INVALID_ARG`, `kesha-engine transcribe does not accept --json`, exit 2 |
| CLI 2.13, Engine 2.12 | the CLI never sends the flag; `describe` lists two features nothing reads |

Rejected: `transcribe --json` that prints `{"text"}`. An older CLI would then fail with `E_INTERNAL`, `Invalid transcription JSON`, and nobody else reads it. Rejected: protocol 5.

**D4. Nothing takes over from Segments.** Two readers were left.
- The 10-minute limit on Language detection (audio), for an Engine without `transcribe.lang_id`: `estimateTranscriptDurationSeconds` returns null without Segments, and null means "run it". So today the limit works only with `--timestamps`, and every other run that asks (`--verbose` since #1860) already does so at any length. The guard goes; the `detect-lang` run stays, since the minimum Engine, 1.26.0, has no `transcribe.lang_id`. The detector hears 10 seconds, and the decoder stops a second after them, so the length hardly matters.
- `segmentCount` in the diagnostic log: goes.
Rejected: the length from the container's header, which would start to skip a detection that runs today.

**D5. What shares code with Segments and stays.** The Engine still cuts long audio and joins the texts of the pieces with a space; the seam trim of fixed windows works on words of text. The pieces become plain strings. `resolve_segment_duration` and `measure_duration_seconds` only served the timestamps and go; the header probe that picks VAD stays. `--itn` already read the whole transcript whenever no Segments were asked for, and now that is the only way.

`fluidaudio-rs`: `transcribe_file` and `transcribe_samples` make the same decode as the `_with_words` calls they replace and return the same `result.text` (`swift/FluidAudioBridge.swift` at the pinned revision).

## The text before and after

On Engine 2.12.0 (CoreML, Parakeet) the path with Segments and the path without gave the same text for 24 files with and without `--itn`, 48 of 48: the 20 benchmark fixtures, the Japanese one, a spoken-numbers clip, a 3-minute file and a 27-minute one that goes in fixed windows. They can differ in one case: `--itn --timestamps` rewrote each Segment on its own, so a number split between two windows stayed in words. That run is an error now.

## Examples

| Input | Expected |
|---|---|
| `kesha --json --timestamps x.wav` | stderr is `error [E_INVALID_ARG]: unknown option --timestamps (timestamps were removed in 2.13.0)`; stdout empty; exit 2; no Engine |
| `kesha --timestamps`, no file; `kesha say --timestamps hi` | the same |
| `kesha --timestamp x.wav` | `unknown option --timestamp`, no word about the removal: only the exact name is a removed option |
| `kesha --speakers x.wav` | as today: `(speaker labels were removed in 2.13.0)` |
| `kesha --json x.wav`, `kesha --toon x.wav` | as today: no `segments` key |
| `kesha --format transcript x.wav` | as today: the text and the `[lang: …]` line |
| `kesha --json --verbose x.wav`, an Engine without `transcribe.lang_id` | one `detect-lang` run, whatever the length; `audioLanguage` in the result |
| `transcribe("x.wav", { timestamps: true })` from JavaScript | resolves; no `segments` |
| MCP `transcribe_audio` with `{ path }` or `{ path, timestamps: true }` | `structuredContent` is `{ text }` |
| `kesha-engine transcribe --json x.wav` | `E_INVALID_ARG` from clap, exit 2 |
| `kesha-engine describe` | no `json` under `transcribe`, no `transcribe.segments`, no `transcribe.words`; `protocolVersion` 4 |
| audio cut by VAD, "two hundred" in one window and "thirty two" in the next, `--itn` | `232` |
| audio over 24 minutes without VAD (5 on ONNX) | fixed windows; a phrase heard on both sides of a seam once |
| audio whose container declares no length | the text; nothing decodes it to measure it |
