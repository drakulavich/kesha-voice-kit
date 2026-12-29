## Examples

One 10 s recording with speech on Linux x64, read by Parakeet. The flags the processor reports decide the row, never its name.

| Machine | Result |
|---|---|
| VNNI, no AMX | the text is no worse; `kesha serve` answers at least 1.2 times faster |
| AMX | the text is no worse |
| no VNNI | the text is no worse |
| any, `kesha install` over today's encoder | the hash differs, the new file replaces the old one |

## Decisions

**D1. One file for every processor.** Without VNNI, ONNX Runtime adds two products in 16 bits. With 7-bit weights the largest sum is 2 × 255 × 64 = 32 640, under the limit of 32 767. A weight still takes one byte, so the file keeps its 655 MB. A second file for processors with VNNI would double the disk to 1310 MB; changing the weights in memory costs 0.6–1.2 s at each start and a peak of 1965 MB instead of 1150.

**D2. Not before ONNX Runtime 1.32.** On some virtual machines with AMX, version 1.31 silently returns wrong numbers for signed weights ([onnxruntime#33247](https://github.com/microsoft/onnxruntime/issues/33247)). With one file there is no way to avoid that per machine, so #1909 lands first.

**D3. The export checks every weight.** ONNX Runtime can clip to the full 8-bit range. The recipe therefore fails unless every `MatMulInteger` weight is signed and between −64 and 64 and every `ConvInteger` weight is unsigned. The recipe goes in the model card, as the current one does.

**D4. Measured before the code.** On 28 December 2026, on 12 GitHub runners, today's encoder and the new one in turn on each. "Not slower" is a median at most 3% higher. [Every table](https://github.com/drakulavich/kesha-voice-kit/issues/1907#issuecomment-8148068977) is in #1907.

| What | Bar | Result |
|---|---|---|
| 10 s request to `kesha serve`, VNNI | at least 1.2 times faster | 1.4 to 3.7 |
| The same, no VNNI | not slower | about 1.15 times faster |
| `kesha <file>`, 10 s | not slower | 3 to 10% faster |
| Word error rate on FLEURS `ru_ru` and `en_us`, with and without VNNI | each at most 0.2 points higher | −0.07 to +0.08 |
| Clips with an empty text | no more | none |
| Russian clips with Ukrainian letters | no more | 1 → 0 with VNNI, none without |
| The 20 benchmark fixtures | no word worse | one capital letter lost with VNNI: `Шенгенская` → `шенгенская` |

The user accepted the lost capital on 28 December 2026.

The [acceptance run](https://github.com/drakulavich/kesha-voice-kit/issues/1907#issuecomment-8178581008) of 29 December, through the Engine, also changed `станет` → `останется` and `энтомологами` → `ентомологами` on machines without VNNI and on Windows. The user accepted both.

## Risks

- Two kinds of processor were not measured, since GitHub has none on demand: AVX-VNNI without AVX-512 (Intel N100) rests on the bound in D1, and AMX that loses its registers rests on the fix in ONNX Runtime 1.32.
- The 15% of the requirement catches a wrong transcript, not a small loss of accuracy; the FLEURS bar of D4 was for that.
