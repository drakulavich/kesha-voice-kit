## 1. The Engine

- [ ] 1.1 `refactor:` detection and the second look take the 10 seconds as samples; behaviour unchanged
- [ ] 1.2 The search for the first speech and the second detection, as D1 to D4 say; `audioLanguage` and the `asr` event carry the answer that picked the model

## 2. Docs

- [ ] 2.1 `docs/languages.md` (the advice to name the language when a recording opens with music), CHANGELOG

## 3. Definition of Done

What each check gives today is in brackets.

- [ ] 3.1 A table test holds every row of the Examples in design.md, and goes red when 5 s, 60 s or the unsure condition is changed
- [ ] 3.2 A test with the real models: 12 s of silence before `tests/fixtures/benchmark/09-ptitsy-kak-dinozavry.ogg` goes to GigaAM with reason `audio` (Parakeet, `default`)
- [ ] 3.3 The built Engine sends all 20 clips with a silent or noisy opening of 12 s to GigaAM (0 of 20)
- [ ] 3.4 The 97 of the maintainer's 784 voice notes that detection leaves unsure each keep the model they get today, since no other note reaches the search; only the count is reported
- [ ] 3.5 On the maintainer's Mac, the search and the second detection add under 1 s to a file with 60 s of noise in front
- [ ] 3.6 A test shows that a file decided by its first 10 seconds, by `--lang` or by `--asr` never starts the search, and that a missing VAD model or a failed search gives today's route
- [ ] 3.7 `bunx openspec validate detect-from-first-speech --strict` passes, and the specs are synced and archived
