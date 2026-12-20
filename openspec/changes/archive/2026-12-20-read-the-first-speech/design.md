**D1. Only the second look moves.** It already runs for unsure files alone, and silence, noise and tones never made detection sure: the top labels were `nn` 0.27, `cy` 0.48 and `la` 0.36. A file that detection decides keeps its model and its speed.

**D2. From 5 s.** The second look moves only when speech starts at 5 s or later. With the opening cut to each length, the clips that did not reach GigaAM, of 10:

| Speech starts after | 3 s | 5 s | 7 s | 8 s | 9 s | 10 s |
|---|---|---|---|---|---|---|
| silence | 0 | 0 | 1 | 4 | 10 | 10 |
| pink noise | 0 | 0 | 0 | 1 | 8 | 10 |

Moving it for every unsure file would change 13 of the 97 private notes that detection leaves unsure, 4 of them from GigaAM to Parakeet. With 5 s none changes.

**D3. To 60 s.** The podcast needs 17.3 s. No data says how long openings get, so the limit is a choice that bounds the time: Silero takes 0.2 s over 60 s of noise on an M5 Max. Time on Linux and Windows is not measured.

**D4. Failure changes nothing.** With no speech in 60 s or a failed search, the second look reads the first 10 seconds. The VAD model is always there: without it Kesha does not count GigaAM as installed.

## Result

The clips and the notes ran on the built Engine. The Bulgarian and Ukrainian rows are emulated with the Engine before it: the file is cut at the first speech its VAD finds, and the letters rule reads Parakeet's text of 10 s from there.

| To GigaAM | Files | Today | **This change** |
|---|---|---|---|
| Russian after 12 s of silence | 10 | 0 | **10** |
| Russian after 12 s of pink noise | 10 | 0 | **10** |
| Russian after 12 s of tones | 10 | 0 | **6** |
| Private notes that detection leaves unsure | 97 | 71 | **71** |
| Unsure Bulgarian clips (wrong model) | 13 | 1 | **1** |
| Unsure Ukrainian clips (wrong model) | 27 | 1 | **1** |

**Limits.** The four missed clips are very quiet speech (peaks of -31 to -39 dB) after louder tones: the VAD finds no speech there. Real music, singing and a confident wrong answer about an opening were not measured.

## Examples

Detection is unsure and GigaAM is installed.

| First speech | The second look reads |
|---|---|
| 4.9 s | 0 to 10 s |
| 5 s | 5 to 15 s |
| 12 s | 12 to 22 s, or to the end of a shorter file |
| none in 60 s | 0 to 10 s |
| the search fails | 0 to 10 s |
