# TTS audio samples

Samples for the "Hear it" section. Output format is **AAC in `.m4a`** at 64 kbit/s: it plays in
every current browser (Safari, Chrome, Firefox, Edge) at a third of the FLAC size, so the cards
load at once. `kesha say` writes FLAC, and `afconvert`, which ships with macOS, turns it into `.m4a`, so the
site needs no encoder of its own.

| Filename | Voice | Settings | Source text |
|---|---|---|---|
| `en-kokoro-medium.m4a` | `en-am_michael` (Kokoro-82M) | default rate | "Kesha turns voice into text in a single command — no Python, no ffmpeg." |
| `en-kokoro-xfast.m4a` | `en-am_michael` (Kokoro-82M) | `--rate 1.5` | same text |
| `ru-giga-medium.m4a` | `ru-giga-m01` (GigaEdge) | default rate | «Кеша превращает голос в текст одной командой — без зависимостей.» |
| `ru-giga-slow.m4a` | `ru-giga-m01` (GigaEdge) | `<prosody rate="slow">` (0.75×) | same text |

## Generation commands

EN medium came from v1.20.0, EN x-fast from v1.21.0-beta.1 with `--rate 1.5`, and the Russian
samples from v2.12.0 on Apple Silicon.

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
