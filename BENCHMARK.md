# Benchmark: speech to text

Kesha against Whisper `large-v3-turbo` on public speech sets, one Mac, one script.

- **Measured:** 23 December 2026, Apple M5 Max, 128 GB, macOS 27.3, mains power.
- **Versions:** kesha 2.13.0-beta.2, mlx-whisper 0.4.3, openai-whisper 20250625.
- **Every number:** [`benchmark-results.json`](benchmark-results.json), with per-speaker WER and the weights used.

## Results

- **Spontaneous speech:** kesha makes fewer word errors than either Whisper, in Russian and English.
- **Read speech (FLEURS):** Whisper makes fewer errors than stock kesha; with GigaAM, kesha is ahead in Russian.
- **Speed:** stock kesha is 4 to 5 times faster than mlx-whisper with a fresh process per file, and 1.8 to 4.7 times faster with the model already loaded.
- **GigaAM costs speed:** on Russian it is about as fast as mlx-whisper once both models are loaded.

## Systems

| Name | What runs | Weights |
|---|---|---|
| kesha | stock install: Parakeet TDT v3 on Core ML | int8 encoder, fp16 decoder and joint |
| kesha, GigaAM | `kesha install --gigaam`: Russian and its language group go to GigaAM Multilingual v2 | int8 |
| mlx-whisper | `large-v3-turbo` on the GPU | fp16 |
| openai-whisper | `large-v3-turbo` on the CPU | fp32 |

Every system detects the language itself.

## Sets

| Set | Clips | What it is |
|---|---|---|
| FLEURS ru, en | 775, 647 | read sentences, test split |
| Spontaneous ru, en | 268, 398 | Common Voice Spontaneous Speech 6.0, test split |
| Spontaneous ru dev, en dev | 215, 583 | the same corpus, dev split |

## Word error rate

Lower is better.

| Set | kesha | kesha, GigaAM | mlx-whisper | openai-whisper |
|---|---|---|---|---|
| FLEURS ru | 5.59% | **3.16%** | 4.73% | 4.73% |
| FLEURS en | 5.70% | 5.70% | **5.08%** | 5.10% |
| Spontaneous ru | 10.25% | **6.93%** | 11.37% | 10.85% |
| Spontaneous en | **10.28%** | 10.29% | 12.74% | 15.19% |
| Spontaneous ru dev | 8.03% | **5.94%** | 10.57% | 10.63% |
| Spontaneous en dev | **9.44%** | 9.48% | 17.72% | 13.85% |

Over the clips whose reference has no digit, since numbers written as words are not converted:

| Set | kesha | kesha, GigaAM | mlx-whisper | openai-whisper |
|---|---|---|---|---|
| FLEURS ru | 4.53% | **2.15%** | 3.90% | 3.92% |
| FLEURS en | 5.00% | 5.00% | **4.67%** | 4.71% |
| Spontaneous ru | 10.25% | **6.92%** | 11.38% | 10.86% |
| Spontaneous en | **10.26%** | 10.27% | 12.75% | 15.20% |
| Spontaneous ru dev | 8.03% | **5.94%** | 10.57% | 10.63% |
| Spontaneous en dev | **9.41%** | 9.45% | 17.86% | 13.90% |

Clips with a dropped stretch, five or more reference words missing in a row. FLEURS has none.

| Set | kesha | kesha, GigaAM | mlx-whisper | openai-whisper |
|---|---|---|---|---|
| Spontaneous ru | 0 | 5 | 6 | 6 |
| Spontaneous en | 0 | 0 | 12 | 13 |
| Spontaneous ru dev | 0 | 4 | 7 | 6 |
| Spontaneous en dev | 0 | 0 | 9 | 7 |

No run failed or timed out. One clip of Spontaneous en dev came back empty from kesha, with and without GigaAM.

In Spontaneous en dev each Whisper has a speaker with a WER many times over 100%: the transcript holds far more words than were said.

## Speed

Real-time factor: seconds of compute per second of audio, so lower is faster. 0.01 is a minute of audio in 0.6 s.

A fresh process for every file, the way a command line runs (20 clips per set):

| Set | kesha | kesha, GigaAM | mlx-whisper | openai-whisper |
|---|---|---|---|---|
| FLEURS ru | **0.0254** | 0.0705 | 0.1219 | 0.6612 |
| FLEURS en | **0.0303** | 0.0435 | 0.1507 | 0.7669 |
| Spontaneous ru | **0.0229** | 0.0757 | 0.0931 | 0.5046 |
| Spontaneous en | **0.0197** | 0.0311 | 0.0827 | 0.4596 |

The model already loaded, kesha as `kesha serve` (100 clips per set, one at a time):

| Set | kesha | kesha, GigaAM | mlx-whisper | openai-whisper |
|---|---|---|---|---|
| FLEURS ru | **0.0050** | 0.0247 | 0.0222 | 0.3094 |
| FLEURS en | **0.0051** | 0.0110 | 0.0238 | 0.3540 |
| Spontaneous ru | **0.0075** | 0.0198 | 0.0194 | 0.2298 |
| Spontaneous en | **0.0084** | 0.0126 | 0.0150 | 0.2005 |

| | kesha | kesha, GigaAM | mlx-whisper | openai-whisper |
|---|---|---|---|---|
| Start to first transcript of a resident process | 0.22–0.29 s | 0.35–0.59 s | 1.27–1.38 s | 6.17–6.55 s |
| Peak memory of a fresh process | 0.12 GB | 2.30 GB | 1.85 GB | 6.76 GB |

Peak memory is the process's maximum resident set size. It may leave out memory that macOS holds for Core ML outside the process.

## Method

The rules were fixed before the run, in [#1830](https://github.com/drakulavich/kesha-voice-kit/issues/1830).

- **WER:** word errors over reference words for a whole set. Lowercase, `ё` as `е`, bracketed tags dropped, punctuation ignored. A failed run would count as an empty transcript.
- **Speed:** three rounds with the order of systems rotated; the value is the median of the round totals. `pmset -g therm` recorded no warning in any round.
- **Resident boundaries:** from the file on disk to its text. For kesha that includes the HTTP upload, and `kesha serve` always detects the language.
- **FLEURS:** [`google/fleurs`](https://huggingface.co/datasets/google/fleurs) at `70bb2e84b976b7e960aa89f1c648e09c59f894dd` (CC BY 4.0), reference `raw_transcription`.
- **Common Voice Spontaneous Speech 6.0:** [Mozilla Data Collective](https://mozilladatacollective.com/), reference `transcription`. Archive SHA-256: ru `d9c7e779f03c291bee5d5952d15d751dfa5c70230fae932a24b4ca91bab91f97`, en `460ec0177490ac0f1757289d08a9165ffe8faa96ff0458f82d8c33247fcaa643`. Its licence forbids re-hosting, so only totals and per-speaker numbers are published.

## Run it

On Apple Silicon, with both Whisper packages on `PATH`, two `KESHA_HOME` directories installed as `<work>/stock` and `<work>/gigaam` (the second with `--gigaam`), and the sets and both Whisper weights already downloaded:

```bash
bun scripts/benchmark.ts --work <work> --fleurs <dir> --sps-ru <dir> --sps-en <dir> --kesha <bin>
```

A full run took about six and a half hours on the M5 Max. Earlier measurements on other machines and sets are in the [decision log](docs/decision-log.md).
