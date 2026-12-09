## Where the voice is chosen

```mermaid
sequenceDiagram
  participant C as kesha say (CLI)
  participant E as kesha-engine
  Note over C,E: before
  C->>E: detect-text-lang
  C->>E: say --list-voices (ja/hi native script on macOS)
  C->>E: say --voice <picked> --lang <hint>
  Note over C,E: after
  C->>E: say --voice auto --lang <hint>
  E-->>C: stderr {"kind":"voice","voice":"<id>"}
```

The Engine already holds what routing depends on: the text-language detector (`text_lang::detect_text_language`), the AVSpeech voice list (`tts::avspeech::list_voices`) and the voice tables. Routing becomes one pure function, `route_voice(lang, confidence, text, platform, arch, avspeech_voices) -> Option<&str>`. It takes the architecture because `hi`, `ja` and `zh` map only on darwin-arm64, so darwin-x64 follows the Linux column for them, in `rust/src/tts/voices.rs`, with table tests that cover each row of the `tts-synthesis` Technical Note. `say` calls it only for `--voice auto`. A named voice and the hidden `--voice-file` / `--model` overrides behave as before.

## The `voice` event

When `say` succeeds with `--voice auto`, it writes one `voice` event to stderr before it exits, so a failed run's stderr is still one error event. The CLI reads it with the same stderr parser it uses for `asr`. An older CLI never passes `auto`, so it never sees the event.

## The CLI side

If `describe` lists `tts.voice_routing`, the CLI passes `--voice auto` when the user gave no `--voice`. If not, it passes no `--voice` at all and the Engine falls back to its own Default voice. `--lang` is still forwarded as is, since the Engine still uses it as the G2P language for a named voice. The MCP tool reports the voice the caller passed when it passed one. On an `auto` run it reports the voice from the event, and a capable Engine that exits 0 without writing the event is an `E_ENGINE_PROTOCOL` failure, so the reply never names a voice that did not speak (#942). Against an Engine without `tts.voice_routing` it reports `DEFAULT_VOICE_ID`, which is what that Engine speaks with when no `--voice` is passed.

## Open Issues

- Text-language detection exists only on macOS (`system_text_lang`). On Linux the Engine, like the CLI today, routes from `--lang` and the Cyrillic check only.
