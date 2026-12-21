# Benchmark Results

Three-way comparison: openai-whisper (OpenClaw default) vs faster-whisper vs Kesha Voice Kit.

**Whisper model:** `large-v3-turbo` — all engines auto-detect language, no hints provided.

## Apple M3 Pro, 36 GB RAM

**Date:** 2026-04-16
**Kesha backend:** CoreML (Apple Neural Engine)

### Russian (10 voice messages, 3-10s each, totals only)

| # | File | openai-whisper | faster-whisper | Kesha CoreML | Transcript (Whisper) | Transcript (Kesha) |
|---|---|---|---|---|---|---|
| **Total** | | **54.1s** | **106.2s** | **3.6s** | | |

**Kesha CoreML is ~15x faster than openai-whisper, ~29.5x faster than faster-whisper.**

### English (10 TTS-generated clips, ~4-5s each)

| # | File | openai-whisper | faster-whisper | Kesha CoreML | Transcript (Whisper) | Transcript (Kesha) |
|---|---|---|---|---|---|---|
| 1 | 01-check-email.ogg | 5.1s | 10.4s | 0.5s | Please check your email and get back to me as soon as possible about the deployment. | Please check your email and get back to me as soon as possible about the deployment. |
| 2 | 02-meeting-rescheduled.ogg | 4.9s | 10.1s | 0.4s | The meeting has been rescheduled to next Tuesday at 3 p.m. in the main conference room. | The meeting has been rescheduled to next Tuesday at 3 p.m. in the main conference room. |
| 3 | 03-review-pull-request.ogg | 5.0s | 10.2s | 0.3s | I need you to review the pull request before we can merge it into the main branch. | I need you to review the pull request before we can merge it into the main branch. |
| 4 | 04-deploy-staging.ogg | 4.7s | 9.9s | 0.3s | Can you deploy the latest changes to the staging environment and run the smoke tests? | Can you deploy the latest changes to the staging environment and run the smoke tests? |
| 5 | 05-database-migration.ogg | 4.7s | 10.1s | 0.3s | The database migration completed successfully but we need to verify the data integrity. | The database migration completed successfully but we need to verify the data integrity. |
| 6 | 06-code-review-session.ogg | 4.9s | 10.3s | 0.4s | We should schedule a code review session for the new authentication module next week. | We should schedule a code review session for the new authentication module next week. |
| 7 | 07-run-test-suite.ogg | 4.7s | 10.1s | 0.3s | Please run the test suite before pushing your changes to the remote repository. | Please run the test suite before pushing your changes to the remote repository. |
| 8 | 08-update-documentation.ogg | 5.0s | 10.8s | 0.3s | Could you update the documentation to reflect the changes we made to the API endpoints? | Could you update the documentation to reflect the changes we made to the API endpoints? |
| 9 | 09-refactor-notifications.ogg | 5.0s | 10.1s | 0.3s | I think we need to refactor the notification system before adding any new features to it. | I think we need to refactor the notification system before adding any new features to it. |
| 10 | 10-load-balancer-config.ogg | 5.3s | 13.5s | 0.3s | The load balancer configuration needs to be updated to handle the increased traffic from the new region. | The load balancer configuration needs to be updated to handle the increased traffic from the new region. |
| **Total** | | **49.3s** | **105.5s** | **3.4s** | | |

**Kesha CoreML is ~14.5x faster than openai-whisper, ~31x faster than faster-whisper.**

---

## Apple M2, 16 GB RAM

**Date:** 2026-04-14
**Kesha backend:** ONNX (CPU) + CoreML (Apple Neural Engine)

### Russian (10 voice messages, 3-10s each, totals only)

| # | File | openai-whisper | faster-whisper | Kesha ONNX | Kesha CoreML | Transcript (Whisper) | Transcript (Kesha) |
|---|---|---|---|---|---|---|---|
| **Total** | | **59.3s** | **120.3s** | **25.6s** | **3.2s** | | |

**Kesha CoreML is ~18.5x faster than openai-whisper, ~37.6x faster than faster-whisper.**
Kesha ONNX is ~2.3x faster than openai-whisper even on the M2's CPU.

### English (10 TTS-generated clips, ~4-5s each)

| # | File | openai-whisper | faster-whisper | Kesha ONNX | Kesha CoreML | Transcript (Whisper) | Transcript (Kesha) |
|---|---|---|---|---|---|---|---|
| 1 | 01-check-email.ogg | 6.0s | 11.9s | 8.6s | 0.6s | Please check your email and get back to me as soon as possible about the deployment. | Please check your email and get back to me as soon as possible about the deployment. |
| 2 | 02-meeting-rescheduled.ogg | 6.2s | 12.3s | 1.9s | 0.3s | The meeting has been rescheduled to next Tuesday at 3 p.m. in the main conference room. | The meeting has been rescheduled to next Tuesday at 3 PM in the main conference room. |
| 3 | 03-review-pull-request.ogg | 6.3s | 12.3s | 1.8s | 0.3s | I need you to review the pull request before we can merge it into the main branch. | I need you to review the pull request before we can merge it into the main branch. |
| 4 | 04-deploy-staging.ogg | 6.3s | 12.8s | 1.9s | 0.3s | Can you deploy the latest changes to the staging environment and run the smoke tests? | Can you deploy the latest changes to the staging environment and run the smoke tests? |
| 5 | 05-database-migration.ogg | 6.3s | 12.7s | 1.9s | 0.3s | The database migration completed successfully but we need to verify the data integrity. | The database migration completed successfully but we need to verify the data integrity. |
| 6 | 06-code-review-session.ogg | 6.3s | 12.6s | 1.9s | 0.3s | We should schedule a code review session for the new authentication module next week. | We should schedule a code review session for the new authentication module next week. |
| 7 | 07-run-test-suite.ogg | 6.3s | 12.6s | 1.8s | 0.3s | Please run the test suite before pushing your changes to the remote repository. | Please run the test suite before pushing your changes to the remote repository. |
| 8 | 08-update-documentation.ogg | 6.4s | 12.6s | 1.9s | 0.3s | Could you update the documentation to reflect the changes we made to the API endpoints? | Could you update the documentation to reflect the changes we made to the API endpoints? |
| 9 | 09-refactor-notifications.ogg | 6.4s | 12.7s | 1.8s | 0.3s | I think we need to refactor the notification system before adding any new features to it. | I think we need to refactor the notification system before adding any new features to it. |
| 10 | 10-load-balancer-config.ogg | 6.4s | 12.9s | 1.9s | 0.3s | The load balancer configuration needs to be updated to handle the increased traffic from the new region. | The Load Balancer configuration needs to be updated to handle the increased traffic from the new region. |
| **Total** | | **62.9s** | **125.4s** | **25.4s** | **3.3s** | | |

**Kesha CoreML is ~19.1x faster than openai-whisper, ~38x faster than faster-whisper.**
Kesha ONNX is ~2.5x faster than openai-whisper even on the M2's CPU.

## Linux x64, GitHub-hosted `ubuntu-latest` runner

**Date:** 2026-10-05
**CPU:** AMD EPYC 9V45, 15 GiB RAM
**Kesha:** 2.1.0 from npm, ONNX on CPU; Whisper models run on the same CPU in FP32 (openai-whisper) and int8 (faster-whisper)
**Run:** [37337994791](https://github.com/drakulavich/kesha-voice-kit/actions/runs/37337994791)
**Python:** 3.12; faster-whisper 1.2.1 with PyAV pinned to 15.1.0 ([#1421](https://github.com/drakulavich/kesha-voice-kit/issues/1421)); openai-whisper as pip resolved it on 2026-10-05

### Russian (10 voice messages, totals only)

| # | File | openai-whisper | faster-whisper | Kesha ONNX | Transcript (Kesha) |
|---|---|---|---|---|---|
| **Total** | | **216.7s** | **52.4s** | **22.3s** | |

**Speedup:** Kesha ONNX is ~9.7x faster than openai-whisper, ~2.3x faster than faster-whisper

### English (10 files)

| # | File | openai-whisper | faster-whisper | Kesha ONNX | Transcript (Kesha) |
|---|---|---|---|---|---|
| 1 | 01-check-email.ogg | 21.3s | 5.2s | 1.7s | Please check your email and get back to me as soon as possib... |
| 2 | 02-meeting-rescheduled.ogg | 21.3s | 5.2s | 1.7s | The meeting has been rescheduled to next Tuesday at 3 PM in ... |
| 3 | 03-review-pull-request.ogg | 21.1s | 5.2s | 1.9s | I need you to review the pull request before we can merge it... |
| 4 | 04-deploy-staging.ogg | 21.2s | 5.1s | 1.7s | Can you deploy the latest changes to the staging environment... |
| 5 | 05-database-migration.ogg | 21.1s | 5.2s | 1.8s | The database migration completed successfully but we need to... |
| 6 | 06-code-review-session.ogg | 21.1s | 5.1s | 1.9s | We should schedule a code review session for the new authent... |
| 7 | 07-run-test-suite.ogg | 21.2s | 5.1s | 1.9s | Please run the test suite before pushing your changes to the... |
| 8 | 08-update-documentation.ogg | 21.2s | 5.1s | 1.8s | Could you update the documentation to reflect the changes we... |
| 9 | 09-refactor-notifications.ogg | 21.2s | 5.2s | 1.7s | I think we need to refactor the notification system before a... |
| 10 | 10-load-balancer-config.ogg | 21.4s | 5.2s | 2s | The Load Balancer configuration needs to be updated to handl... |
| **Total** | | **212.1s** | **51.6s** | **18.1s** | |

**Speedup:** Kesha ONNX is ~11.7x faster than openai-whisper, ~2.9x faster than faster-whisper

The first Kesha file includes model warm-up.

---

## Summary

### M3 Pro (CoreML)

```
openai-whisper (large-v3-turbo):  54.1s  ██████████████████████████████████████████████████████████
faster-whisper (large-v3-turbo): 106.2s  ████████████████████████████████████████████████████████████████████████████████████████████████████████████████
Kesha CoreML (ANE):                3.6s  ████
```

| Engine | Russian (10 files) | English (10 files) | vs openai-whisper |
|---|---|---|---|
| openai-whisper (large-v3-turbo) | 54.1s | 49.3s | baseline |
| faster-whisper (large-v3-turbo, int8) | 106.2s | 105.5s | 2x slower |
| **Kesha CoreML** (Apple Neural Engine) | **3.6s** | **3.4s** | **~15x faster** |

### M2 (ONNX + CoreML)

```
openai-whisper (large-v3-turbo):  59.3s  ██████████████████████████████████████████████████████████████
faster-whisper (large-v3-turbo): 120.3s  ████████████████████████████████████████████████████████████████████████████████████████████████████████████████████████████
Kesha ONNX (CPU):                 25.6s  ██████████████████████████
Kesha CoreML (ANE):                3.2s  ███
```

| Engine | Russian (10 files) | English (10 files) | vs openai-whisper |
|---|---|---|---|
| openai-whisper (large-v3-turbo) | 59.3s | 62.9s | baseline |
| faster-whisper (large-v3-turbo, int8) | 120.3s | 125.4s | 2x slower |
| **Kesha ONNX** (CPU) | **25.6s** | **25.4s** | **~2.5x faster** |
| **Kesha CoreML** (Apple Neural Engine) | **3.2s** | **3.3s** | **~19x faster** |

## Notes

- **openai-whisper** is the default transcription engine in [OpenClaw](https://github.com/openclaw/openclaw). Kesha Voice Kit is a drop-in replacement that's 19x faster on Apple Silicon.
- **faster-whisper** with `large-v3-turbo` + `int8` is actually slower than openai-whisper on this hardware — likely due to CTranslate2 overhead with the turbo model architecture.
- **Kesha ONNX** uses the Rust engine (`kesha-engine`) with ONNX Runtime on CPU. First file is slower due to model warmup.
- **Kesha CoreML** uses FluidAudio on Apple Neural Engine. Sub-second transcription for most voice messages.
- All engines auto-detect language — no language hints provided.
- English fixtures are TTS-generated (macOS Samantha voice). The Russian totals come from ten voice messages that were in the repository until December 2026; the Russian fixtures are now ten clips of FLEURS, so a new run does not compare with these totals.

### Quality observations

The `Transcript (Whisper)` column runs `openai-whisper large-v3-turbo` against the same fixtures (deterministic, so both M3 Pro and M2 tables show identical whisper output). Head-to-head against Kesha CoreML:

- **English (TTS-generated):** transcripts are effectively identical, only trivial differences like `3 p.m.` vs `3 PM`. Both engines nail clean studio audio.

Both engines preserve enough signal for downstream agents to act on the content — which is what Kesha is optimized for. The ~15–19× speed advantage is the headline; quality is within the same band on the tasks Kesha targets (voice-message transcription where latency + local-first matter).

## Russian accuracy on FLEURS (ONNX, Linux x64)

Measured in GitHub Actions on `ubuntu-latest` with a source-built portable engine, ONNX fp32, December 2026 ([#1705](https://github.com/drakulavich/kesha-voice-kit/issues/1705)). Sets: FLEURS `ru_ru` test (775 clips, 15 098 reference words) and the ten English fixtures above. WER is word-level after lowercasing, `ё` → `е` and stripping everything but letters and digits.

### Decoder: beam search against greedy (Parakeet TDT v3)

| Set | Beam search, width 4 | Greedy, as NeMo and onnx-asr |
| --- | --- | --- |
| fleurs-ru | 6.8% | **5.5%** |
| fixtures-en | 1.3% | **0.0%** |

The beam scored hypotheses by raw logits and advanced the decoder state on blanks; greedy decoding replaced it ([#1741](https://github.com/drakulavich/kesha-voice-kit/issues/1741)). Runs: [beam](https://github.com/drakulavich/kesha-voice-kit/actions/runs/50256659591), [greedy](https://github.com/drakulavich/kesha-voice-kit/actions/runs/50270468327).

### `<unk>` in transcripts

Fluid Speech Pro writes `<unk>` where a reference has a quote mark: 290 times on FLEURS ru against once for Parakeet v3. Counted as words they took Pro's FLEURS WER from 4.7% to 6.6%. Transcripts now drop `<unk>` ([#1742](https://github.com/drakulavich/kesha-voice-kit/issues/1742)).

### Three models on the fixed decoder

| Set | Parakeet TDT v3 | Fluid Speech Pro | Parakeet TDT Ultra |
| --- | --- | --- | --- |
| fleurs-ru | 5.5% | 4.7% | **4.6%** |
| fixtures-en | 0.0% | 0.0% | 1.3% |
| Ukrainian letters `і ї є ґ`, fleurs-ru | 1 | 15 | 0 |
| s/clip, fleurs-ru | 4.43 | 4.69 | **4.02** |

Weights: Pro `FluidVoice-Labs/fluid-speech-pro-onnx@fa588e9`, Ultra `Masterx/parakeet-tdt-0.6b-ultra-onnx@99b09f0`; both use Parakeet v3's `vocab.txt` and preprocessor. Ultra's English 1.3% is one normalisation (`3 p.m.` → `3 pm`). The switch rule of [#1705](https://github.com/drakulavich/kesha-voice-kit/issues/1705): a model replaces Parakeet v3 when, on the engine it ships on, its FLEURS ru WER is at least 10% lower, it adds no Ukrainian letters on FLEURS, and a pass over the clips where the two differ finds no class of error Parakeet does not make. Ultra passes on ONNX (−16.8%, 0 letters against 1) and is the ONNX default; Pro adds 15 Ukrainian letters. [Run](https://github.com/drakulavich/kesha-voice-kit/actions/runs/50296561752).

### The int8 encoder (Parakeet TDT Ultra)

FLEURS `ru_ru` (775 clips) and `en_us` (647 clips), 2 threads, same runners for both encoders ([#1767](https://github.com/drakulavich/kesha-voice-kit/issues/1767), [run](https://github.com/drakulavich/kesha-voice-kit/actions/runs/50474458494)):

| | fp32 | int8 |
| --- | --- | --- |
| Model size | 2.55 GB | **0.73 GB** |
| WER, fleurs-ru | **4.59%** | 4.74% |
| WER, fleurs-en | **4.84%** | 4.92% |
| Clips with Ukrainian letters, fleurs-ru | 0 | 1 |
| s/clip, fleurs-ru | 3.67 | **2.52** |
| Peak memory, fleurs-ru | 2552 MB | **1118 MB** |

On CPUs without VNNI ([run](https://github.com/drakulavich/kesha-voice-kit/actions/runs/50478233387), 273 Russian clips) the int8 encoder scores 5.38% against 5.27%, with no empty transcripts. kesha ships the int8 encoder.

### macOS: the CoreML encoder build (Parakeet TDT v3)

Same sets through kesha's CoreML path (FluidAudio 0.18.7) on an Apple Silicon Mac, only the v3 encoder build changed:

| Set | ONNX fp32 (above) | CoreML, 6-bit `Encoder.mlmodelc` | CoreML, int8 `Encoder_v2.mlmodelc` |
| --- | --- | --- | --- |
| fleurs-ru | 5.5% | 6.1% | **5.5%** |
| Ukrainian letters, fleurs-ru | 1 | 0 | 1 |
| s/clip, fleurs-ru | — | 0.34 | 0.35 |

The int8 build reproduces the ONNX numbers on every set; the 6-bit build drifts both ways and costs 0.6 points on FLEURS. Clips longer than the 15 s CoreML window are not the cause: the 6-bit gap is already there on clips that fit one window (5.8% against 5.3%). kesha loads the int8 build ([#1705](https://github.com/drakulavich/kesha-voice-kit/issues/1705#issuecomment-7844010901)).

## Russian accuracy on spontaneous speech (CoreML, macOS)

Common Voice Spontaneous Speech 6.0, Russian: the 483 clips with a split (268 `test`, 215 `dev`, 19 speakers), people answering a prompt in their own words. Run on an Apple M5 Max through kesha's CoreML path, one engine build, December 2026 ([#1765](https://github.com/drakulavich/kesha-voice-kit/issues/1765#issuecomment-7916890333)). WER is scored as above, after dropping bracketed tags such as `[dramatic pause]` from the references. The licence forbids re-hosting the set, so no clip or transcript is in the repository.

| | GigaAM | Parakeet v3, int8 | Parakeet Ultra |
| --- | --- | --- | --- |
| WER, 483 clips | **6.54%** | 9.41% | 9.25% |
| WER, 268 `test` clips | **6.93%** | 10.25% | 9.77% |
| WER, clips ≤ 15 s / > 15 s | **5.90%** / **6.64%** | 8.00% / 9.65% | 8.44% / 9.39% |
| Speakers where Ultra beats v3 int8 | | | 6 of 19 |
| Clips with 5+ reference words deleted in a row | 9 | **0** | 1 |

Macs stay on Parakeet v3 int8. The switch rule fixed before the run asked Ultra to beat v3 int8 for more than half of the speakers, with no more empty transcripts (none for any model) and no more dropped stretches. Ultra fails the speaker count and the dropped stretches. With the optional `kesha install --gigaam` download, Russian keeps routing to GigaAM, the most accurate of the three here; see the [routing rules and exceptions](docs/languages.md#russian-and-eleven-more-languages). Its dropped stretches, 8 of them on clips over 15 s, are [#1828](https://github.com/drakulavich/kesha-voice-kit/issues/1828).

## G2P backend (TTS)

| | espeak-ng (≤ v1.3.0) | CharsiuG2P ByT5-tiny (v1.4.0–v1.4.x) | v1.5.0 |
|---|---|---|---|
| English G2P | espeak subprocess | misaki-rs (embedded, post-#207) | misaki-rs (embedded) |
| Russian G2P | espeak subprocess | espeak subprocess (post-#210) | the voice model's own (vendored C++, ONNX stress models) |
| Linux runtime dep | `libespeak-ng1` (apt) | `libespeak-ng1` (apt, ru only) | none |
| macOS runtime dep | `espeak-ng` (brew) | `espeak-ng` (brew, ru only) | none |
| TTS install size | ~150 MB | ~490 MB | ~990 MB |

The "no system deps" brand promise is restored as of v1.5.0 — `kesha install --tts` is the only step. The espeak-ng subprocess fallback was retired in [#214](https://github.com/drakulavich/kesha-voice-kit/pull/214), which also dropped CharsiuG2P (ByT5-tiny ONNX) as it had no callers left. The English + Russian pipeline (misaki-rs + the Russian voice's own text code) is in-process; no subprocesses, no separate G2P install, no per-call session-load overhead. CharsiuG2P returned in [#509](https://github.com/drakulavich/kesha-voice-kit/pull/509) for `es`/`fr`/`it`/`pt` on ONNX builds — a downloaded ~100 MB model pack pulled in by `kesha install --tts <langs>`, not a system dependency, and English/Russian never touch it.

Out-of-vocabulary English words letter-spell via misaki's grapheme-rule fallback, which is good enough for ASR transcripts but occasionally awkward for proper nouns. Two ergonomic overrides:
- `<phoneme alphabet="ipa" ph="...">` (v1.4.1+, [#193](https://github.com/drakulavich/kesha-voice-kit/issues/193)) — bypass G2P, feed IPA directly to Kokoro.
- `IPA_LEXICON` (v1.10.0+, [#244](https://github.com/drakulavich/kesha-voice-kit/issues/244)) — case-sensitive token → IPA map for industry-pronunciation acronyms and mixed-case proper nouns. See [docs/tts.md#english-acronym-auto-expansion](docs/tts.md#english-acronym-auto-expansion).

## Output size: `--json` vs `--toon` (#138)

TOON is a compact, LLM-token-efficient encoding of the same data as `--json`. Size savings depend on how uniform the output array is.

| Output shape | Mode | Bytes | vs JSON |
|---|---|---|---|
| Plain 3-file batch (flat: `{file, text, lang}`) | `--json` | 252 | baseline |
| Plain 3-file batch | `--toon` (tabular form) | **117** | **−54%** |
| Full 3-file batch with nested `audioLanguage` + `textLanguage` | `--json` | 1261 | baseline |
| Full 3-file batch | `--toon` (block form) | **1077** | **−15%** |

Observations:

- **Flat uniform arrays compact the most** — TOON emits the field list exactly once as a schema header, then one row per object. Byte ratio ≈ token ratio for common LLM tokenizers.
- **Nested objects fall back to block form** — still smaller than JSON (no braces, no repeated key quotation), but the tabular multiplier doesn't apply.
- The savings are additive for longer batches because the schema header cost is amortized.
- Lossless: `JSON.parse(formatJsonOutput(x))` and `decode(formatToonOutput(x))` both return the same `TranscribeResult[]`.

When to use which:
- `--json` — anything that consumes JSON downstream (scripts, jq pipelines, webhooks).
- `--toon` — feeding multi-file results directly into an LLM (OpenClaw agents, custom pipelines, voice-message handlers) where token cost matters.
