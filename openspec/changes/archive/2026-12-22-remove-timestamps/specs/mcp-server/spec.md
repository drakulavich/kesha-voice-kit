## MODIFIED Requirements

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
