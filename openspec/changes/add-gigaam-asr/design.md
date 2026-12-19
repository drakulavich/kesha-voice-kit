## Routing

```mermaid
flowchart TD
  A[transcribe] --> S{--asr}
  S -- parakeet / gigaam / cohere --> F[that model]
  S -- auto --> L{--lang given?}
  L -- yes --> G{which group?}
  L -- no, GigaAM or Cohere installed --> D[language detection, first 10 s]
  D --> G
  G -- "GigaAM's 12, installed, and from --lang or ≥ 0.5" --> M[GigaAM]
  G -- "Cohere's 5, installed, and from --lang or ≥ 0.8" --> K[Cohere]
  G -- anything else --> P[Parakeet]
```

**D1. The detected label only picks the group.** GigaAM's group is `ru be kk ky uz tg az ka hy ba tt tk`. A top label in the group at a confidence of 0.5 or more sends the file to GigaAM. Share of FLEURS test clips that get there ([run 50494624842](https://github.com/drakulavich/kesha-voice-kit/actions/runs/50494624842), the Engine's own `detect-lang`):

| Speech | at 0.8 | at 0.6 | **at 0.5** | at 0.4 |
|---|---|---|---|---|
| Russian | 53.6% | 84.9% | **98.3%** | 99.0% |
| Belarusian | 90.1% | 96.9% | **99.7%** | 99.9% |
| Kyrgyz | 55.3% | 78.9% | **90.2%** | 95.7% |
| Kazakh, Uzbek, Tajik, Azerbaijani, Georgian, Armenian | 95–100% | | **98–100%** | |
| Ukrainian (wrong model) | 0.13% | 0.27% | **0.80%** | 0.93% |
| Czech (wrong model) | 0% | 0.28% | **0.41%** | 0.55% |
| The other 22 Parakeet languages (wrong model) | 0% | 0% | **0.13% at most** | |

Cohere's 0.8 stays: its five languages were not measured here.

**D2. The hint is `auto` unless `--lang` is given.** Inside the group the label is unreliable: 37% of Russian clips are labelled Belarusian, and Kyrgyz has no label at all and comes out as Kazakh or Uzbek. `auto` is also the setting most of the accuracy numbers in #1762 were measured with.

**D3. `--lang ru` becomes the hint `ru-en`,** every other code goes as it is. `ru` alone was worse than `auto` on every podcast set; `ru-en` was the best of the three.

## The model

`GigaAmBackend` runs five files from `models/gigaam-multilingual-v2/`: the preprocessor (`gigaam_v4.onnx` of onnx-asr 0.13.0, 44 KB), encoder, `e2e` decoder and joint (int8), and the vocabulary. Differences from Parakeet: 64 mel features, a `language_vector` input (one-hot over 32 slots; a mix is the mean), a 40 ms encoder frame, and plain RNN-T greedy search with at most 3 tokens a frame and no durations. A word therefore ends one frame after its last token starts.

It is compiled into the portable Profile only. The maintainer wants Core ML on a Mac, so the ONNX files are never offered there. GigaAM and Cohere therefore never meet in one Engine yet; `route` still takes both groups, because the Core ML change will bring them together and the groups do not overlap. An optional model is a second speech Backend in the binary, as Cohere already is on a Mac.

**Data added:** 804 MB on disk when installed, nothing otherwise. Peak memory 1.7 GB against 2.7 GB for Parakeet fp32 on Linux; the int8 Parakeet of #1770 was not in that run.

**Time:** a file without `--lang` pays for one language detection before it. On an EPYC runner with 2 threads GigaAM took 0.74 s a Russian clip, Parakeet fp32 0.95 s.

## Long audio

The model takes at most 400 s at once (`max_audio_samples`). VAD windows are 10 s, so `--vad` and automatic VAD are safe. Everything else depends on the model:

| | Parakeet | GigaAM |
|---|---|---|
| Longest single pass; `--no-vad` is refused above it | 24 min | 400 s |
| Fixed window | 10 min | 5 min |

The single-pass ceiling becomes a property of the chosen model and is asked in all four places that start a whole-file pass:

- **`decide`:** GigaAM takes fixed windows from 400 s on without VAD, Parakeet from 24 min.
- **`--no-vad`:** above 24 min it is refused before anything runs, as today. Between 400 s and 24 min the model must be known first, so the refusal follows the language detection.
- **VAD heard no speech:** the whole-file retry becomes fixed windows above the ceiling.
- **Unknown length** (no duration in the header): the decoded sample count decides.

The retry after an empty transcript goes to VAD windows or stops, so it adds no path.

## Older CLIs and older Engines

The `asr` event names the model, and today's CLI takes any name but `parakeet` and `cohere` for a broken line and fails with `E_INTERNAL`. So the Engine picks GigaAM by itself only when the caller passes `--asr auto`. Today's CLI passes that flag only to an Engine with `transcribe.cohere`, which is a Mac one, so on Linux and Windows an older CLI keeps Parakeet with no new flag. The new CLI passes `--asr auto` and `--lang` to an Engine with either feature, and the gate of both flags in `describe` accepts either. The Core ML change has to solve this again for a Mac, where an older CLI does pass `--asr auto`.

The event's `cohere` field keeps its meaning. GigaAM's install state is in `describe` (`asr.models[].state`), where the CLI reads it for the warning's hint. An Engine without `transcribe.gigaam`, every Mac one included, is never sent `--asr gigaam`.

## Alternatives

- **Sum the probabilities of the whole group** instead of the top label. Slightly better for Kyrgyz, but it changes what `detect-lang` returns for a gain of a few percent on one language.
- **Keep 0.8.** Half of Russian would stay on Parakeet, and users would not know why.
- **GigaAM through ONNX Runtime on a Mac too.** The code is the same, but it would run on the CPU and be thrown away once the Core ML build lands, with a second 800 MB download for everyone who installed it.

## Open Issues

- FLEURS is read speech. How detection does on voice notes is not measured.
- FLEURS has no Tatar, Bashkir or Turkmen; neither accuracy nor routing is measured for them.
