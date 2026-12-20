## 1. The Engine

- [x] 1.1 `refactor:` detection returns its probabilities with the top label; `detect-lang` prints what it printed
- [x] 1.2 `route` sums the group against 0.6 and asks for the second look as D1–D5 say; Cohere's rule does not change
- [x] 1.3 The second look: Parakeet over the 10 seconds detection heard, and the letters rule on `mostly_cyrillic_words`
- [x] 1.4 The `asr` event carries `reason`

## 2. The CLI

- [x] 2.1 `asr` in `--json`, `--toon` and the Core API's result, and the `--verbose` line; an event without `reason` gives the model alone

## 3. Docs

- [x] 3.1 `docs/stt.md`, `docs/languages.md`, `docs/api.md`, CHANGELOG

## 4. Definition of Done

What each command prints today is in brackets.

- [x] 4.1 A table test of `route` holds every row of the Examples in design.md, and goes red when 0.6, 0.8, the Ukrainian letters or either Bulgarian condition is changed
- [x] 4.2 A test shows that a file routed by `--asr`, `--lang`, the sum, a sure other language or `--speakers` never starts the second look, and that the second look gets at most 10 seconds of audio
- [x] 4.3 `kesha --json tests/fixtures/benchmark/02-apia-stolitsa-samoa.ogg | jq -c '.[0].asr'` prints `{"model":"gigaam","reason":"audio"}` with GigaAM installed (`null`)
- [x] 4.4 In one CI run with the built Engine on Linux, the FLEURS `uk_ua` and `bg_bg` test splits send at most 1% of their clips to GigaAM each, and `ru_ru` at least 99%
- [x] 4.5 On the maintainer's 784 voice notes, the built Engine sends at least 98% of the 772 that are not English to GigaAM; only the count is reported
- [x] 4.6 On the maintainer's Mac, with both models in macOS's cache, the second look adds under 1 s to a note that takes it
- [x] 4.7 A CLI of 2.11.0 transcribes through the new Engine, and the new CLI through Engine 2.11.0
- [x] 4.8 `bunx openspec validate route-by-language-group --strict` passes, and the specs are synced and archived
