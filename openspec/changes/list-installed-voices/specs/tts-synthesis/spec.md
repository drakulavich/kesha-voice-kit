## MODIFIED Requirements

### Requirement: List installed voices

`kesha say --list-voices` SHALL print one installed Voice id per line, sorted,
to stdout and exit 0. The list covers Kokoro voices (on darwin-arm64, each
FluidAudio catalog voice whose bundle, text frontend and voice pack are all
staged; cached `.bin` packs elsewhere), the five Vosk Russian speakers when the
Vosk model is installed, and the OS-provided `macos-*` voices on macOS. A voice
the list prints SHALL NOT fail synthesis with `E_MODEL_MISSING`. With nothing
installed stdout SHALL be empty, the `kesha install --tts` hint SHALL be a
`progress` event on stderr, and the process SHALL still exit 0.

#### Scenario: Maks lists voices on Apple Silicon

- GIVEN Maks ran `kesha install --tts en es ru`
- WHEN Maks runs `kesha say --list-voices`
- THEN stdout lists `en-am_michael`, `es-em_alex`, `ru-vosk-m02`, and his
  installed `macos-*` voices, sorted
- AND the process exits 0

#### Scenario: English only on Apple Silicon

- GIVEN Ira ran `kesha install --tts en` and nothing else
- WHEN Ira runs `kesha say --list-voices`
- THEN stdout lists `en-am_michael` and no `es-`, `fr-`, `hi-`, `it-`, `ja-`,
  `pt-` or `zh-` voice

#### Scenario: Nothing installed yet

- GIVEN a fresh machine with no TTS models
- WHEN Ira runs `kesha say --list-voices`
- THEN stdout is empty
- AND stderr carries a `progress` event reading `No voices installed. Run: kesha install --tts`
- AND the process exits 0

> *Technical Note — enumeration: the `list_voices` branch of
> `rust/src/cli/say.rs::run`; the CLI passes the Engine's stdout ids and exit
> code through (`src/synth.ts::listVoiceIds`, shared by the `kesha say` flag
> and the MCP `list_voices` tool: blank lines dropped, a non-event stderr line
> is `E_INTERNAL`). Under `--quiet` the hint is silenced like any other
> progress event, so a fresh machine prints nothing and exits 0. Partial Vosk
> installs advertise no `ru-vosk-*` voices (same cache gate as synthesis); on darwin-arm64 a FluidAudio voice is listed only when its bundle, text frontend and pack are all present in directories that resolve, the files synthesis checks before it loads a model; an unresolvable directory (no `HOME`) lists none (#1695).
> AVSpeech enumeration is best-effort: a missing Sidecar still shows
> Kokoro/Vosk voices. The hint stays off stdout because stdout is the list,
> and a sentence there is a Voice id to every consumer of the list: the MCP
> `list_voices` tool reported it as one voice with an unknown model and no
> language (#1168).*
