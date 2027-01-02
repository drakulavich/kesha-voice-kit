# Product positioning

**Kesha is the ears and the voice of an agent, and dictation for the person at the keyboard.** An agent gets a voice message, Kesha turns it into text on your machine and speaks the agent's reply. You talk into Raycast or Orca and get your words as text. It needs no API keys and uploads no audio.

## Who this is for

Two people, equally:

- **You run an agent**, such as Hermes Agent or Claude Code, and want it to hear and speak.
- **You dictate** through Raycast or Orca and want your words as text.

In exchange for keeping the audio local, you download the models yourself and give them disk space.

## Hear and speak

```bash
kesha install --tts en                                      # once: the engine, speech recognition, an English voice
kesha voice.ogg                                             # the transcript, on stdout
kesha say --format ogg-opus --out reply.ogg "On my way"     # a voice note for a messenger
```

Progress and errors go to stderr, so the agent reads only the transcript. Models download only when you run `kesha install` or `kesha init`.

## Connect an agent

- **Hermes Agent** runs `kesha` as its speech-to-text and text-to-speech command: [hermes.md](hermes.md).
- **An MCP client** starts `kesha mcp` and gets tools to transcribe audio, synthesize speech and list voices and languages: [mcp.md](mcp.md).
- **Any other agent** runs the commands above.

For faster transcription, leave `kesha serve` running. It keeps the speech models loaded for 5 minutes after the last request. On macOS and Linux, `kesha voice.ogg` then uses the loaded models when the server is free. Apps that speak OpenAI's transcription API can call the server directly: [serve.md](serve.md).

## Dictate

- **Raycast**, on Apple Silicon: the extension records the microphone and puts the transcript into the active field and on the clipboard. It transcribes with the model `kesha <file>` picks, so an installed GigaAM or Cohere applies to it: [raycast/README.md](../raycast/README.md).
- **Orca**, or another app that dictates through an OpenAI-compatible server, on macOS, Linux and Windows: leave `kesha serve` running and point the app at it. It picks among all the installed models. `kesha serve --install` starts it at every login on macOS and Linux; on Windows you start it yourself: [serve.md](serve.md).

## Tune what it hears and says

- `--json` and `--toon` add the detected language, the speech model that ran and any warnings. TOON takes fewer tokens than JSON.
- Parakeet covers 25 languages. `kesha install --gigaam` adds eleven more and better Russian; on Apple Silicon, `kesha install --cohere` adds Arabic, Chinese, Japanese, Korean and Vietnamese. Kesha picks among the installed models by the language it hears. `--asr` sets the model for one call and `KESHA_ASR` for all of them: [languages.md](languages.md#speech-to-text).
- `--itn` writes spelled-out English numbers as digits.
- Kokoro speaks English, Spanish, French, Italian and Portuguese, and GigaEdge speaks Russian. On Linux and Windows, pass `--lang` for any language but English and Russian: [tts.md](tts.md).

## Also in the package

- `kesha record` records the microphone to a WAV file on macOS. With `--live`, on Apple Silicon, it prints the transcript as you dictate.
- The OpenClaw plugin makes Kesha discoverable in OpenClaw, which transcribes incoming voice messages through a CLI model entry you configure: [openclaw.md](openclaw.md).
- `kesha stats`, `kesha logs` and `kesha support-bundle` are local diagnostics. Stats are off until you enable them, and by default logs are kept only when a command fails.
- The Nix flake builds the CLI and the engine from source.
- On Apple Silicon, Kokoro also has Hindi, Japanese and Chinese voices. The Hindi and Japanese ones read Latin letters only.

## Primary workflows

| Workflow | Status | Command surface |
|---|---|---|
| Transcribe a voice message to plain text | Stable | `kesha audio.ogg` |
| Transcribe to structured output for an agent | Stable | `kesha --json audio.ogg`, `kesha --toon audio.ogg`, `kesha --format transcript audio.ogg` |
| Detect likely audio/text language during transcription | Stable | `--verbose`, JSON/TOON language fields |
| Skip silence in long audio | Beta | `kesha --vad voice.ogg`, auto-on for long audio when VAD is installed |
| Synthesize supported languages locally | Beta | `kesha say "text"`, `kesha install --tts` |
| Integrate with OpenClaw as a local voice model | Stable integration surface, user-configured route | `docs/openclaw.md` |
| Integrate with Hermes Agent as local STT/TTS commands | Stable CLI surface, user-configured route | `docs/hermes.md` |
| Dictate into the active field from Raycast | Beta, Apple Silicon only | `raycast/` extension |
| Dictate in Orca through the local server | Beta | `kesha serve` |
| Install the CLI and the engine through Nix | `aarch64-darwin` and `x86_64-linux`; not a release gate | `docs/distribution.md#nix` |

## Non-goals

- Hosted SaaS transcription, dashboards, accounts, billing, or team management.
- Streaming phone-call transcription or real-time conversation infrastructure.
- Telling the speakers of a recording apart.
- Full SSML coverage. Kesha supports a practical subset for current TTS engines; unsupported tags should fail or warn clearly.
- Universal TTS across all 25 STT languages. TTS is intentionally scoped to its documented nine-language set.
- Model training, fine-tuning, or benchmark leadership on every dataset.
- Browser/mobile SDKs. The supported product surface is CLI-first, with thin integrations around it.

## Feature maturity

| Feature | Maturity | Notes |
|---|---|---|
| Core STT CLI | Stable | Main product path; stdout transcript, stderr progress/errors. |
| JSON / TOON / transcript output formats | Stable | Structured output for an agent to read. |
| Audio language detection | Stable | Picks the speech model, and gives metadata with `--verbose`. |
| VAD preprocessing | Beta | Useful for long or silence-heavy audio; short voice messages stay on the fast path. |
| Kokoro and GigaEdge TTS | Beta | Nine documented languages; requires `kesha install --tts`, so model cache and first-run cost are expected. |
| SSML subset | Preview | `<prosody rate>`, Russian stress markers, and IPA support are engine-specific. |
| Raycast extension | Beta | Dictation into the active field and on the clipboard; Apple Silicon only. |
| `kesha serve` | Beta | Dictation in Orca and other apps that call OpenAI's transcription endpoint; keeps the models loaded for `kesha <file>` too. |
| OpenClaw plugin | Stable integration surface | Discovery is packaged; actual audio route remains explicit user config. |
| Hermes Agent command provider | Stable CLI surface | Hermes owns the command-provider lifecycle; Kesha supplies the local STT/TTS commands. |
| Nix flake | Secondary | Builds the CLI and the engine from source; releases are tested against the Bun install. |

## Platform matrix

| Capability | macOS arm64 | macOS x64 | Linux x64 | Windows x64 | Nix path |
|---|---|---|---|---|---|
| STT | Supported, CoreML path | Not shipped | Supported, ONNX CPU path | Supported, ONNX CPU path | `aarch64-darwin`, `x86_64-linux` |
| STT: GigaAM | Supported | Not shipped | Supported | Supported | Supported where the flake builds |
| STT: Cohere | Supported | Not shipped | Not supported | Not supported | Not supported |
| Audio language detection | Supported | Not shipped | Supported | Supported | Supported where the flake builds |
| VAD | Supported with `kesha install --vad` | Not shipped | Supported with `kesha install --vad` | Supported with `kesha install --vad` | Supported where the engine path includes VAD assets |
| TTS: Kokoro (`en` `es` `fr` `it` `pt`) | Supported, FluidAudio/CoreML in release builds | Not shipped | Supported, ONNX path | Supported, ONNX path | Supported |
| TTS: Russian GigaEdge | Supported | Not shipped | Supported | Supported | Supported |
| TTS: Kokoro (`hi` `ja` `zh`) | Supported, darwin-arm64 only | Not shipped | Not supported | Not supported | Not supported |
| Raycast extension | Supported | Not shipped | Not applicable | Not applicable | Not applicable |
| OpenClaw integration | Supported through CLI route | Not shipped | Supported through CLI route | Supported through CLI route | Use the installed `kesha` command from the chosen path |
| Hermes Agent integration | Supported through command providers | Not shipped | Supported through command providers | Supported through command providers | Use the installed `kesha` command from the chosen path |
| MCP server | Supported | Not shipped | Supported | Supported | Use the installed `kesha` command from the chosen path |
| `kesha serve` | Supported | Not shipped | Supported | Supported, without `--install`, `kesha ps`, `kesha stop` and reuse by `kesha <file>` | Use the installed `kesha` command from the chosen path |

`macOS x64` means Intel Macs. Kesha does not currently publish a `darwin-x64` engine binary, so Intel Macs are intentionally marked as not shipped rather than implied to use the ONNX fallback.

`Windows x64` runs the same ONNX engine as Linux, with the Russian voice's text code vendored
under `rust/vendor/gigaedge-text/`.
CI runs a cold `kesha install --tts en` on `windows-latest`, synthesises an English
sentence with Kokoro and transcribes the result back.

Microphone capture is the one Linux/Windows gap that is not about Apple frameworks:
`kesha record` is macOS-only, so pass an existing audio file, or dictate in an app that records by itself and calls `kesha serve`.

## When to choose something else

Use a hosted transcription provider when you need managed uptime, centralized audit logs, team permissions, or no local model cache. Use a streaming ASR stack when partial transcripts during a live call matter more than keeping the audio local. Use a domain-specific ASR model when medical, legal, or noisy industrial audio quality is the primary requirement.
