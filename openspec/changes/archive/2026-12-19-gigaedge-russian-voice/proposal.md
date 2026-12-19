Tracking issue: #1763
Consult: c-00aeb0b06b75

## Why

The Russian Vosk voice garbles Latin words and refuses a sentence that has more Latin letters than Cyrillic ones (#1759). Agent replies are full of them: 57,190 Latin tokens in 3,522 Russian replies. On 2026-12-19 the maintainer listened to the male voice of Sber's GigaEdge TTS on the sentences from #1759 and chose it over Vosk. It is also smaller (280 MB against 937 MB) and faster: 1.2–1.7 s for 7–10 s of speech on an M2 Mac, model load included, where Vosk took 33 s for 12 s of speech (#1758).

## What Changes

- Two Russian voices on every platform, `ru-giga-m01` (male, the default) and `ru-giga-f01` (female), from the `tts/` part of [ai-sage/GigaEdge-Models](https://huggingface.co/ai-sage/GigaEdge-Models). The female voice is the vendor's. The male one is made from the vendor's two voices by a third row in the speaker table of four graphs; the maintainer chose it by ear.
- Latin words, links, numbers, dates, units and abbreviations in Russian text are read by the model's own text preparation. Kesha's Russian number and abbreviation rules go away.
- On a Mac, Russian speaks with the new voice once it is installed. Milena stays the fallback without it. This settles #1758.
- **BREAKING**: Vosk is removed, and its voice names with it. `--voice ru-vosk-m02` fails with an error that lists the new names.
- **BREAKING**: `modelId` in the MCP `list_voices` reply and `engines` in `describe` say `gigaedge` instead of `vosk`. For an older engine, `list_voices` says `unknown` for its Vosk voices and `list_languages` leaves them out.
- **BREAKING**: a phone number is read in groups, as people say it, instead of digit by digit, and `--no-expand-abbrev` no longer affects Russian.
- `kesha install --tts ru` deletes the old Vosk files before it downloads the new voice. Without it they stay on disk.

## Non-goals

- Streaming playback while the voice is still speaking.
- Letters that Russian does not have (Ukrainian «і», «ї»): the model's text preparation drops them. Other Cyrillic languages keep going to the Russian voice as today.
- GigaAM speech recognition (#1762), and any other use of the GigaEdge SDK.
- Moving other models off ONNX Runtime.

## Capabilities

### Modified Capabilities

- `tts-synthesis`: the Russian voices, their names, routing, text preparation and scripts.
- `installation`: what `--tts ru` downloads and what an install deletes.
- `mcp-server`, `programmatic-api`, `diagnostics`, `engine-contract`: the new voice ids and engine name.

## Impact

- Engine: `rust/src/tts/{vosk,voices,say,script,sessions,ssml}`, `rust/src/tts/ru/`, `rust/src/models/`, `rust/build.rs`; `rust/vendor/vosk-tts` is replaced by `rust/vendor/gigaedge-text`.
- CLI: install plan, status, doctor, voice inventory, MCP tools.
- CI: the model cache, the nightly voice tests, a C++20 compiler on every engine build.
- Docs and notices: `README.md`, `SKILL.md`, `NOTICES.md`, `docs/`.
