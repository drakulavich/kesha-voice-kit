## MODIFIED Requirements

### Requirement: `say(opts)` synthesizes speech and returns audio bytes

`say` SHALL accept a `SayOptions` object and return a `Promise<Uint8Array>`
containing the raw audio bytes (WAV IEEE-float mono by default, or the format
specified by `opts.format`). When `opts.out` is set, the Engine writes to the
file and the returned `Uint8Array` is empty. On any failure `say` SHALL throw a
`KeshaError` with the codes the scenarios below name; missing `text` counts as empty. Without `opts.voice` the voice SHALL be the one `kesha say`
picks for the same text and `lang` (tts-synthesis).

#### Scenario: Sona synthesizes a Russian reply

- GIVEN the Russian GigaEdge model is installed
- WHEN Sona calls `await say({ text: "Привет мир", voice: "ru-giga-m01" })`
- THEN the result is a non-empty `Uint8Array` of WAV audio bytes

#### Scenario: Sona names the language and no voice

- GIVEN the French voice is installed
- WHEN Sona calls `await say({ text: "Bonjour", lang: "fr" })`
- THEN `fr-ff_siwis` speaks

#### Scenario: Sona names a language without a voice

- WHEN Sona calls `await say({ text: "Guten Tag", lang: "de" })`
- THEN the promise rejects with a `KeshaError` (`err.code === "E_VOICE_UNKNOWN"`), as `kesha say --lang de` fails

#### Scenario: Empty text throws immediately

- WHEN Sona calls `await say({ text: "" })`
- THEN the promise rejects with a `KeshaError`
- AND `err.exitCode === 2`
- AND `err.code === "E_TEXT_EMPTY"`

#### Scenario: Text too long throws immediately

- WHEN Sona calls `await say({ text: "x".repeat(5001) })`
- THEN the promise rejects with a `KeshaError`
- AND `err.exitCode === 5`
- AND `err.code === "E_TEXT_TOO_LONG"`

#### Scenario: Engine not installed throws actionable error

- GIVEN `kesha install` has not been run
- WHEN Sona calls `await say({ text: "hello" })`
- THEN the promise rejects with a `KeshaError` (`err.code === "E_ENGINE_SPAWN"`,
  `err.exitCode === 1`)
- AND its message carries an actionable setup hint ending in `--tts` — the verb
  is `kesha init` when stdin, stdout and stderr are terminals and `kesha install` otherwise

#### Scenario: Writing to a file

- WHEN Sona calls `await say({ text: "hello", out: "/tmp/hello.wav" })`
- THEN the file `/tmp/hello.wav` is written with WAV audio
- AND the returned `Uint8Array` is empty

#### Scenario: Text with a NUL byte throws immediately

- WHEN Sona calls `await say({ text: "hel\u0000lo" })`
- THEN the promise rejects with a `KeshaError`
- AND `err.exitCode === 2`
- AND `err.code === "E_INVALID_ARG"`

#### Scenario: Acronym expansion cannot be turned off on an older Engine

- GIVEN the Engine does not advertise `tts.en_acronym_expansion`
- WHEN Sona calls `await say({ text: "NASA", noExpandAbbrev: true })`
- THEN the flag is dropped and one `warn` event is rendered
- AND the promise resolves with audio rather than rejecting

> *Technical Note — `say` in `src/synth.ts`, wrapped by `src/lib.ts::say`; it is `sayRouted`, which the
> CLI and the MCP server call, without the voice id (#1868).
> `MAX_TEXT_CHARS = 5000` Unicode code points; the text pre-flight is `validateSayText`, which the
> CLI runs too. Engine-not-installed throws `E_ENGINE_SPAWN` with exit code 1;
> its message embeds `installHint("--tts")` (`src/install-hint.ts`) — `kesha init
> --tts` when stdin, stdout and stderr are all terminals, `kesha install --tts` otherwise — and it
> carries no separate `hint`, because `kesha say` prints the same error and its
> output does not change. The `noExpandAbbrev` drop is schema-driven in
> `src/engine/describe.ts::validateArgv`, per the `whenUngated: drop` rule of the
> `describe` schema (engine-contract, protocol-v4).*
