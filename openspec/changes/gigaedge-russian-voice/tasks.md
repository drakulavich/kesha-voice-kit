## 1. Spike: does the text code build and run everywhere

- [x] 1.1 Vendor the text sources at the pinned commit with their license, the C interface and the model callback; compile with `cc` as C++20
- [x] 1.2 A Rust test prepares five reference sentences through the C interface, with the stress and homograph models run by `ort`, and gets the exact text audio.cpp's program prints
- [x] 1.3 That test passes in CI on macOS arm64, Linux x64 and Windows x64 (MSVC)
- [x] 1.4 Record on the pull request, for the text stage only: engine size before and after, peak memory, time to prepare one sentence. If 1.3 fails on any platform, stop and choose again

## 2. Voice

- [x] 2.1 Reference data from audio.cpp's program (release and checksum recorded) with zero noise: the prepared text at each stage (normalized, stressed, with pauses) and the audio, for the sentences of #1759 and the Russian scenarios of this change. The vendor's code is unchanged, so its rules are not tested again line by line
- [x] 2.2 The acoustic steps in Rust over `ort`; with zero noise, tests compare the text and the audio length with 2.1
- [x] 2.3 A one-time waveform comparison with the audio of 2.1 and the peak memory of the full voice, results on the pull request
- [x] 2.4 Voice ids, routing on macOS by what is installed, scripts Cyrillic and Latin
- [x] 2.5 SSML (`break`, `say-as`, `emphasis`, `prosody rate`, the `phoneme` warning), `--rate`, one loaded model per `--stdin-loop` session

## 3. Install

- [x] 3.1 Put the files in `drakulavich/gigaedge-tts-ru` (after the maintainer's word), four graphs with the third speaker row and the rest unchanged; pin them in the manifest and `model-plan.json`
- [x] 3.2 `download_tts` deletes `models/vosk-ru` before it downloads the Russian voice
- [x] 3.3 Install plan, status, doctor, voice inventory, MCP `modelId`

## 4. Remove Vosk

- [ ] 4.1 Delete `rust/src/tts/vosk.rs`, `rust/vendor/vosk-tts`, `ru/numbers.rs`, `ru/acronym.rs`, the `tts.ru_acronym_expansion` feature and their tests
- [ ] 4.2 CI cache, nightly and smoke tests use the new model (`KESHA_REQUIRE_GIGAEDGE_TESTS`)
- [ ] 4.3 `README.md`, `SKILL.md`, `NOTICES.md`, `SECURITY.md`, `docs/`, a `docs/decision-log.md` entry, and the spec notes, purposes and non-goals that name Vosk or promise additive installs outside the changed requirements

## 5. Definition of Done

What each command prints on 2026-12-19 is in brackets.

- [ ] 5.1 `npx openspec validate gigaedge-russian-voice --strict` passes, and the specs are synced and archived
- [ ] 5.2 `git grep -il vosk -- ':!openspec/changes' ':!CHANGELOG.md'` lists only the deletion of the old files, the rejected old names, their tests and specs, and `docs/decision-log.md` (112 files)
- [ ] 5.3 `ls rust/vendor/vosk-tts` fails (the directory exists)
- [ ] 5.4 `jq '[.gigaedgeRu[].sizeBytes] | add' model-plan.json` prints the size of the pinned files, at most 280,000,000 (fails, there is no such list)
- [ ] 5.5 The text and length tests against the reference data pass in CI on all three platforms, and changing one expected value turns them red
- [ ] 5.6 Waveforms against the reference audio: equal length and correlation of at least 0.999 on every line, shown on the pull request
- [ ] 5.7 With the built engine, both sentences of #1759 exit 0 with no warning (the second one fails with `E_SCRIPT_UNSUPPORTED`)
- [ ] 5.8 With Vosk files in a temporary `KESHA_CACHE_DIR`, `kesha install --tts ru` leaves no `models/vosk-ru` and `kesha say --list-voices` lists `ru-giga-f01` and `ru-giga-m01`
- [ ] 5.9 On a Mac, `kesha say "Привет"` reports `ru-giga-m01` with the model installed and Milena without it
- [ ] 5.10 The maintainer approves, by ear, an m4a of the sentences of #1759 spoken by the built engine, sent in the session
- [ ] 5.11 `just check` and CI green
