## Routing

```mermaid
flowchart TD
  D[detection, first 10 s] --> U{unsure?}
  U -- no --> R[route as today]
  U -- yes --> V["**new:** first speech in the first 60 s (Silero VAD)"]
  V -- "at 5 s or later" --> A["**new:** detection, 10 s from there"]
  V -- "earlier, none, or no VAD model" --> R
  A --> R
```

Unsure means that the first answer picks neither GigaAM (its languages under 0.6 together) nor any other language at 0.8.

**D1. Only unsure files are searched.** Silence, noise and tones never made detection sure: the top labels were `nn` 0.27, `cy` 0.48 and `la` 0.36. So a file that is decided today keeps its model and its speed. Placing the window at the first speech of every file, or gathering 10 s of speech without pauses, would load the VAD model for each file and could move files that are right today.

**D2. Speech at 5 s or later is late.** With the opening cut to each length, the clips that did not reach GigaAM, of 10:

| Speech starts after | 3 s | 5 s | 7 s | 8 s | 9 s | 10 s |
|---|---|---|---|---|---|---|
| silence | 0 | 0 | 1 | 4 | 10 | 10 |
| pink noise | 0 | 0 | 0 | 1 | 8 | 10 |

**D3. Sixty seconds.** The podcast needs 17.3 s. No data says how long openings get, so the limit is a choice: it bounds the time (D5) and can grow when a recording needs it.

**D4. Failure changes nothing.** No VAD model, no speech found or an error in the search leaves the first answer in place. It is never a failed Transcription.

**D5. Cost.** Only unsure files pay: 97 of 784 private notes. Silero takes 0.2 s over 60 s of noise on an M5 Max, and a second detection about 0.1 s. Speech starts before 3 s in 95 of those 97 notes and is not found in 2, so none of them is detected again. Time on Linux and Windows is not measured. Nothing is stored and no field is added.

## Result

Emulated with today's Engine: the file is cut at the first speech its VAD finds, then routed.

| Opening of 12 s before ten Russian clips | To GigaAM today | **From the first speech** |
|---|---|---|
| silence | 0 | **10** |
| pink noise | 0 | **10** |
| tones | 0 | **6** |

**Limits.** The four missed clips are very quiet speech (peaks of -31 to -39 dB) after louder tones: the VAD finds no speech there. Real music, singing and a confident wrong answer about an opening were not measured. Cohere's languages were not measured either.

## Examples

GigaAM and the VAD model are installed, Cohere is not.

| First 10 s | First speech | Detection from there | Text from there | Model | Reason |
|---|---|---|---|---|---|
| `nn` 0.27 | 12 s | `ru` 0.90 | not asked | GigaAM | `audio` |
| `nn` 0.27 | 5 s | `ru` 0.90 | not asked | GigaAM | `audio` |
| `nn` 0.27 | 4.9 s | not run | first 10 s, as today | by that text | |
| `nn` 0.27 | 12 s | `lt` 0.60 | "Привет, как дела" | GigaAM | `text` |
| `nn` 0.27 | 12 s | `en` 0.95 | not asked | Parakeet | `default` |
| `nn` 0.27 | none in 60 s | not run | first 10 s, as today | by that text | |
| `ru` 0.90 | not searched | not run | not asked | GigaAM | `audio` |
| `en` 0.80 | not searched | not run | not asked | Parakeet | `default` |

With Cohere and the VAD model installed, `nn` 0.27, then speech at 12 s that detection calls `ja` 0.90, goes to Cohere with `audio`.
