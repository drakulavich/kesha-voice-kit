# TTS audio samples

Samples for the "Hear it" section, all made with kesha v2.12.0 on Apple Silicon. Output format is
**MP3** at 64 kbit/s, mono: every current browser plays it without a system decoder (Firefox and
Chromium builds depend on the OS for AAC), the MP3 patents have expired, and each file is
27-49 KB. `kesha say` writes FLAC, and ffmpeg's libmp3lame turns it into MP3 for the site.

| Filename | Voice | Settings | Source text |
|---|---|---|---|
| `en-kokoro-medium.mp3` | `en-am_michael` (Kokoro-82M) | default rate | "Kesha turns voice into text in a single command — no Python, no ffmpeg." |
| `en-kokoro-xfast.mp3` | `en-am_michael` (Kokoro-82M) | `<prosody rate="x-fast">` (1.5×) | same text |
| `ru-giga-medium.mp3` | `ru-giga-m01` (GigaEdge) | default rate | «Кеша превращает голос в текст одной командой — без зависимостей.» |
| `ru-giga-slow.mp3` | `ru-giga-m01` (GigaEdge) | `<prosody rate="slow">` (0.75×) | same text |

## Generation commands

```bash
EN="Kesha turns voice into text in a single command — no Python, no ffmpeg."
RU="Кеша превращает голос в текст одной командой — без зависимостей."
kesha say --voice en-am_michael "$EN" --out en-kokoro-medium.flac
kesha say --voice en-am_michael --ssml "<speak><prosody rate=\"x-fast\">$EN</prosody></speak>" \
  --out en-kokoro-xfast.flac
kesha say --voice ru-giga-m01 "$RU" --out ru-giga-medium.flac
kesha say --voice ru-giga-m01 --ssml "<speak><prosody rate=\"slow\">$RU</prosody></speak>" \
  --out ru-giga-slow.flac

for f in *.flac; do ffmpeg -i "$f" -c:a libmp3lame -b:a 64k -ac 1 "${f%.flac}.mp3"; done
```

## Notes

- `data-src` attributes in `index.html` must match these filenames.
- Until a file exists, its player shows a "sample not yet uploaded" placeholder bar (the page does
  a HEAD probe on load).
