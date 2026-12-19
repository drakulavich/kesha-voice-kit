## Routing

```mermaid
flowchart TD
  A[transcribe] --> S{--asr}
  S -- parakeet / gigaam / cohere --> F[that model]
  S -- auto --> L{--lang given?}
  L -- yes --> G{which group?}
  L -- no, GigaAM or Cohere installed --> D[language detection, first 10 s]
  D --> G
  G -- GigaAM's 12, installed --> M[GigaAM]
  G -- Cohere's 5, installed --> K[Cohere]
  G -- other, unsure, or not installed --> P[Parakeet]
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

It is compiled into every Profile, the darwin one included, since ONNX Runtime is already linked there for speech and VAD. This ends the rule of one speech Backend per binary for optional models only; Parakeet keeps exactly one.

**Data added:** 804 MB on disk when installed, nothing otherwise. Peak memory 1.7 GB against 2.7 GB for Parakeet fp32 on Linux; the int8 Parakeet of #1770 was not in that run.

**Time:** a file without `--lang` pays for one language detection before it. On an EPYC runner with 2 threads GigaAM took 0.74 s a Russian clip, Parakeet fp32 0.95 s.

## Long audio

The model takes at most 400 s at once (`max_audio_samples`). VAD windows are 10 s, so `--vad` and automatic VAD are safe. The two other paths depend on the model:

| | Parakeet | GigaAM |
|---|---|---|
| Longest single pass; `--no-vad` is refused above it | 24 min | 400 s |
| Fixed window when VAD is not installed | 10 min | 5 min |

## Event and older versions

The `asr` event names the model: `"model":"gigaam"`. Its `cohere` field stays and keeps its meaning; GigaAM's state is in `describe` (`asr.models[].state`), where the CLI reads it for the warning's hint. An Engine without `transcribe.gigaam` in `describe` gets no `--asr gigaam`: the CLI fails with `E_UNSUPPORTED_PLATFORM` and a hint to update the engine.

## Alternatives

- **Sum the probabilities of the whole group** instead of the top label. Slightly better for Kyrgyz, but it changes what `detect-lang` returns for a gain of a few percent on one language.
- **Keep 0.8.** Half of Russian would stay on Parakeet, and users would not know why.
- **GigaAM for Linux and Windows only.** The code is the same, and a Mac lacks the same 11 languages.

## Open Issues

- FLEURS is read speech. How detection does on voice notes is not measured.
- FLEURS has no Tatar, Bashkir or Turkmen; neither accuracy nor routing is measured for them.
