## Routing

Only a file without `--lang` and `--asr`, with GigaAM installed and without `--speakers`, takes this path.

```mermaid
flowchart TD
  D[language detection, first 10 s] --> S{GigaAM's 12 languages add up to 0.6?}
  S -- yes --> G[GigaAM]
  S -- no --> O{another language at 0.8 or more?}
  O -- "yes, one of Cohere's 5, installed" --> C[Cohere]
  O -- yes --> P[Parakeet]
  O -- no --> T[Parakeet transcribes the same 10 s]
  T --> L{Russian letters?}
  L -- yes --> G
  L -- no --> P
```

**D1. The sum of the group, at 0.6.** Detection already computes a probability for 107 labels and the code keeps one. Belarusian 0.44 and Russian 0.30 are 0.74 for the group. At 0.5 the sum lets in 8 of 750 Ukrainian clips, at 0.6 three; today it is 6.

**D2. The second pass only promotes.** It never takes a file from GigaAM, so a language Parakeet does not know, such as Kazakh, is not judged by text Parakeet made up for it.

**D3. Letters, not a language detector.** The Engine detects text language on macOS alone. The rule: more than half of the words are Cyrillic (`mostly_cyrillic_words`, as in `say --voice auto`), no `і ї є ґ`, no `ъ` but before `е ё ю я`, and, when the top label is Bulgarian, at least one of `ы э ё`, capitals included. The `ъ` condition came after the first full run: 9 of 658 Bulgarian clips went to GigaAM, all under other labels such as `sl`, and Bulgarian writes `ъ` as a vowel, which Russian never does. On the files that take the second pass it finds more notes than macOS does, and it is the same on every platform:

| Sent to GigaAM by the second pass | Files | macOS detector | Cyrillic, no `і ї є ґ` | with the Bulgarian label |
|---|---|---|---|---|
| Voice notes | 89 | 70 | 72 | 71 |
| Russian | 4 | 4 | 4 | 4 |
| Ukrainian (wrong) | 27 | 0 | 1 | 1 |
| Bulgarian (wrong) | 13 | 1 | 13 | 1 |
| English (wrong) | 11 | 0 | 0 | 0 |

The `ъ` condition keeps all 71 notes.

**D4. Ten seconds, not the file.** The whole file would double the time of an hour-long recording. On the same files the first 10 seconds give the same counts as the whole.

**D5. Cohere keeps the top label at 0.8.** A label that sure never reaches the second pass, so the two rules do not meet.

## Result

| Speech | Files | Today | **This change** |
|---|---|---|---|
| Voice notes, without the 12 that are English by their transcripts, built Engine on a Mac | 772 | 642 (83.2%) | **758 (98.2%)** |
| Russian | 775 | 762 (98.3%) | **775 (100%)** |
| Kazakh, Georgian | 300 each | 299, 300 | **300, 300** |
| Ukrainian (wrong model) | 750 | 6 (0.80%) | **4 (0.53%)** |
| Bulgarian (wrong model), FLEURS test | 658 | 0 | **3 (0.46%)** |
| Bulgarian (wrong model), FLEURS dev, not used to pick the rule | 395 | not measured | **0** |
| English (wrong model) | 647 | 0 | **0** |

The notes are private and stay on the maintainer's Mac; the rest is FLEURS. The Russian, Ukrainian and Bulgarian rows come from the built Engine on Linux ([run](https://github.com/drakulavich/kesha-voice-kit/actions/runs/50648225974)). In the other rows detection is the Engine's model and audio path, checked against `detect-lang` on 40 files.

**Limits.** The thresholds and the letters were picked on the same data they were measured on. Nobody has labelled the notes. Serbian and Macedonian, which Parakeet does not list, were not measured: unsure clips of them would go to GigaAM. Word error rate was not measured here.

**Time.** 11% of the notes take the second pass, about 0.15 s each inside the Engine on an M5 Max: detection and the second pass together take 0.29 s at the median of 12 notes and 0.45 s at most, detection alone 0.14 s at the median of 12 others. Nothing is added to the other files. That is with Parakeet's Core ML model loaded before: macOS drops it from its cache at times, and then the first load takes 6 to 35 s on a MacBook Air with 16 GB. Today such a note waits for the same load, since it goes to Parakeet; what the change adds then is loading GigaAM.

**D6. `asked` means the user.** The CLI passes `--asr auto` to the Engine on its own; that is not a choice of model, so the Engine gives `asked` for `--asr parakeet` and `--asr cohere` only.

**Data added.** One `reason` string in the Engine's `asr` event and one `asr` object per result in `--json`. Nothing is stored. A CLI released earlier ignores the new field of the event.

## Examples

Top label and its probability, sum of the group, text of the second pass, then the model and the reason. GigaAM is installed; Cohere is not.

| Top label | Sum | Text of the first 10 s | Model | Reason |
|---|---|---|---|---|
| `be` 0.44 | 0.74 | not asked | GigaAM | `audio` |
| `ru` 0.60 | 0.60 | not asked | GigaAM | `audio` |
| `ru` 0.55 | 0.59 | "Привет, как дела" | GigaAM | `text` |
| `lt` 0.79 | 0.10 | "Привет, как дела" | GigaAM | `text` |
| `lt` 0.80 | 0.10 | not asked | Parakeet | `default` |
| `be` 0.42 | 0.55 | "Please check my calendar" | Parakeet | `default` |
| `uk` 0.55 | 0.40 | "Привіт, як справи" | Parakeet | `default` |
| `bg` 0.60 | 0.30 | "Здравей, как си" | Parakeet | `default` |
| `bg` 0.60 | 0.30 | "Привет, это мы" | GigaAM | `text` |
| `sl` 0.60 | 0.30 | "Той е първи" | Parakeet | `default` |
| `lt` 0.40 | 0.30 | "Объект готов" | GigaAM | `text` |
| `lt` 0.40 | 0.30 | empty, or the pass failed | Parakeet | `default` |
| none, detection failed | | not asked | Parakeet | `default` |
