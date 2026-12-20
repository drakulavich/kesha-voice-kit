## 1. The Engine

- [x] 1.1 `opening_text` reads the 10 seconds D1 to D4 name

## 2. Docs

- [x] 2.1 `docs/languages.md` (the advice to name the language when a recording opens with music), `docs/api.md` (how a file reaches GigaAM), CHANGELOG

## 3. Definition of Done

What each check gives today is in brackets.

- [x] 3.1 A table test holds every row of the Examples in design.md, and goes red when 5 s or 60 s is changed
- [x] 3.2 A test with the real models: 12 s of silence before `tests/fixtures/benchmark/09-ptitsy-kak-dinozavry.ogg` goes to GigaAM with reason `text` (Parakeet, `default`)
- [x] 3.3 The built Engine sends all 20 clips with a silent or noisy opening of 12 s to GigaAM (0 of 20)
- [x] 3.4 The 97 of the maintainer's 784 voice notes that detection leaves unsure each keep the model they get today; only the count is reported
- [x] 3.5 On the maintainer's Mac, the search adds under 0.5 s to a file with 60 s of noise in front
- [x] 3.6 `bunx openspec validate read-the-first-speech --strict` passes, and the specs are synced and archived
