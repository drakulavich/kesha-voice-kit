## D1. The threshold is 1 second

Ticket: the ten clips of `tests/fixtures/benchmark` repeated to 300 s. Shuffled: the same clips in four other orders. FLEURS: 100 Russian clips of 12 to 30 s, each through the default mode. The first two gave the same losses on Core ML and ONNX; FLEURS ran on Core ML.

| Pause that is cut | Ticket, words | Shuffled, words | Text lost | FLEURS word errors | FLEURS clips cut |
| --- | --- | --- | --- | --- | --- |
| none | 453 | 409 | 10 phrases | 44 of 2378 | 0 |
| over 0.7 s | 512 | 468 | none | 45 | 13 |
| **over 1.0 s** | 512 | 468 | none | 46 | 2 |
| over 1.5 s | 512 | 465 | one sentence | 44 | 0 |

1.0 is the largest of the three that loses nothing, so it leaves the most files as they were.

## D2. A short file falls back to one pass

Up to 30 s a file gave text without VAD before, so VAD that hears nothing or cannot load must not take that text away. Above 30 s one pass is not possible, and the rules there stay.

## Examples

| Audio | Mode | VAD | Passes |
| --- | --- | --- | --- |
| 20 s | auto | speech 1 to 8 s and 9 to 16 s | the whole file |
| 20 s | auto | speech 1 to 8 s and 9.0625 to 16 s | 1 to 8.5 s, 8.5625 to 16 s |
| 31 s | auto | speech 1 to 8 s and 9 to 16 s | 1 to 16 s |
| 31 s | auto | speech 1 to 8 s and 9.0625 to 16 s | 1 to 8.5 s, 8.5625 to 16 s |
| 30 s | auto | no speech, or an error | the whole file |
| 30 s | `--no-vad` | does not run | the whole file |
