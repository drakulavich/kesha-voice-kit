# Programmatic API

Kesha exports a small TypeScript API from `@drakulavich/kesha-voice-kit/core` for
use inside a Bun program (the engine still runs as a local subprocess).

```typescript
import { install, transcribe, say, capabilities, KeshaError } from "@drakulavich/kesha-voice-kit/core";

await install({ tts: ["en"] });                         // engine + ASR models + English TTS
const { text, lang } = await transcribe("audio.ogg");   // a TranscribeResult
const wav = await say({ text: "Hello" });               // audio bytes
const { features } = await capabilities();              // the engine's describe document
```

| Export | What it does |
|--------|--------------|
| `transcribe(path, opts?)` | Resolves to a `TranscribeResult`: `file`, `text`, `lang`, `sttTimeMs`, `asr` (the speech model that ran and [why](stt.md#the-speech-model-in-json-and-toon)), and `textLanguage` when detected. |
| `say(opts)` | Resolves to the audio bytes, or to an empty array when `opts.out` names a file. Without `voice` it picks the voice as `kesha say` does: by `lang`, else by the text; a `lang` no voice speaks rejects with `E_VOICE_UNKNOWN`. |
| `install(opts?)` | The one call that downloads. With no options it does what `kesha install` does; each option is one of its flags (below). |
| `capabilities()` | Resolves to a copy of the installed engine's describe document (`EngineDescription`): `backend`, `profile`, `features`, per-command flags, TTS languages. |
| `toToon(results, errors?)` | Encodes a `TranscribeResult[]` exactly as `kesha --toon` prints it. |
| `hasErrorRecords(output)` | Type guard for the `{ results, errors }` form of `TranscribeJsonOutput`. |
| `KeshaError` | The only rejection type (below). |

The exported types are `TranscribeResult`, `TranscribeOptions`, `TranscribeErrorRecord`,
`TranscribeJsonOutput`, `SayOptions`, `InstallOptions`, `EngineDescription` and
`VadMode`; all of them are typed in
[`src/lib.ts`](../src/lib.ts).

`transcribe`'s `lang` and `textLanguage` come from the same text detector as
`kesha --json`: the engine's on macOS (`textLanguage.source` is `"engine"`), else
the CLI-side `tinyld` (`"tinyld"`). The result has no `audioLanguage`, and `lang`
can differ from what `kesha --json` reports when the CLI falls back to the audio language.
With Cohere installed (`cohere: true`, darwin-arm64), the engine picks the speech model:
without `expectedLang` it detects the audio language itself and sends Arabic, Chinese,
Japanese, Korean and Vietnamese to Cohere; `expectedLang` names the language instead, and `transcribe`
rejects with `E_MODEL_MISSING`, `E_UNSUPPORTED_PLATFORM` or `E_INVALID_ARG` when no installed model transcribes it. With GigaAM
installed (`gigaam: true`) it sends [GigaAM's twelve
languages](languages.md#russian-and-eleven-more-languages) there, by detection or, when detection is
unsure, by Russian letters in a short Parakeet transcript. Without either,
speech in a language outside the [speech-to-text set](languages.md) gives unreliable
`lang` and `text` with no signal from the API; `kesha --json --verbose` warns and reports the audio language.

A WAV whose header declares more audio than the file holds is transcribed as far as
the data goes, and `transcribe` writes the same warning the CLI prints to stderr:
`warning: <file> is truncated: its header declares 10.0 s of audio but the file holds 5.0 s; transcribing the part present`.
The result carries no field for it.

## `install(opts)`

| Option | `kesha install` flag |
|--------|----------------------|
| `tts: ["en", "ru"]` | `--tts en ru` (empty or absent: no TTS) |
| `vad: true` | `--vad` |
| `cohere: true` | `--cohere` (darwin-arm64 only) |
| `gigaam: true` | `--gigaam` (not on an Intel Mac; installs VAD too) |
| `noCache: true` | `--no-cache` |
| `backend: "coreml" \| "onnx"` | `--coreml` / `--onnx` |
| `engineVersion: "2.16.0"` | `--engine-version 2.16.0` |

`install()` makes the refusals `kesha install` makes before anything downloads, with
the same codes: a malformed `engineVersion` or one older than 2.15.0, a TTS language the platform cannot serve
or a backend it does not ship is `E_INVALID_ARG`; `cohere` off
darwin-arm64, `gigaam` on an Intel Mac, or any install on macOS older than 15, is `E_UNSUPPORTED_PLATFORM`. Same no-auto-download contract as the CLI: `transcribe`,
`say` and `capabilities` never install anything, and reject with `E_ENGINE_SPAWN` when
the engine is missing.

## Errors

Every promise from `./core` rejects with a `KeshaError`:

- `code` — a stable [error code](errors.md); match on it, not on the message.
- `hint` — the remedy the CLI would print, when one is known.
- `exitCode` and `stderr` — set whenever an engine subprocess ran or a pre-flight
  assigned an exit code (`say` with empty text: `E_TEXT_EMPTY`, exit code 2).

A failure nothing coded (a network error inside `install()`, for instance) rejects as
`E_INTERNAL` carrying the original message.

```typescript
try {
  await transcribe("note.ogg");
} catch (err) {
  if (err instanceof KeshaError && err.code === "E_ENGINE_SPAWN") console.error(err.hint);
  else throw err;
}
```

## Migrating to 2.0.0

2.0.0 removes every name below. Each has one replacement, but the timed Segments two of them returned are gone since 2.13.0:

| Removed (1.x) | Use instead (2.0.0) |
|---------------|---------------------|
| `const text = await transcribe(p, o)` | `const { text } = await transcribe(p, o)` |
| `transcribeWithTimestamps(p, o)`, `transcribeWithSegments(p, o)` | `transcribe(p, o)`, the text alone |
| `downloadModel()` | `install()` |
| `downloadModel(noCache, backend)` | `install({ noCache, backend })` |
| `downloadModel(noCache, backend, { ttsLangs, vad })` | `install({ noCache, backend, tts: ttsLangs, vad })` |
| `downloadEngine(...)` | `install(...)`, as for `downloadModel` |
| `downloadCoreML(...)` | `install(...)`, as for `downloadModel` |
| `downloadTts()` | `install({ tts: ["en"] })` |
| `downloadTts(noCache, langs)` | `install({ noCache, tts: langs })` |
| `SayError` | `KeshaError`: `code`, `exitCode` and `stderr` are unchanged, so `err instanceof SayError` becomes `err instanceof KeshaError` |
| type `TranscriptionOutput` | type `TranscribeResult` (its `text`) |

The 1.x `transcribe` returned the text of the plain transcription path; 2.0.0 returns
the same text in `.text`.
