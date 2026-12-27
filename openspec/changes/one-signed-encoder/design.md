## Examples

One 10 s recording with speech on Linux x64, read by Parakeet. The flags the processor reports decide the row, never its name: one EPYC 9V74 runner did not report VNNI.

| # | Processor | Text | 10 s request to `kesha serve` | `kesha <file>` |
|---|---|---|---|---|
| 1 | AVX-512 VNNI, no AMX (Xeon 8370C; EPYC 9V74 that reports VNNI) | no worse | at least 1.2 times faster | not slower |
| 2 | AMX (Xeon 6975P-C) | no worse | at least 1.2 times faster | not slower |
| 3 | AMX that loses its registers (onnxruntime#33247) | no worse: ONNX Runtime 1.32 finds the fault and uses the VNNI kernel | not measured | not measured |
| 4 | no VNNI (EPYC 7763; EPYC 9V74 that does not report it) | no worse | not slower | not slower |
| 5 | AVX-VNNI without AVX-512 (Intel N100) | no worse | not measured | not measured |
| 6 | any, a silent recording | empty, as today | – | – |

| # | Install, Linux x64 and Windows x64 | After |
|---|---|---|
| 7 | `kesha install` over today's encoder | the hash differs, the new file replaces the old one |
| 8 | `kesha install` again, straight after row 7 | nothing is downloaded |
| 9 | `kesha install --engine-version <older>` over the new encoder | the hash differs, that Engine's own file comes back |
| 10 | `kesha install` after row 9 | the pinned Engine and the new encoder come back |
| 11 | the Model cache of row 7 moved to a processor of another group | it transcribes; nothing is downloaded |

"No worse", "faster" and "not slower" are the bars in D4.

## Data

| Option | Download | Disk | Work at each start |
|---|---|---|---|
| Today | 655 MB | 655 MB | none |
| **One 7-bit file** | 655 MB, once more on upgrade | 655 MB | none |
| Second published file | 1310 MB | 1310 MB | read the processor flags |
| Copy written by `kesha install` | 655 MB | 1310 MB | read the processor flags |
| Weights changed in memory | 655 MB | 655 MB | 0.6–1.2 s, peak 1965 MB instead of 1150 |

A 7-bit weight still takes one byte: the file built by D3 has 655,163,241 bytes, today's has 655,248,516.

## Decisions

**D1. One file for every processor.** Without VNNI, ONNX Runtime adds two products in 16 bits. The largest sum is 2 × 255 × 64 = 32 640, under the limit of 32 767. An earlier encoder with signed 7-bit `MatMul` weights gave no empty text on processors without VNNI and scored 4.70% on FLEURS `ru_ru`, against 4.74% for the unsigned recipe we ship (#1767). That file kept all its convolutions in fp32; the measurement below is of the file of D3.

**D2. Not before ONNX Runtime 1.32.** On some virtual machines with AMX, version 1.31 silently returns wrong numbers for signed weights. With one file there is no way to avoid that per machine, so #1909 lands first.

**D3. The export checks every weight.** ONNX Runtime can clip to the full 8-bit range. The recipe therefore fails unless every `MatMulInteger` weight is signed and between −64 and 64 and every `ConvInteger` weight is unsigned. The recipe goes in the model card, as the current one does.

**D4. What the measurement must show.** Every run uses Parakeet by name (`--asr parakeet`, `KESHA_ASR=parakeet` for `kesha serve`) and the log shows which model answered, since GigaAM takes Russian where it is installed. Each run records the processor's flags, and they decide which bar applies. All variants run in turn on the same machine.

| What | Compared with | Bar |
|---|---|---|
| 10 s request to `kesha serve`, median, VNNI | today's encoder in the same Engine, and the released v2.13.0 | at least 1.2 times faster than each |
| The same, no VNNI | the same two | not slower than either |
| `kesha <file>`, 10 s, model file in the disk cache | the same two | not slower than either |
| Word error rate, for `ru_ru` and `en_us` of FLEURS and for VNNI and no VNNI, four numbers | today's encoder on the same clips | each at most 0.2 points higher |
| Clips with an empty text, each of the four groups | the same | no more |
| Russian clips with Ukrainian letters, VNNI and no VNNI | the same | no more |
| The 20 benchmark fixtures, with VNNI, with AMX and without VNNI | the same | every changed word read, none worse |

"Not slower" means a median at most 3% higher. The number of clips stands beside each result. v2.13.0 isolates what a person gains; the same Engine isolates the encoder.

**Measured** on 28 December 2026 on 12 GitHub runners ([run](https://github.com/drakulavich/kesha-voice-kit/actions/runs/52163518059)). Times are medians through the released v2.13.0, the newest Engine there is, so both comparisons of the table are one:

| Processor | Runners | 10 s to `kesha serve`, ms | Faster | `kesha <file>`, 10 s, ms |
|---|---|---|---|---|
| Xeon 8573C, AMX | 1 | 1072 → 291 | 3.7 times | 2845 → 2728 |
| Xeon 8573C, VNNI, no AMX | 1 | 745 → 429 | 1.7 | 3423 → 3119 |
| EPYC 9V74, VNNI | 5 | 625–645 → 393–420 | 1.5–1.6 | 2870–3003 → 2653–2798 |
| EPYC 9V45, VNNI | 2 | 342 → 241, 573 → 256 | 1.4, 2.2 | 2065–2125 → 1950–2051 |
| EPYC 7763, no VNNI | 3 | 775–783 → 672–683 | 1.1–1.2 | 3739–3746 → 3627–3642 |

Texts, from Python on ONNX Runtime 1.32:

| Set | Processor | Clips | Word error rate | Change (95% interval) | Empty |
|---|---|---|---|---|---|
| `ru_ru` | VNNI, with and without AMX | 582 | 5.71% → 5.79% | +0.08 (−0.13 to 0.29) | 0 → 0 |
| `en_us` | VNNI, with and without AMX | 486 | 5.07% → 5.00% | −0.07 (−0.25 to 0.09) | 0 → 0 |
| `ru_ru` | no VNNI | 290 | 5.43% → 5.41% | −0.02 (−0.27 to 0.25) | 0 → 0 |
| `en_us` | no VNNI | 242 | 5.17% → 5.21% | +0.04 (−0.16 to 0.25) | 0 → 0 |

- **Every number meets its bar.** Russian clips with Ukrainian letters: 1 → 0 with VNNI, 0 → 0 without.
- **AMX** gave the same text as VNNI without AMX on all 198 clips that both read.
- **The 20 fixtures** changed in one word on each kind of processor. With VNNI `Шенгенская` lost its capital letter. Without VNNI `ентомологами` became the correct `энтомологами`. The lost capital is the one change for the worse.
- The rates cover part of FLEURS, so they do not compare with the 4.74% of the whole set.

**D5. A missed bar stops the change.** The numbers go to #1907 and the user decides. The next candidate is a full 8-bit signed copy that `kesha install` writes, with today's file kept for processors without VNNI. It needs a measurement and a spec of its own.

## Open Issues

- No machine of GitHub has AVX-VNNI without AVX-512, so row 5 rests on the bound in D1. #34035 reports the same slowdown of unsigned weights on an N100.
- Row 3 cannot be reproduced on demand. It rests on the upstream fix and its test on an affected machine.
- The 15% of the requirement catches a wrong transcript, not a small loss of accuracy; the FLEURS bar of D4 is for that. Today's encoder and the new one both score 7.8% on the ten Russian fixtures, once `<unk>` is dropped as the Engine does. The English fixtures have no reference texts in the repo, so they are only checked for an empty text.
