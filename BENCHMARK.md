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
