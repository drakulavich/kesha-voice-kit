## Context

The model has two halves. Seven ONNX graphs turn prepared text into sound. Before them, about 10,900 lines of C++ in the [GigaEdge SDK](https://github.com/salute-developers/giga-edge-sdk) (MIT) prepare the text: numbers with case agreement, dates, units, Latin words, stress, homographs. Three small ONNX models help that code.

kesha-engine links ONNX Runtime already and needs it for recognition on Linux and Windows, voice activity, spoken language detection and Kokoro.

## Data

| | Vosk today | GigaEdge |
|---|---|---|
| Files | 5 | 53, in `models/gigaedge-ru/` |
| Size on disk | 936,889,487 bytes | 279,639,309 bytes |
| Largest part | BERT, 654 MB | BERT (one layer), 127 MB |
| Dictionaries | 101 MB | about 70 MB |
| Output | 22.05 kHz | 24 kHz |

Nothing is stored per request. Peak memory of another port of the same model is 0.50 GB; ours is measured in task 2.3, the text stage alone in task 1.4.

## Decisions

### D1. Vendor the text code, run every graph through `ort`

`rust/vendor/gigaedge-text` holds the SDK's text sources at commit `2b6ffad3c4f07be7a1447f267c1e12009698c6eb`, unchanged but for include paths, compiled by the `cc` crate. A small C interface takes text and returns prepared sentences. When the C++ needs one of its three models it calls back into Rust, which runs it through `ort`. The order of the seven acoustic graphs is written in Rust.

```mermaid
flowchart LR
  T[Russian text] --> P["Text preparation (vendored C++)"]
  P <-->|stress, homographs| O[ort]
  P --> A["Acoustic steps (Rust)"]
  A <-->|7 graphs| O
  A --> W[24 kHz audio]
```

Alternatives:

- **Link audio.cpp.** It already speaks with this model, and its output matches the SDK. It brings a second inference runtime next to ONNX Runtime, which `docs/decision-log.md` avoids. Replacing ONNX Runtime with it was measured in #1767 and rejected on 2026-12-19: no real speed gain at equal precision, 1.5 to 2.5 times the memory.
- **Port the text code to Rust.** No C++ in the build, but 10,900 lines to port and to port again at each vendor update.
- **Ship audio.cpp's program next to the engine.** A 49 MB file with 171 model families to sign and update per platform.
- **Build the whole SDK with CMake.** It brings its own ONNX Runtime setup and modules for wake words, audio devices and language models.

Evidence so far: on 2026-12-19 the 20 text sources, with audio.cpp's 282-line replacement for the SDK types, passed a C++20 type check on macOS without the rest of either project (11 s for 25 files). Compiling with MSVC and linking are not checked yet; task 1 does that first, and the work stops for a new decision if it fails.

### D2. Voice names

`ru-giga-m01` and `ru-giga-f01` follow the `ru-vosk-m02` pattern. The old names are not mapped to the new ones: a script that names `ru-vosk-m02` fails with an error that lists the new names, and is edited once. That saves a table, its warnings and a special case in the MCP reply.

A voice is a row of the speaker table in the graphs. Rows 0 (female) and 1 (male) are the vendor's. `ru-giga-f01` is row 0. `ru-giga-m01` is row 2, which the vendor does not have: `1.3 * row 1 - 0.3 * row 0`, the male voice moved away from the female one. The maintainer chose it by ear on 2026-12-19. Row 1 has no voice id; the tests speak with it to compare with the reference recordings.

`ru-giga-m01` is raised by a constant 9.4 dB, which leaves the timbre alone. On 12 sentences it spoke at −30.5 LUFS on average and `ru-vosk-m02` of 2.10.0 at −21.0 ([run 50497365592](https://github.com/drakulavich/kesha-voice-kit/actions/runs/50497365592)). The highest peak of the 12 was −10.8 dBFS, so the raised voice stays below full scale. The maintainer asked for this on 2026-12-19, for the male voice only; `ru-giga-f01` keeps the vendor's level, −27.5 LUFS.

### D3. Kesha's Russian rules go away

`ru/numbers.rs` and `ru/acronym.rs` exist because Vosk could not read digits (#891). The new text code reads both, and needs the digits to choose the case. Checked on 2026-12-19 with the reference program: «МВД» → «эм-вэ-дэ», «ФСБ и ВОЗ» → «эф-эс-бэ и воз», «ДА ЧТО ВЫ» stays words, «кабинет 405» → «четыреста пять», «10-15 минут» → «десять - пятнадцать минут». `ru/letter_table.rs` stays for `<say-as interpret-as="characters">` and learns to separate digits.

### D4. Model files and licenses

The files are in `drakulavich/gigaedge-tts-ru` on Hugging Face at revision `0b6d567ae88685474b1cac4e4b25c5706f50d8c4`, like every other pinned model, and each has a SHA-256 in the manifest. The source is `tts/model` of `ai-sage/GigaEdge-Models` at revision `d73a095e41605a0c943b3058d37b63e62c77fb5f`.

Eight files differ from the source: the `.onnx` and `.onnx.data` of `text_qf0`, `full_text`, `flow` and `decoder`, whose speaker table has the third row of D2. With zero noise, rows 0 and 1 give the same samples as the source on three texts. The other 44 files of the source, the dictionaries among them, are copied unchanged. `LICENSE.txt` is added, because the graphs are MIT.

| Part | License |
|---|---|
| Voice graphs, `*.tsv` tables, text code | MIT |
| First layer of ruBert | Apache-2.0 |
| Stress and homograph models | MIT |
| `english.dict` (from CMUdict, names from Wikidata) | BSD-style, CC0 |
| `yo.dict`, `morph.dict` | CC BY-SA 4.0 |

CC BY-SA asks for attribution, and for the same license on a changed dictionary. Kesha does not change them: they stay separate files, the install downloads the vendor's `NOTICE` and `licenses/` with them, and `NOTICES.md` names the authors.

### D5. Old files

`kesha install --tts ru` deletes `models/vosk-ru`. The engine does it, in the function that downloads the new voice, so an older engine keeps its files with no version check. Someone who never installs Russian again keeps 937 MB on disk until `kesha uninstall` or a deletion by hand. Deletion comes before the download, so the disk never holds both, as with the 6-bit encoder (#1757). If the download then fails, Russian has no model until the next `kesha install --tts ru`; on a Mac, Milena speaks meanwhile.

## Risks

- **MSVC and static linking.** Task 1 is a spike on all three platforms before anything else.
- **Vendor updates.** The vendored commit is recorded. An update is a copy, new reference data from a matching audio.cpp, and a test run.
- **Different sound from the original.** The reference is audio.cpp's program, which prints the prepared text at each stage and speaks with zero noise; its authors report that it matches the SDK. It runs another inference library, so waveforms are compared by length and correlation, not byte by byte.
