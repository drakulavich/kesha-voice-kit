## Data

One more field on each stdout line of D5 (`archive/2026-12-22-serve-keep-alive/design.md`):

```json
{"id":7,"ok":true,"text":"…","asr":{…},"warnings":[],"loaded":["parakeet","gigaam","lang-id"]}
{"id":8,"ok":false,"error":{"code":"E_BAD_AUDIO","message":"…"},"loaded":["parakeet","gigaam","lang-id"]}
```

`loaded` is an array of strings in a fixed order: `parakeet`, `gigaam`, `cohere`, `lang-id`, the names `kesha ps` prints today. An Engine that holds nothing answers `[]`. It costs at most 50 bytes per answer (all four models), nothing on disk, and no extra work: the Engine reads which of its four slots are filled.

## Decisions

**D1. The Engine reports what it holds; the CLI does not infer it.** The slots in `backend/resident.rs` are the only place that knows. Adding the probe to the `asr` event would fix Parakeet but not a failed request, which has no `asr` event.

**D2. A snapshot, not a change.** Each answer carries the whole list, and the CLI replaces its own list with it. Nothing has to be added up across answers.

**D3. The field is added in one place, `write_answer` in `transcribe_loop.rs`.** So a refused line, a failed request and a caught panic carry it too.

**D4. `loaded` is optional for the CLI.** An answer without it adds the models of its `asr` event to the list, as now. A failed answer without it changes nothing.

## Examples

Two loops, each started new, with GigaAM, Parakeet and lang-id installed; the requests of a loop run in the order given. `auto` stands for `--asr auto --lang-id`. Loop A opens Parakeet only through the probe.

| Input | Expected |
|---|---|
| A1: `not json` | `E_INVALID_ARG` with `loaded` `[]` |
| A2: `auto` on `benchmark/01-poverkhnost-luny.ogg` (detection sure) | `loaded` is `["gigaam","lang-id"]` |
| A3: `auto` on the first 1.2 s of the same file (Russian at 0.37) | `ok`, `asr.model` `gigaam`, `asr.reason` `text`; `loaded` is `["parakeet","gigaam","lang-id"]` |
| B1: `--asr parakeet` on `benchmark-en/01-check-email.ogg` | `loaded` is `["parakeet"]` |
| B2: `--asr parakeet` on `benchmark/README.md` | `E_BAD_AUDIO` with `loaded` `["parakeet"]` |
| B3: `auto` on 10 ms of silence (the lang-id session opens, detection fails) | `ok`, `asr.model` `parakeet`, no `asr.language`; `loaded` is `["parakeet","lang-id"]` |
| B4: `not json` | `E_INVALID_ARG` with `loaded` `["parakeet","lang-id"]` |
| a new loop: `--speakers`, a line over 64 KB, a line that is not UTF-8, an empty line | `E_INVALID_ARG` with `loaded` `[]` on each |
| unit: a request that panics, written as the loop writes it | `E_INTERNAL` with `loaded` `[]` |
| CLI: an answer with `asr.model` `gigaam` and `loaded` `["parakeet","gigaam","lang-id"]`, then `kesha ps` | MODELS is `parakeet, gigaam, lang-id` |
| CLI: an answer with `loaded` `["gigaam","lang-id"]`, then one with `["parakeet","gigaam","lang-id"]`, then `kesha ps` | MODELS is `parakeet, gigaam, lang-id`, in that order: replaced, not added up |
| CLI: a failed answer with `loaded` `["parakeet"]` as the first one, then `kesha ps` | MODELS is `parakeet` |
| CLI: an answer with `asr` and no `loaded`, then `kesha ps` | MODELS is `gigaam, lang-id`, inferred as now |
