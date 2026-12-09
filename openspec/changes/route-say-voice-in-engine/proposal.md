## Why

The default TTS voice for each language is written down in three places that can drift apart: `DARWIN_KOKORO_DEFAULTS` and `ONNX_KOKORO_DEFAULTS` in `src/voice-routing.ts`, `default_voice_for_lang` in `rust/src/tts/voices.rs`, and the FluidAudio voice table in `rust/src/tts/fluid_kokoro.rs`. #769 was this drift: a language missing from the TS table fell back to English. Choosing a voice in the CLI also takes up to three Engine processes for one `kesha say`: `detect-text-lang`, `say --list-voices` (native-script `ja`/`hi` on macOS) and `say` itself.

## What Changes

- Voice routing moves into the Engine. With `--voice auto`, `kesha-engine say` picks the voice the way `resolveSayVoice` picks it today: `--lang`, else its own text-language detection at confidence 0.5 or more, else `ru` for mostly Cyrillic text, else the Default voice. Native-script `ja`/`hi` text on macOS goes to an installed AVSpeech voice, as now.
- After synthesis succeeds, the Engine writes one `voice` event to stderr naming the Voice id that spoke: `{"kind":"voice","voice":"ja-jm_kumo"}`. It writes it only for `--voice auto`, because an older CLI rejects event kinds it does not know.
- `describe` advertises `tts.voice_routing`.
- `kesha say` and the MCP `synthesize_speech` tool pass `--voice auto` (or the user's `--voice`) and `--lang`. They take the voice for `--verbose` and for the MCP reply from the `voice` event. One `kesha say` starts one Engine process besides the `describe` the CLI caches.
- `src/voice-routing.ts` keeps no voice table and no detection: the TS tables, `pickVoiceForLang`, `nativeScriptOverride` and `mostlyCyrillicWords` go. `DEFAULT_VOICE_ID` stays for the install warm-up (`src/engine-install.ts`).

## Non-goals

- Changing any default voice or the routing order. Every row of today's table resolves to the same voice.
- Routing for an Engine without `tts.voice_routing`, which only `kesha install --engine-version <older>` can give. That Engine speaks with its own default when `--voice` is absent, and the CLI keeps no copy of the table for it.
- Voice routing in the long-lived `say --stdin-loop` protocol. Its requests keep naming their voice.

## Capabilities

### Modified Capabilities

- `tts-synthesis`: Voice routing runs in the Engine; one Engine process per `kesha say` besides the `describe` the CLI caches.

## Impact

- Engine: `rust/src/tts/voices.rs` (routing table and `route_voice`), `rust/src/cli/say.rs` (`--voice auto`, the `voice` event), `rust/src/protocol/{events,describe}.rs`, `rust/src/text_lang`.
- CLI: `src/voice-routing.ts`, `src/cli/say.ts`, `src/synth.ts`, `src/mcp/tools.ts`, `src/engine.ts` (reads the `voice` event).
- Tests: `tests/unit/voice-routing.test.ts` moves to Rust table tests; `tests/unit/say-cli.test.ts` and the MCP tests read the event.
