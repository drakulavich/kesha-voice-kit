## 1. The Engine

- [ ] 1.1 `ru` maps to `ru-giga-m01` on every platform; `route_voice` loses its `russian_installed` parameter and `RU_DARWIN_VOICE` goes
- [ ] 1.2 `rust/tests/tts_gigaedge.rs`: Russian on a machine without the model fails with `E_MODEL_MISSING` and the install command, on every platform

## 2. Texts

- [ ] 2.1 The MCP tool description, `docs/tts.md`, `docs/languages.md`, `docs/decision-log.md`, `SKILL.md`, the `tts-internals` skill, CHANGELOG

## 3. Definition of Done

What each check gives today is in brackets.

- [ ] 3.1 On a Mac, `KESHA_CACHE_DIR=$(mktemp -d) kesha-engine say --voice auto "Привет"` exits 1 with `E_MODEL_MISSING` and `run: kesha install --tts ru` (the release Engine speaks with Milena and exits 0; the `portable` build fails with `E_UNSUPPORTED_PLATFORM`)
- [ ] 3.2 A test asserts that code and that text, and goes red when the `ru` route is changed to a `macos-*` voice (no such test)
- [ ] 3.3 `grep -rn "RU_DARWIN_VOICE\|russian_installed" rust` finds nothing (6 lines)
- [ ] 3.4 `grep -rniE "Milena (on|stays|is the)|falls back to .Milena|, or Milena" SKILL.md docs src .claude openspec/specs rust/src` finds nothing (it finds the fallback in docs, skills, the MCP text and the specs)
- [ ] 3.5 `bunx openspec validate russian-needs-its-model --strict` passes, and the specs are synced and archived
