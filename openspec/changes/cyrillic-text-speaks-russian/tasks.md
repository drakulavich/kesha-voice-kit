## 1. Engine

- [x] 1.1 `route_auto_voice` with no `--lang`: mostly Cyrillic text maps to `ru` at full confidence and skips `detect_text_language`
- [x] 1.2 Tests in `rust/src/tts/voices.rs` / `rust/src/cli/say.rs`: `Привет` and `Да` route to Milena on darwin and `ru-vosk-m02` on Linux without a detection call; Ukrainian with no `--lang` routes to `ru`; `--lang uk` with Cyrillic text still gets no voice; `Say привет to the new release notes` keeps detection

## 2. Docs

- [x] 2.1 The precedence line in docs/tts.md, docs/languages.md, README.md and `.claude/skills/tts-internals/SKILL.md` puts Cyrillic text before detection

## 3. Definition of Done

- [x] 3.1 `openspec validate cyrillic-text-speaks-russian --strict` passes
- [ ] 3.2 `cd rust && cargo nextest run --features tts -E 'test(route_auto_voice) + test(route_voice)'` passes, and the new tests go red with the Cyrillic check removed from `route_auto_voice`
- [ ] 3.3 On a Mac with the built Engine: `kesha say "Привет" > p.wav` and `kesha say "Да" > d.wav` exit 0, and `kesha say --verbose "Привет"` prints `Voice: macos-com.apple.voice.compact.ru-RU.Milena`
- [ ] 3.4 `bun run check:fast` and CI green
