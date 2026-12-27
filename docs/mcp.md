# MCP server

`kesha mcp` runs a local Model Context Protocol server over stdio, exposing
`transcribe_audio`, `synthesize_speech`, `list_voices`, and `list_languages` to
any MCP client. Models are never auto-downloaded: when the engine or a model is
missing, a tool fails with a `kesha install` / `kesha install --tts` hint. Run
`kesha install` (ASR) or `kesha install --tts` (TTS) once, then retry.

## Prerequisites

- Install [Bun](https://bun.sh) if you don't have it (the CLI's runtime)
- Install the CLI: `bun add -g @drakulavich/kesha-voice-kit`
- `kesha install` — downloads the ASR engine + models
- `kesha install --tts` — downloads the English TTS models, needed for `synthesize_speech`;
  add language codes for more voices (`kesha install --tts en ru`)
- `kesha status` — verify what's installed before wiring up a client

Add to your client config:

```json
{ "mcpServers": { "kesha": { "command": "kesha", "args": ["mcp"] } } }
```

Claude Desktop users can place the same JSON in `claude_desktop_config.json`.

<details>
<summary>Claude Code</summary>

```bash
claude mcp add kesha -- kesha mcp
```

</details>

<details>
<summary>Codex</summary>

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.kesha]
command = "kesha"
args = ["mcp"]
```

</details>

<details>
<summary>Gemini CLI</summary>

Add to `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "kesha": {
      "command": "kesha",
      "args": ["mcp"]
    }
  }
}
```

</details>

<details>
<summary>Cursor</summary>

Add to `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "kesha": {
      "command": "kesha",
      "args": ["mcp"]
    }
  }
}
```

</details>

GUI-launched clients (Claude Desktop, Cursor) don't inherit your shell's `PATH`,
so `"command": "kesha"` can fail to start the server. If it does, replace it
with the absolute path from `which kesha` (PowerShell: `Get-Command kesha`):

```json
{ "mcpServers": { "kesha": { "command": "/Users/you/.bun/bin/kesha", "args": ["mcp"] } } }
```

## Speech models between calls

The first `transcribe_audio` call starts an Engine and loads the speech models; the calls after it run in the same Engine and
skip the loading. The Engine exits 5 minutes after its last call, or when the client disconnects. A call that comes while
another one runs gets an Engine of its own, so parallel calls take the memory of one Engine each. With `KESHA_DEBUG=1` every call gets an Engine of its own.

`KESHA_KEEP_ALIVE` sets another time: `30m`, `0` to free the models after each call, `-1` to keep them until the client
disconnects. Set it in the client config:

```json
{ "mcpServers": { "kesha": { "command": "kesha", "args": ["mcp"], "env": { "KESHA_KEEP_ALIVE": "0" } } } }
```

An idle Engine that holds over 3 GB, as after five minutes of speech without a pause on Linux, exits at once whatever the time says. Windows does not have this
check: there the memory stays until the time runs out. `kesha ps` and `kesha stop` are for `kesha serve` and do not see this Engine.

## Truncated WAV files

`transcribe_audio` on a WAV whose header declares more audio than the file holds
returns the transcript of the part present as the first text item and a second
text item, `warning: <path> is truncated: its header declares 10.0 s of audio but the file holds 5.0 s; transcribing the part present`.
`structuredContent` is unchanged.
