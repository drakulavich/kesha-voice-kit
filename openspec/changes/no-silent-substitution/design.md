## Examples

P: only Parakeet is installed. G: GigaAM too. C: Cohere too. `ru`, `en`, `kk`, `ja` are files of speech in that language. "Today" was run with P and Engine 2.12.0 on an Apple Silicon Mac, on a Russian fixture, where the row is marked †, and is read from the code elsewhere.

| # | Command | Installed | Today | After |
|---|---|---|---|---|
| 1 | `kesha --lang en ru` † | P | text; two mismatch warnings, audio and text; exit 0 | text; no warning; exit 0 |
| 2 | `kesha --json --lang ru ru` † | P | `audioLanguage` `be` 0.85 | the same without `audioLanguage` |
| 3 | `kesha --json --lang RU_ru ru` | G | GigaAM, `lang`; `audioLanguage` | GigaAM, `lang`; no `audioLanguage` |
| 4 | `kesha --lang kk ru` † | P | Parakeet's text, two warnings, exit 0 | `E_MODEL_MISSING`, `kesha install --gigaam`, exit 1, empty stdout |
| 5 | `kesha --lang ja ru` † | P on a Mac | Parakeet's text, warnings, exit 0 | `E_MODEL_MISSING`, `kesha install --cohere`, exit 1 |
| 6 | `kesha --lang ja ja` | P on Linux | as 5 | `E_UNSUPPORTED_PLATFORM`: only Cohere transcribes it, on darwin-arm64; exit 1 |
| 7 | `kesha --lang hi x`, `kesha --lang eng x` | any | Parakeet's text, a warning, exit 0 | `E_INVALID_ARG`: no model transcribes it; hint `docs/languages.md`; exit 2 |
| 8 | `kesha --asr parakeet --lang ja ru` † | any | Parakeet's text, warnings, exit 0 | `E_INVALID_ARG` with Parakeet's languages, exit 2 |
| 9 | `kesha --asr gigaam --lang en en`, or with `KESHA_ASR=gigaam` | G | GigaAM's text, exit 0 | `E_INVALID_ARG` with GigaAM's languages, exit 2 |
| 10 | `kesha --lang xx x` | any | `E_INVALID_ARG`, not a language code, exit 2 | the same |
| 11 | `kesha --json --speakers ru` | G | Parakeet, `default`; nothing said | the same text; one warning on stderr and in `warnings` |
| 12 | `kesha --json --speakers en` | G | Parakeet, `default` | the same, no warning |
| 13 | `kesha --json --speakers ru` | P | Parakeet | the same, no warning |
| 14 | `kesha --json --speakers --lang ru ru` | G | Parakeet; nothing said | Parakeet; the warning of 11; no detection |
| 15 | `kesha --json --speakers --lang kk kk` | P or G | Parakeet's text | `E_INVALID_ARG`: only GigaAM transcribes it and it does not label speakers; hint: drop `--speakers`; exit 2 |
| 16 | `kesha --json --speakers kk`, detected at 0.95 or more, the text in no language of Parakeet | G | Parakeet's text, the unsupported-language warning | the same, and the warning of 11 |
| 17 | `kesha --json --speakers --asr parakeet ru` | G | Parakeet, `asked` | the same, no warning: the model was named |
| 18 | `kesha --json ru` † | P | `audioLanguage` `be` 0.85, `lang` `ru` | no `audioLanguage`; `lang` `ru` |
| 19 | `kesha --json --verbose ru` † | P | `audioLanguage`, and the `Audio language` line | the same |
| 20 | `kesha --json ru`, `kesha ru` | G | detected once; `audioLanguage` in `--json` | the same |
| 21 | `kesha --json --asr parakeet ru` | any | `audioLanguage` | no `audioLanguage`; with `--verbose`, it is there |
| 22 | `kesha --verbose --asr gigaam ru` | G | no `Audio language` line | the line: `--verbose` asked |
| 23 | `kesha --json ja`, detected at 0.95 or more, the text in no language of Parakeet | P | `audioLanguage`, `lang` `ja`, the unsupported-language warning | none of the three: nothing listened; with `--verbose`, all three |
| 24 | `kesha ja`, detected at 0.95 or more | G, no Cohere | the unsupported-language warning | the same |
| 25 | upload of `ru` to `kesha serve` † | P | log `model=parakeet reason=default lang=be` | log `model=parakeet reason=default` |
| 26 | upload of `ru` to `kesha serve` | G | log `model=gigaam reason=audio lang=ru` | the same |
| 27 | `kesha ru`, or an upload, when the lang-id model fails | G | Parakeet; only a run with `--lang-id` warns | Parakeet; the warning `Audio language detection failed`, `warnings=1` in the log |
| 28 | `kesha say --lang de "Guten Tag"` † | a Mac | `en-am_michael` speaks, exit 0 | `E_VOICE_UNKNOWN`, exit 1, empty stdout; hint: `--voice` with a `macos-*` id |
| 29 | `kesha say --lang hi "namaste"` | Linux | `en-am_michael` speaks | `E_VOICE_UNKNOWN`; the hint says the voice needs an Apple Silicon Mac |
| 30 | `kesha say --lang uk "Привіт"` † | a Mac | `E_SCRIPT_UNSUPPORTED` about `en-am_michael`, exit 4 | as 28 |
| 31 | `kesha say --lang en-GB "Hi"` | any | `en-am_michael` | the same |
| 32 | `kesha say "Guten Tag"` | any | as #1857 describes | the same: not this change |

## When Kesha listens

```mermaid
flowchart LR
  L{"--lang?"} -- given --> N["no detection"]
  L -- "not given" --> R{"GigaAM or Cohere installed,<br/>and no --asr or KESHA_ASR?"}
  R -- yes --> D["detect once,<br/>before the Transcription"]
  R -- no --> V{"--verbose?"}
  V -- yes --> E["detect once,<br/>after the Transcription"]
  V -- no --> N
```

`kesha serve` follows the same chart; an upload has neither `--lang` nor `--verbose`.

## Data

Nothing is stored and no field, flag or event kind is added. What changes is when a value is there.

| Where | Change | Who reads it today |
|---|---|---|
| `audioLanguage` in `--json` and `--toon` | absent with `--lang`, and where neither the routing nor `--verbose` asked (rows 2, 3, 18, 21, 23) | `src/format.ts`; the examples in `docs/use-cases.md`, `SKILL.md`, README. `src/mcp/` and the Core API return none. Hermes runs `kesha {input_path}` and OpenClaw reads the transcript, so neither reads it |
| `lang` | with no `audioLanguage` it comes from the text alone, so it is `""` or the text's guess where the audio used to name it | the same, and the `[lang: …]` trailer of `--format transcript` |
| `warnings` | no mismatch entry; no unsupported-language entry where nothing listened; new entries for rows 11 and 27 | scripts over `--json`. The Core API's result has no such field, but its `onWarning` callback gets the two new ones |
| `textLanguage`, `asr`, `segments`, `sttTimeMs` | none | |
| `kesha serve` log line | `lang=` only when the routing detected; `warnings=` counts row 27 | a person; `docs/serve.md` |
| Diagnostic log, `engine.exit` | `ranAudioLangId` is `false` and `audioLang`, `audioConfidence` are `null` in the same runs | `kesha support-bundle` |

**Cost.** Less work, not more. On the 01 fixture (Apple Silicon, Engine 2.12.0, P, medians of five cold runs) an Engine run takes 411 ms with `--lang-id` and 225 ms without: about 0.19 s off each upload and each `--json` or `--lang` run with Parakeet alone. That was #1851's first step, on a cold Engine: the loop runs the same model, so the same saving is expected there and is untested. `--speakers` with GigaAM adds the 10 s draft for an unsure file, about 0.15 s (design of `route-by-language-group`), and no detection: `--speakers` needs `--json` or `--toon`, which already detect today.

## Decisions

**D1. The Engine refuses, in `route`.** It holds the language lists and the install state, so `kesha <file>`, a file handed to `kesha serve` and the Core API give the same answer. The codes are the ones a missing model has today: `E_MODEL_MISSING` when an install would help, `E_UNSUPPORTED_PLATFORM` when only another platform would, `E_INVALID_ARG` when nothing would.

**D2. The `--speakers` warning fires only when the file would have gone to GigaAM.** `route` takes its steps as if `--speakers` were absent; when the answer is GigaAM, Parakeet runs instead and `execute` returns the warning with the payload and the `asr` event, for the caller to print after success, since a failed run's stderr is its one error event. The three steps are called, not changed. Rejected: a warning whenever GigaAM is installed. It saves the detection (0.1 to 0.2 s) but fires on every English meeting, where nothing was taken away. The `reason` stays `default`.

**D3. A detected language warns; only a stated one is an error.** Detection is a guess: it calls clear Russian Belarusian on 37% of FLEURS clips (`docs/use-cases.md`), so a file it calls Kazakh is not known to be Kazakh. Rule 3 applies when the language is known, which is when it was named.

**D4. `--verbose` is how to ask for the audio language.** Its help already says "Show language detection details", and it is not an output format, so it works with each of them. Rejected: a new flag, one more name for the same request in help, completions and the man page. Rejected: `--json` keeps asking, which #1856 rules out.

What this loses with Parakeet alone: `kesha --json` on Chinese speech no longer warns that the text is unreliable (row 23). The consult names that price. Nothing is substituted there: Parakeet is the only model, and `asr` names it.

**D5. `--asr` with a `--lang` the model lacks is refused for all three models.** Cohere does it today. For GigaAM this reverses D2 of `force-gigaam`, where no language needed a refusal: its text outside its twelve languages is unreliable by its own docs, which is rule 3.

**D6. `--lang` without a voice is `E_VOICE_UNKNOWN`, exit 1.** `kesha say --voice de-x` fails that way already. The message lists the languages with a voice on this platform; the hint is the way to one: a `macos-*` id from `kesha say --list-voices` on a Mac, an Apple Silicon Mac for `hi`, `ja` and `zh` elsewhere, else `--voice <id>`. Kesha does not pick a system voice itself.

**D7. A failed detection warns whenever the routing ran it.** Dropping `--lang-id` from `--json` runs and uploads would otherwise hide the failure, and the file would go to Parakeet unsaid.

The consult's answer: `--lang` authoritative, an install hint for an unsupported one, a warning when `--speakers` excludes GigaAM and an error when the stated language requires it, detection only for routing or on request. D1 to D5 follow it.

## Open Issues

- Plain `kesha note.ogg` names the model it picked only with `--verbose`. None of the three issues asks for more, so it is left to the maintainer.
