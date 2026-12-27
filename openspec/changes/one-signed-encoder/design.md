## Examples

One 10 s recording with speech, `kesha <file>` on Linux x64:

| # | Processor | Today | After |
|---|---|---|---|
| 1 | AVX-512 VNNI, no AMX (Xeon 8370C) | text T, encoder 701 ms | a text no worse than T, whole request at least 1.2 times faster |
| 2 | AMX (Xeon 6975P-C) | text T, encoder 511–526 ms | as row 1 |
| 3 | AMX that loses its registers (onnxruntime#33247) | text T | a text no worse than T: ONNX Runtime 1.32 finds the fault and uses the VNNI kernel |
| 4 | no VNNI (EPYC 7763) | text T, encoder 731–738 ms | a text no worse than T, not slower |
| 5 | AVX-VNNI without AVX-512 (Intel N100) | text T | a text no worse than T; speed not measured |
| 6 | any, a silent recording | empty | empty |

| # | Install | After |
|---|---|---|
| 7 | `kesha install` over today's encoder | the hash differs, the new file replaces the old one |
| 8 | `kesha install --engine-version <older>` over the new encoder | the hash differs, that Engine's own file comes back |
| 9 | `kesha install` again | nothing is downloaded |

"No worse" is the bar in D4. The encoder times are for the unsigned file, from Python ([run](https://github.com/drakulavich/kesha-voice-kit/actions/runs/51793488659)).

## Data

| Option | Download | Disk | Work at each start |
|---|---|---|---|
| Today | 655 MB | 655 MB | none |
| **One 7-bit file** | 655 MB, once more on upgrade | 655 MB | none |
| Second published file | 1310 MB | 1310 MB | read the processor flags |
| Copy written by `kesha install` | 655 MB | 1310 MB | read the processor flags |
| Weights changed in memory | 655 MB | 655 MB | 0.6–1.2 s, peak 1965 MB instead of 1150 |

A 7-bit weight still takes one byte, so the new file should match today's size. This is expected, not measured.

## Decisions

**D1. One file for every processor.** Without VNNI, ONNX Runtime adds two products in 16 bits. The largest sum is 2 × 255 × 64 = 32 640, under the limit of 32 767. An earlier encoder with signed 7-bit `MatMul` weights gave no empty text on processors without VNNI and scored 4.70% on FLEURS `ru_ru`, against 4.74% for the unsigned recipe we ship (#1767). That file kept all its convolutions in fp32, so it does not prove this one.

**D2. Not before ONNX Runtime 1.32.** On some virtual machines with AMX, version 1.31 silently returns wrong numbers for signed weights. With one file there is no way to avoid that per machine, so #1909 lands first.

**D3. The export checks every weight.** ONNX Runtime can clip to the full 8-bit range. The recipe therefore fails unless every `MatMulInteger` weight is signed and between −64 and 64 and every `ConvInteger` weight is unsigned. The recipe goes in the model card, as the current one does.

**D4. What the measurement must show**, today's encoder against the new one on the same machine and the same Engine:

| What | Bar |
|---|---|
| Whole 10 s request to `kesha serve`, median, with VNNI | at least 1.2 times faster |
| The same without VNNI | not slower |
| `kesha <file>`, 10 s, model loaded from the disk cache | not slower, with or without VNNI |
| FLEURS `ru_ru` and `en_us`, word error rate, with and without VNNI | at most 0.2 points above today's encoder |
| Clips with an empty text, or with Ukrainian letters in Russian | no more than today |
| The 20 benchmark fixtures | every changed word read; none worse |

**D5. If a bar is missed.** When full 8-bit signed weights pass and 7-bit ones do not, this change is rewritten around the copy that `kesha install` writes, with today's file kept for processors without VNNI. When neither passes, #1907 is closed with the numbers.

## Open Issues

- No machine of GitHub has AVX-VNNI without AVX-512, so row 5 rests on the bound in D1. #34035 reports the same slowdown of unsigned weights on an N100.
- Row 3 cannot be reproduced on demand. It rests on the upstream fix and its test on an affected machine.
