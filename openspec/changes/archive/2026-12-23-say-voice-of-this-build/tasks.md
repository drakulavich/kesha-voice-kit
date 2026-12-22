## 1. Code

- [x] 1.1 `say` is `sayRouted` without the voice id
- [x] 1.2 `route_voice`, `stated_voice` and the Han hint take the voices of the build

## 2. Definition of Done

- [x] 2.1 `tests/unit/synth.test.ts` pins the argv of `say` with a text, with `lang` and with `voice`
- [x] 2.2 `route_voice_covers_exactly_what_this_build_can_synthesise` compares the routed languages with the advertised ones, and is red on an Apple Silicon Mac with the portable profile before the change
- [x] 2.3 `bunx openspec validate --specs --strict` passes
