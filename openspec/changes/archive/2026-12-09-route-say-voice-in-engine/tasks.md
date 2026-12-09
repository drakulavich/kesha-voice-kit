## 1. Engine

- [x] 1.1 `route_voice` in `rust/src/tts/voices.rs` with table tests for every row and column of the `tts-synthesis` routing table (darwin-x64 `hi` unmapped included), the Cyrillic fallback, the native-script override, and the two cases where the override fails and the Kokoro voice stays: `--lang ja` with `こんにちは世界` and no `ja-JP` AVSpeech voice gives `ja-jm_kumo`, and `--lang hi` with Devanagari text and an unreadable AVSpeech list gives `hi-hm_omega` (today's `tests/unit/say-routing.test.ts`)
- [x] 1.2 `say --voice auto` routes through `route_voice`; the `voice` event after a successful synthesis; `tts.voice_routing` in `describe`

## 2. CLI

- [x] 2.1 `kesha say` passes `--voice auto` to an Engine with `tts.voice_routing` and reads the `voice` event for `--verbose`
- [x] 2.2 MCP `synthesize_speech` does the same and reports the event's voice
- [x] 2.3 `src/voice-routing.ts` loses its tables, `pickVoiceForLang`, `nativeScriptOverride` and `mostlyCyrillicWords`; `tests/unit/voice-routing.test.ts` goes with them

## 3. Definition of Done

- [x] 3.1 `openspec validate route-say-voice-in-engine --strict` passes
- [x] 3.2 `grep -cE 'DARWIN_KOKORO_DEFAULTS|ONNX_KOKORO_DEFAULTS|RU_DARWIN_FALLBACK_VOICE' src/voice-routing.ts` prints 0
- [x] 3.3 `cd rust && cargo nextest run route_voice` passes in CI: every routing row on darwin-arm64, darwin-x64 and Linux
- [x] 3.4 `bun test tests/unit/say-cli.test.ts -t "one Engine process"` passes: a fake Engine that logs its argv sees exactly `say --voice auto …` for `kesha say "Привет"`, one Engine process besides the `describe` the CLI caches
- [x] 3.5 `bun test tests/unit/say-cli.test.ts -t "older Engine"` passes: a fake Engine whose `describe` lacks `tts.voice_routing` sees `say` with no `--voice` for `kesha say "Hola"`, and the run exits 0
- [x] 3.6 `bun test tests/unit/mcp -t "voice event"` passes: `synthesize_speech` reports the event's voice on an `auto` run, the caller's voice when it passed one, and fails with `E_ENGINE_PROTOCOL` when a capable Engine writes no event
- [x] 3.7 `bun run check:fast` and CI green
