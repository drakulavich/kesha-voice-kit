# TTS audio samples

Samples for the "Hear it" section. Output format is **FLAC** (lossless,
patent-free, plays natively in Safari/iOS and every modern browser — this is
why kesha shipped `--format flac` in v1.20.0; OGG/Opus does not play in Safari
and MP3 was dropped over LGPL encoder licensing).

| Filename | Voice | Settings | Source text | Status |
|---|---|---|---|---|
| `en-kokoro-medium.flac` | `en-am_michael` (Kokoro-82M) | default rate | "Kesha turns voice into text in a single command — no Python, no ffmpeg." | ✅ committed |
| `en-kokoro-xfast.flac` | `en-am_michael` (Kokoro-82M) | x-fast (1.5×) | same text | ⛔ not committed — see note |
| `ru-giga-medium.flac` | `ru-giga-m01` (GigaEdge) | default rate | «Кеша превращает голос в текст одной командой — без зависимостей.» | ✅ committed |
| `ru-giga-slow.flac` | `ru-giga-m01` (GigaEdge) | `<prosody rate="slow">` (0.75×) | same text | ✅ committed |

## Generation commands (actual)

The English sample was generated with the v1.20.0 engine and `--rate`. The Russian
samples were generated with v2.12.0 on Apple Silicon, the slow one through SSML
`<prosody rate="slow">` as the site's card shows.

```bash
# 1. English, normal speed
kesha say --voice en-am_michael \
  "Kesha turns voice into text in a single command — no Python, no ffmpeg." \
  --out en-kokoro-medium.flac

# 2. Russian, normal speed
kesha say --voice ru-giga-m01 \
  "Кеша превращает голос в текст одной командой — без зависимостей." \
  --out ru-giga-medium.flac

# 3. Russian, slow
kesha say --voice ru-giga-m01 --ssml \
  '<speak><prosody rate="slow">Кеша превращает голос в текст одной командой — без зависимостей.</prosody></speak>' \
  --out ru-giga-slow.flac
```

`--out *.flac` infers the format, so `--format flac` is optional when `--out` ends in `.flac`.

## Note: `en-kokoro-xfast.flac` is not committed yet

The rate-shifted English sample **cannot be produced on Apple Silicon**: the
CoreML build runs Kokoro through FluidAudio, which silently ignores `--rate` and
rejects SSML (tracked in
[#475](https://github.com/drakulavich/kesha-voice-kit/issues/475)). Rate control
for Kokoro works only on the **Linux/ONNX** build. Until that sample is generated
there, the x-fast card on the site shows the "sample not yet uploaded"
placeholder (the player does a HEAD probe and degrades gracefully on a 404).

To generate it on a Linux/ONNX machine:

```bash
kesha say --voice en-am_michael --rate 1.5 \
  "Kesha turns voice into text in a single command — no Python, no ffmpeg." \
  --out en-kokoro-xfast.flac
```

## Notes

- Keep each file ≤ 200 KB if possible (the page bundles them with the site).
  Current sizes: EN medium ~149 KB, RU medium ~91 KB, RU slow ~113 KB.
- FLAC `data-src` attributes in `index.html` must match these filenames.
- Until a file exists, its player shows a "sample not yet uploaded" placeholder
  bar (the page does a HEAD probe on load).
