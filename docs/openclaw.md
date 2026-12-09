# OpenClaw integration

Kesha Voice Kit ships as a plugin for [OpenClaw](https://github.com/openclaw/openclaw) — give your LLM agent ears. No API keys, everything runs locally on your machine.

```bash
bun add -g @drakulavich/kesha-voice-kit && kesha install
openclaw plugins install @drakulavich/kesha-voice-kit
openclaw config patch --stdin <<'JSON5'
{
  tools: {
    media: {
      models: [
        {
          type: "cli",
          command: "kesha",
          args: ["{{AttachmentPath}}"],
          timeoutSeconds: 15,
          capabilities: ["audio"],
        },
      ],
      audio: {
        enabled: true,
        echoTranscript: true,
        echoFormat: '🦜 "{transcript}"',
      },
    },
  },
}
JSON5
```

The default setup echoes each transcript back to the originating chat as `🦜 "{transcript}"` before the agent responds. OpenClaw skips a CLI entry without `capabilities`, so keep `["audio"]` on it.

An older setup that put the entry in `tools.media.audio.models` stops the gateway at startup until you run `openclaw doctor --fix`, which moves the entry to `tools.media.models` and tags it `capabilities: ["audio"]`.

Your agent receives a voice message in Telegram/WhatsApp/Slack, Kesha transcribes it locally, and the agent sees the bare transcript text:

```
Таити, Таити! Не были мы ни в какой Таити! Нас и тут неплохо кормят.
```

For agents that need per-utterance timestamps (chapters, navigation, downstream editing), use `--json --timestamps` instead of the default bare transcript output (requires engine v1.9.0+). `config set` replaces the whole `tools.media.models` list, so add any other entries you keep there:
```bash
openclaw config set tools.media.models \
  '[{"type":"cli","command":"kesha","args":["--json","--timestamps","{{AttachmentPath}}"],"timeoutSeconds":30,"capabilities":["audio"]}]'
```
Each segment carries `start`, `end`, and `text`. VAD-preprocessed long files yield one segment per utterance; short non-VAD files return one whole-file segment.

Manage the plugin with `openclaw plugins list`, `openclaw plugins disable kesha-voice-kit`, or `openclaw plugins uninstall kesha-voice-kit`.
