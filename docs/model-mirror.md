# Air-gapped / corporate mirrors

Set `KESHA_MODEL_MIRROR` to redirect model downloads from `huggingface.co` to an internal mirror ([#121](https://github.com/drakulavich/kesha-voice-kit/issues/121)). The HF path hierarchy (`/<owner>/<repo>/resolve/<ref>/<file>`) is preserved, so any HTTP-readable mirror populated with `wget --mirror` or `rsync` works:

```bash
export KESHA_MODEL_MIRROR=https://models.corp.internal/kesha
kesha install        # HuggingFace-hosted models fetch from your mirror
kesha status         # confirms the active Mirror URL
```

Unset / empty falls back to `huggingface.co`. Kesha checks each model file it downloads against its pinned SHA-256, so the mirror must serve the same bytes as upstream. Every model file Kesha's downloader fetches comes from a copy under `drakulavich/` on Hugging Face ([#1740](https://github.com/drakulavich/kesha-voice-kit/issues/1740), [#1747](https://github.com/drakulavich/kesha-voice-kit/issues/1747)), so mirror those repos.

Only `huggingface.co` URLs are rewritten. These downloads keep their own hosts:

- the engine binary, from GitHub Releases;
- on darwin-arm64, the CoreML speech-to-text model, which FluidAudio fetches during the install warm-up, outside Kesha's downloader.

The CoreML model comes unpinned from `FluidInference/parakeet-tdt-0.6b-v3-coreml`, with no SHA-256 in Kesha: if that repo rewrites its history, macOS installs can break the way ONNX installs did in [#1740](https://github.com/drakulavich/kesha-voice-kit/issues/1740). This risk is accepted; mirroring it would need FluidAudio's download location to be settable ([#1747](https://github.com/drakulavich/kesha-voice-kit/issues/1747)).
