## 1. Engine

- [ ] 1.1 `route_voice` in `rust/src/tts/voices.rs` with table tests for every row of the `tts-synthesis` routing table, the Cyrillic fallback and the native-script override
- [ ] 1.2 `say --voice auto` routes through `route_voice`; the `voice` event after a successful synthesis; `tts.voice_routing` in `describe`

## 2. CLI

- [ ] 2.1 `kesha say` passes `--voice auto` to an Engine with `tts.voice_routing` and reads the `voice` event for `--verbose`
- [ ] 2.2 MCP `synthesize_speech` does the same and reports the event's voice
- [ ] 2.3 `src/voice-routing.ts` loses its tables, `pickVoiceForLang`, `nativeScriptOverride` and `mostlyCyrillicWords`; `tests/unit/voice-routing.test.ts` goes with them

## 3. Definition of Done

- [ ] 3.1 `openspec validate route-say-voice-in-engine --strict` passes
- [ ] 3.2 `grep -cE 'DARWIN_KOKORO_DEFAULTS|ONNX_KOKORO_DEFAULTS|RU_DARWIN_FALLBACK_VOICE' src/voice-routing.ts` prints 0
- [ ] 3.3 `cd rust && cargo nextest run route_voice` passes in CI: every routing row on darwin-arm64, darwin-x64 and Linux
- [ ] 3.4 `bun test tests/unit/say-cli.test.ts -t "one Engine process"` passes: a fake Engine that logs its argv sees exactly `say --voice auto …` for `kesha say "Привет"`
- [ ] 3.5 `bun test tests/unit/mcp -t "voice event"` passes: `synthesize_speech` reports the voice the Engine's `voice` event named
- [ ] 3.6 `bun run check:fast` and CI green
