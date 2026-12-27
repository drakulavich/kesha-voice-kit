# MCP Server Specification

## Purpose

`kesha mcp` starts a Model Context Protocol stdio server that exposes Kesha
Voice Kit's transcription and TTS capabilities to LLM clients. Sona embeds it
in agent pipelines to transcribe audio files, synthesize speech, and discover
available voices — all without shelling out to `kesha` herself. The server
follows the MCP stdio transport: the client configures
`{ command: "kesha", args: ["mcp"] }` and communicates via JSON-RPC on
stdin/stdout.

## Non-Goals

- The MCP server is a thin adapter over the same CLI and Engine paths. It does
  not implement its own audio codec or TTS engine.
- No authentication or multi-user isolation: the server runs as the invoking
  user and inherits the same Model cache and Engine binary.
- No streaming transcription or partial results.
- Remote or HTTP MCP transports are not provided; only stdio.

## Requirements

### Requirement: `kesha mcp` starts a named MCP stdio server

The CLI SHALL start an MCP server named `kesha-voice-kit` over stdio, at the
CLI package version, and block until the client disconnects. The server
exposes four tools (`transcribe_audio`, `synthesize_speech`,
`list_voices`, `list_languages`) and one resource template
(`kesha-audio://{file}`).

When stdin reaches EOF, the server SHALL stop even while a tool call is
outstanding: it cancels the in-flight call, terminates the Engine subprocess
that call started, and exits.

#### Scenario: Sona configures kesha mcp in her agent

- GIVEN Sona adds `{ command: "kesha", args: ["mcp"] }` to her MCP client
- WHEN the client initializes the connection
- THEN the server announces itself as `kesha-voice-kit`
- AND the four tools appear in the tools list
- AND the kesha-audio resource template appears in the resources list
- AND the server remains running until the client closes the connection

#### Scenario: Sona's agent dies while a transcription is in flight

- GIVEN Sona's agent called `transcribe_audio` on a long recording and the Engine is running
- WHEN the agent process exits, closing the server's stdin
- THEN the Engine subprocess is terminated
- AND the `kesha mcp` process exits
- AND no process from that session is left running

#### Scenario: The client disconnects with nothing in flight

- GIVEN no tool call is outstanding
- WHEN the client closes the connection
- THEN the server exits promptly

> *Technical Note — `src/cli/mcp.ts::mcpCommand` creates the server via
> `createKeshaMcpServer()` (`src/mcp/server.ts::createKeshaMcpServer`) and
> connects a `StdioServerTransport`; the SDK transport never watches stdin for
> EOF, so the command listens for `end` itself and closes the server, which
> aborts every in-flight request handler and, through the forwarded signal,
> terminates its Engine. `sweepOldAudio()` runs at server creation, and the
> server name is `"kesha-voice-kit"` — both inside
> `src/mcp/server.ts::createKeshaMcpServer`. Stdin reaches EOF when the client
> exits, crashes or closes the pipe; stopping then keeps the server from being
> reparented to init with a running Engine.*

### Requirement: A cancelled tool call stops the Engine it started

When an MCP client cancels an in-flight `transcribe_audio` or `synthesize_speech` request, the server SHALL terminate the Engine subprocess that request started rather than let it run to completion, so repeated cancellations never accumulate live Engines. A request that arrives already cancelled SHALL spawn no Engine.

#### Scenario: Sona cancels a long transcription

- GIVEN Sona's agent called `transcribe_audio` on a 30-minute recording and the Engine is running
- WHEN the client sends the MCP cancellation for that request
- THEN the Engine subprocess is terminated, escalating to a force kill if needed
- AND no Engine process from that request is left running

#### Scenario: Sona cancels three times in a row

- GIVEN Sona's agent starts and cancels `transcribe_audio` three times
- WHEN the third cancellation is delivered
- THEN no Engine process from any of the three requests is running

#### Scenario: The request is cancelled before the Engine starts

- GIVEN a `synthesize_speech` request whose cancellation arrives before the handler runs
- WHEN the handler observes the cancelled request
- THEN it returns `isError: true` and no Engine is spawned

> *Technical Note — `src/mcp/tools.ts::registerTools` forwards the request's
> `extra.signal` into `transcribeRouted` (`src/transcribe.ts`, after the
> same `assertAudioFileArgument` refusals the Core API makes)
> and into `src/synth.ts::sayRouted`, which accepts `SayOptions.signal`. Every spawn goes through
> `src/engine/spawn.ts::runEngineProcess`, which wires the signal to
> `src/process-tree.ts::abortOnSignal`, and the cancelled call rejects with
> `E_INTERRUPTED`. `list_voices` and `list_languages` do not take the signal:
> their spawn is sub-second and is reaped on server exit.*

### Requirement: `transcribe_audio` transcribes a local audio file

The `transcribe_audio` tool SHALL accept a `path` (string, required) and SHALL return `isError: true` without
throwing when the file does not exist. On success it returns
`structuredContent` with `text` (string) and nothing else.
`annotations.readOnlyHint` is `true`.

#### Scenario: Sona transcribes a meeting recording

- GIVEN `meeting.ogg` exists and the Engine is installed
- WHEN Sona calls `transcribe_audio` with `{ path: "/abs/meeting.ogg" }`
- THEN the response `structuredContent.text` contains the transcript
- AND `structuredContent` has no `segments`
- AND `isError` is absent (success path)

#### Scenario: Sona transcribes a truncated WAV

- GIVEN `/abs/half.wav`'s header declares 1.0 s of audio and the file holds 0.5 s
- WHEN Sona calls `transcribe_audio` with `{ path: "/abs/half.wav" }`
- THEN `content[0].text` is the transcript of the part present
- AND `content[1].text` is `warning: /abs/half.wav is truncated: its header declares 1.0 s of audio but the file holds 0.5 s; transcribing the part present`
- AND `structuredContent` has the same shape as for a whole file

#### Scenario: Sona requests segment timestamps

- WHEN Sona calls `transcribe_audio` with
  `{ path: "/abs/meeting.ogg", timestamps: true }`
- THEN the argument is ignored, as any the tool does not name, and the response is
  the one without it

#### Scenario: File does not exist

- WHEN Sona calls `transcribe_audio` with `{ path: "/abs/missing.ogg" }`
- THEN the response has `isError: true`
- AND the `content[0].text` names the missing file

> *Technical Note — `transcribe_audio` is registered by
> `src/mcp/tools.ts::registerTools`, which checks `existsSync(path)` before
> spawning the engine, declares `text` in that tool's `outputSchema`,
> and sets `annotations: { readOnlyHint: true }`.*

### Requirement: `transcribe_audio` keeps one Resident Engine

The server SHALL run a `transcribe_audio` call in its Resident Engine, so a later call finds the speech models loaded. A call that finds that Engine busy SHALL get an Engine of its own. Each transcript SHALL equal the one a cold Engine gives, and the warnings of its answer SHALL reach the server's stderr; lines a linked library writes show with debug output only. An Engine without `transcribe.stdin_loop`, and a server with debug output on, SHALL get one process per call.

#### Scenario: Sona's agent transcribes one voice message after another

- WHEN Sona's agent calls `transcribe_audio` for a second file within five minutes of the first
- THEN both calls ran in the same Engine process
- AND the second did not load the speech model

#### Scenario: Two calls at the same time

- GIVEN a call is running in the Resident Engine
- WHEN Sona's agent calls `transcribe_audio` for another file
- THEN that file is transcribed in an Engine of its own, without waiting for the first call
- AND cancelling either call stops only the Engine it runs in

#### Scenario: The Engine is killed during a call

- WHEN the Resident Engine dies while it transcribes a file
- THEN the file is transcribed again in an Engine of its own, and the call returns its text

### Requirement: The MCP server's Resident Engine exits on its own

The Resident Engine SHALL exit when the Keep-alive after its last call ends: `KESHA_KEEP_ALIVE`, else `5m`; `0` SHALL stop it after each call. It SHALL exit at once when it is idle and holds over 3 GB, and when the client disconnects.

#### Scenario: Minutes of speech without a pause

- GIVEN the Resident Engine holds over 3 GB after five minutes of speech without a pause
- WHEN the answer has been sent and no other call has come
- THEN the Resident Engine exits, and the next call starts a new one

#### Scenario: The client disconnects while the Resident Engine is idle

- WHEN the client closes the connection
- THEN the Resident Engine and the server exit at once

> *Technical Note — `src/mcp/server.ts::createKeshaMcpServer` owns the
> `src/serve/resident.ts::ResidentEngine` and shuts it down when the transport closes;
> `src/mcp/tools.ts::registerTools` passes it to `src/transcribe.ts::transcribeRouted`
> and reads its resident set size with `ps` after the answer. Windows has no `ps`, so
> there the Engine stays for the whole Keep-alive whatever it holds.*

### Requirement: `synthesize_speech` produces an audio file and returns a resource link

The `synthesize_speech` tool SHALL accept `text` (string, min length 1),
`voice` (string, optional, auto-routed when omitted), `rate` (number, optional,
0.5–2.0; outside it, `isError: true`), and `format` (`"wav"` | `"ogg-opus"` |
`"flac"`, optional, default `"wav"`). It returns a `resource_link` content item with URI `kesha-audio://<filename>`
and a text summary, and `structuredContent` with `uri`, `path`, `format`,
`voice`, and `bytes`. `annotations.readOnlyHint` is `false`.

#### Scenario: Sona synthesizes an English announcement

- GIVEN TTS models are installed
- WHEN Sona calls `synthesize_speech` with `{ text: "Meeting starts now." }`
- THEN the response contains a `resource_link` item with a `kesha-audio://`
  URI
- AND `structuredContent.bytes` is greater than zero
- AND the file at `structuredContent.path` exists with permissions `0600`

#### Scenario: Rate out of range

- WHEN Sona calls `synthesize_speech` with `{ text: "hello", rate: 3.0 }`
- THEN the response has `isError: true`
- AND `content[0].text` mentions that `3` is out of range `(0.5-2.0)`

#### Scenario: Voice omitted — auto-route applies

- WHEN Sona calls `synthesize_speech` with `{ text: "Hello" }` and no `voice`
- THEN the text's language is detected and routed to that language's default
  voice, exactly as `kesha say` routes it
- AND `structuredContent.voice` is that Voice id (`en-am_michael` here)

#### Scenario: The auto-routed voice is not installed

- GIVEN the detected language routes to a voice whose models are not installed
- WHEN Sona calls `synthesize_speech` with no `voice`
- THEN the call returns `isError: true` carrying the Engine's own message, the
  same failure `kesha say` gives — rather than silently speaking a voice the
  caller did not ask for

#### Scenario: Voice omitted and the language does not route

- GIVEN text-language detection is unavailable, or the detected language has no
  voice on this build
- WHEN Sona calls `synthesize_speech` with no `voice`
- THEN synthesis uses the Engine's default voice
- AND `structuredContent.voice` names that voice rather than a placeholder

> *Technical Note — `synthesize_speech` is registered by
> `src/mcp/tools.ts::registerTools`, which rejects a `rate` outside
> `(0.5-2.0)` and applies `chmodSync(outPath, 0o600)` once synthesis returns.
> `src/mcp/audio-output.ts::allocAudioPath` creates the MCP audio directory
> (`src/state-paths.ts::resolveStatePaths`) with mode `0o700` and names the file `<uuid>.<ext>`. With no voice,
> `src/synth.ts::sayRouted` — the same function `kesha say` uses — passes `--voice auto`
> to an Engine that lists `tts.voice_routing` and reports the voice from its `voice` event,
> so the reported id is the one that spoke (#942); a missing event is `E_ENGINE_PROTOCOL`.
> An Engine without voice routing gets no `--voice` and is reported as `DEFAULT_VOICE_ID`.*

### Requirement: `synthesize_speech` writes each file privately to the MCP audio directory

The `synthesize_speech` tool SHALL write the synthesized audio to a UUID-named
file with permissions `0600` in the MCP audio directory: `<tmpdir>/kesha-mcp/`
by default, `<KESHA_HOME>/mcp-audio/` when `KESHA_HOME` is set
(`state-directories`).

#### Scenario: Sona synthesizes with the default home

- GIVEN `KESHA_HOME` is not set
- WHEN Sona calls `synthesize_speech` with `{ text: "Meeting starts now." }`
- THEN `structuredContent.path` is a `<uuid>.wav` file in `<tmpdir>/kesha-mcp/`
- AND the file has permissions `0600`

#### Scenario: Two calls never share a file

- GIVEN Sona calls `synthesize_speech` twice with the same text
- WHEN both calls return
- THEN their `structuredContent.path` values differ
- AND both files exist with permissions `0600`

> *Technical Note — `src/mcp/audio-output.ts::allocAudioPath` names the file
> `<uuid>.<ext>` under the directory from `src/state-paths.ts::resolveStatePaths`;
> `src/mcp/tools.ts::registerTools` applies `chmodSync(outPath, 0o600)`. The
> `KESHA_HOME` case is the "Sona runs the server under an isolated home"
> scenario of "Old MCP audio files are swept at server start".*

### Requirement: `synthesize_speech` reports the Voice id that spoke

`structuredContent.voice` from `synthesize_speech` SHALL be the Voice id that
actually synthesized the audio: the caller's when one was given, and the
auto-routed one otherwise. It SHALL be valid input to a follow-up call, never a
placeholder.

#### Scenario: Sona names the voice

- WHEN Sona calls `synthesize_speech` with `{ text: "Hello", voice: "en-am_michael" }`
- THEN `structuredContent.voice` is `en-am_michael`

#### Scenario: Sona reuses an auto-routed Russian voice

- GIVEN a Linux build with the Russian GigaEdge model installed
- WHEN Sona calls `synthesize_speech` with Russian text and no `voice`
- THEN `structuredContent.voice` is `ru-giga-m01`
- AND a follow-up call passing that `voice` succeeds with the same voice

> *Technical Note — auto-routing is `rust/src/tts/voices.rs::route_voice` in the Engine,
> which defaults English to `en-am_michael` and Russian to `ru-giga-m01`.
> `src/synth.ts::sayRouted` reports the id the Engine's `voice` event names, so the reported
> id is the one that spoke (#942).*

### Requirement: `list_voices` returns installed voice metadata

The `list_voices` tool SHALL invoke the Engine's `say --list-voices` and return
`structuredContent.voices` — an array of objects each containing `voiceId`,
`modelId` (`"kokoro"` | `"gigaedge"` | `"unknown"`), `modelName`,
`languageCode`, `languageName`, and `gender` (`"male"` | `"female"` | `null`).
`annotations.readOnlyHint` is `true`.

#### Scenario: Sona lists voices to pick one for Russian

- GIVEN the Russian GigaEdge model is installed
- WHEN Sona calls `list_voices`
- THEN `structuredContent.voices` includes an entry with `voiceId: "ru-giga-m01"`,
  `modelId: "gigaedge"`, `languageCode: "ru"`, and `gender: "male"`

#### Scenario: Engine fails to list voices

- GIVEN the Engine is not installed
- WHEN Sona calls `list_voices`
- THEN the response has `isError: true`
- AND `content[0].text` begins with `list_voices failed:`

> *Technical Note — `list_voices` is registered by
> `src/mcp/tools.ts::registerTools`. `src/mcp/voices.ts::listVoices` maps the
> ids returned by `src/synth.ts::listVoiceIds`, which spawns `kesha-engine say
> --list-voices`, through `src/mcp/voices.ts::parseVoiceInfo` — that derives
> model, language, and gender from the Voice id prefix.*

### Requirement: `list_languages` returns aggregated language counts

The `list_languages` tool SHALL derive its data from `list_voices` and return
`structuredContent.languages` — an array sorted by `languageCode`, each entry
carrying `languageCode`, `languageName`, and `voiceCount`.

#### Scenario: Sona checks which languages are available

- GIVEN English (Kokoro) and Russian (GigaEdge) voices are installed
- WHEN Sona calls `list_languages`
- THEN the result contains entries for `"en-US"` (or `"en-GB"`) and `"ru"`
- AND each entry's `voiceCount` equals the number of installed voices for that
  language code

> *Technical Note — `list_languages` is registered by
> `src/mcp/tools.ts::registerTools`. `src/mcp/voices.ts::aggregateLanguages`
> groups by `languageCode` and sorts with `localeCompare`.*

### Requirement: `kesha-audio://{file}` resource returns base64-encoded audio

The resource template `kesha-audio://{file}` SHALL read the named file from the
MCP audio directory and return it as a base64-encoded blob with the correct
MIME type (`audio/wav`, `audio/ogg`, or `audio/flac`). Path traversal SHALL be
rejected by taking only the `basename` of the supplied `file` parameter.
Accessing a file that no longer exists (e.g. swept after 24 hours) SHALL throw
an error naming the file.

#### Scenario: Sona reads back synthesized audio

- GIVEN a previous `synthesize_speech` call returned URI `kesha-audio://abc.wav`
- WHEN Sona calls `resources/read` on that URI
- THEN the response contains a blob with `mimeType: "audio/wav"`
- AND the blob decodes to the same bytes as the file at the path

#### Scenario: Path traversal attempt rejected

- WHEN Sona calls `resources/read` on `kesha-audio://../../../etc/passwd`
- THEN the request looks up only `passwd` (basename) in the MCP audio directory
- AND if that file does not exist, an error is returned

#### Scenario: Swept file access

- GIVEN `kesha-audio://old.wav` was produced more than 24 hours ago and swept
- WHEN Sona attempts `resources/read kesha-audio://old.wav`
- THEN an error is returned stating the file is not found or already swept

> *Technical Note — the `kesha-audio://{file}` resource handler lives in
> `src/mcp/tools.ts::registerTools`, which sandboxes the parameter with
> `basename(String(file))` and picks the MIME type through its nested
> `src/mcp/tools.ts::registerTools::mimeForExt`.
> `src/mcp/audio-output.ts::sweepOldAudio` deletes files older than
> `src/mcp/audio-output.ts::MAX_AGE_MS`, which is `24 * 60 * 60 * 1000`.
> Audio directory: `src/mcp/audio-output.ts::audioDir`, which is the MCP audio
> path of `src/state-paths.ts::resolveStatePaths` — `<tmpdir>/kesha-mcp` by default,
> `<KESHA_HOME>/mcp-audio` under `KESHA_HOME`.*

### Requirement: Old MCP audio files are swept at server start

At every `kesha mcp` startup the server SHALL delete files in the MCP audio
directory (`<tmpdir>/kesha-mcp/` by default, `<KESHA_HOME>/mcp-audio/` when `KESHA_HOME`
is set — the `state-directories` resolution) whose modification time is more than 24 hours in the past, on a
best-effort basis (errors for individual files are silently ignored to handle
races and permission edge cases).

#### Scenario: Stale files cleaned at startup

- GIVEN `<tmpdir>/kesha-mcp/` contains files from 25 hours ago
- WHEN `kesha mcp` starts
- THEN those files are deleted before the first tool call is handled

#### Scenario: Sona runs the server under an isolated home

- GIVEN `KESHA_HOME=/tmp/kesha-agent` is set
- WHEN `kesha mcp` starts and `synthesize_speech` is called
- THEN the audio file lands in `/tmp/kesha-agent/mcp-audio/` with mode `0600`
- AND `<tmpdir>/kesha-mcp/` is neither created nor swept

#### Scenario: MCP directory does not yet exist

- GIVEN the MCP audio directory has never been created
- WHEN `kesha mcp` starts
- THEN `sweepOldAudio` returns without error (directory absence is silently
  ignored)

> *Technical Note — `sweepOldAudio()` is called by
> `src/mcp/server.ts::createKeshaMcpServer`. The sweep reads the directory with
> `readdirSync`; if the directory does not exist, the `catch` around that read
> silently returns, and individual file errors are caught per-file inside the
> loop — both in `src/mcp/audio-output.ts::sweepOldAudio`.*

### Requirement: Voice listing tools return install hints when the engine is missing
`list_voices` and `list_languages` SHALL detect a missing engine before spawning and return a structured tool error whose message names the install command, matching the behavior `synthesize_speech` already has.

#### Scenario: list_voices before kesha install
- **WHEN** an MCP client calls `list_voices` and the engine binary is not installed
- **THEN** the tool returns `isError` with a message containing "kesha-engine not installed" and the install command, not a raw spawn exception

### Requirement: transcribe_audio path contract
The `transcribe_audio` tool SHALL document that paths resolve against the MCP server process's working directory and SHALL direct callers to pass absolute paths; when a relative path does not exist, the error message SHALL state the resolution rule.

#### Scenario: relative path from a GUI-launched client
- **WHEN** a client passes `./audio.wav` and the file does not exist relative to the server cwd
- **THEN** the error explains that relative paths resolve against the server working directory and recommends an absolute path

## Open Issues

- `transcribe_audio` does not expose a `lang` hint parameter; callers cannot
  name the language of the audio via MCP.
