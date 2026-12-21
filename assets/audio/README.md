# TTS audio samples

Samples for the "Hear it" section. Output format is **AAC in `.m4a`** at 64 kbit/s: it plays in
every current browser (Safari, Chrome, Firefox, Edge) at a third of the FLAC size, so the cards
load at once. `kesha say` writes FLAC, and macOS `afconvert` (Apple's AAC encoder, no LGPL
encoder bundled anywhere) turns it into `.m4a`.

| Filename | Voice | Settings | Source text |
|---|---|---|---|
| `en-kokoro-medium.m4a` | `en-am_michael` (Kokoro-82M) | default rate | "Kesha turns voice into text in a single command — no Python, no ffmpeg." |
| `en-kokoro-xfast.m4a` | `en-am_michael` (Kokoro-82M) | `<prosody rate="x-fast">` (1.5×) | same text |
| `ru-giga-medium.m4a` | `ru-giga-m01` (GigaEdge) | default rate | «Кеша превращает голос в текст одной командой — без зависимостей.» |
| `ru-giga-slow.m4a` | `ru-giga-m01` (GigaEdge) | `<prosody rate="slow">` (0.75×) | same text |

## Generation commands

The English samples came from earlier engines; the Russian ones from v2.12.0 on Apple Silicon.

```bash
RU="Кеша превращает голос в текст одной командой — без зависимостей."
kesha say --voice ru-giga-m01 "$RU" --out ru-giga-medium.flac
kesha say --voice ru-giga-m01 --ssml "<speak><prosody rate=\"slow\">$RU</prosody></speak>" \
  --out ru-giga-slow.flac

# Every sample: FLAC to AAC
for f in *.flac; do afconvert -f m4af -d aac -b 64000 -q 127 "$f" "${f%.flac}.m4a"; done
```

## Notes

- Current sizes: EN medium ~50 KB, EN x-fast ~35 KB, RU medium ~33 KB, RU slow ~40 KB.
- `data-src` attributes in `index.html` must match these filenames.
- Until a file exists, its player shows a "sample not yet uploaded" placeholder bar (the page does
  a HEAD probe on load).
