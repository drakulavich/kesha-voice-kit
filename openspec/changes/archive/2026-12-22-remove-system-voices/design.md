## Data

Nothing is added. On disk an install loses `say-avspeech` (82,560 bytes) and `say-avspeech.signed-sha256` (130 bytes). A release and its manifest lose one asset, and the Engine pin of a published CLI one hash. The describe document loses two Error codes. Voice ids are never stored.

## Decisions

**D1. `--voice macos-*` is `E_VOICE_UNKNOWN` with its own text.** `macOS system voices were removed in 2.13.0 (got '<id>'). run: kesha say --list-voices`, exit 1, on every platform. It takes the place of the two arms `resolve_voice` has for the prefix today, so no code is added.
Rejected: the general error, `language 'macos' not supported (use 'en-*', …)`, which reads like a typo in a script that worked yesterday. Rejected: `E_UNSUPPORTED_PLATFORM`, today's answer off macOS, which says another machine would help.

**D2. Native script goes to the voice of its language, and the script gate refuses it.** `route_voice` maps `hi` and `ja` as it does every language, so the refusal is the one `--voice hi-hm_omega` gives today, `E_SCRIPT_UNSUPPORTED`, exit 4. Off darwin-arm64, where the two languages have no voice, the text goes to the Default voice and the same gate refuses it, once that voice's model is found. Three things in the gate change:
- Its hint offers "install a voice that speaks it" when Kesha has none, which nothing can satisfy without system voices. It becomes `Transliterate the text into <script> script; no Kesha voice speaks it as written.`
- It refuses when one script has more than half of the letters. Japanese mixes two: `水を飲む` is two kanji and two kana, neither over half, so the gate only warns and the Latin-only voice would read it. It counts the letters of all unsupported scripts together instead, and names the largest, or of two equal ones the first in the text.
- Its hint names a voice for the script even when that voice cannot read the rest of the text. It names only voices that read all of it, so `水を飲む` does not get `zh-zm_050`.
Rejected: a refusal in the routing, a second place that knows which scripts a voice reads.
Kept: for text in kanji alone the hint names `zh-zm_050`, as today (row 9). It speaks the script, in Mandarin; the gate reads scripts and not languages.

**D3. The next `kesha install` deletes the old Sidecar.** `cleanupRetiredSidecars` does it for two earlier Sidecars; its list gets `say-avspeech` and the signature record beside it. `kesha uninstall` removes the whole `engine` directory already.
Rejected: only a line in the changelog, which leaves an executable that nothing runs and no command names.

**D4. The protocol stays 4 and `MIN_ENGINE_VERSION` stays.** No flag, event or field goes. An older Engine still answers a newer CLI, and the other way round.

| Pair | What happens |
|---|---|
| CLI 2.13, Engine 2.12 by `--engine-version` | the install deletes the Sidecar; `macos-*` fails in the Engine with `E_SIDECAR_MISSING`, native-script Hindi and Japanese with `E_SCRIPT_UNSUPPORTED` |
| CLI 2.12, Engine 2.13 by `--engine-version` | the install warns that the AVSpeech sidecar is not in the release and goes on; `macos-*` fails with the text of D1 |

Rejected: protocol 5, which makes every mixed pair refuse each other.

**D5. The macOS release smoke keeps its Kokoro runs alone.** The system-voice run spoke the default sentence through the Sidecar, so that check goes with the engine it checked. It never covered Kokoro, which speaks a shorter sentence there because a runner without a Neural Engine crashes on the default one (#742). `just ane-tests` synthesises on a real Mac by hand. The `--voice` option of `smoke-synthesis.ts` has no other caller and goes.

**D6. The Nix build uses the `portable` profile everywhere.** `system_tts` was its only darwin addition. That build has no Hindi or Japanese voice, so there `--lang ja` text in any script ends in `E_VOICE_UNKNOWN`, as romanized text does today: the routing goes by platform and not by build, which this change leaves alone. `nix-build.yml` runs on this PR, since it changes `flake.nix`. The rule of `check-workflows.ts` against `find | head` in `flake.nix` goes too: the Sidecar step was all it guarded.
