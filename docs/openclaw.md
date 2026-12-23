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

## Languages and speech models

`kesha install` covers [25 languages](languages.md#speech-to-text). `kesha install --gigaam` adds better Russian and eleven more languages, and on an Apple Silicon Mac `kesha install --cohere` adds Arabic, Chinese, Japanese, Korean and Vietnamese. Kesha then picks the model by the language it hears, and the config above stays as it is.

If every voice message is in one of [GigaAM's languages](languages.md#russian-and-eleven-more-languages), name the model in the entry, and Kesha skips the language detection:

```json5
args: ["--asr", "gigaam", "{{AttachmentPath}}"],
```

This does the same as `KESHA_ASR=gigaam`, without the gateway's environment. A message in another language then comes out wrong, so leave it out for a mixed chat.

## Voice replies

An agent that answers with `kesha say` needs the voice of each language it speaks: `kesha install --tts en ru`. Without the Russian voice, Russian text fails with `E_MODEL_MISSING` and the install command to run; no other voice reads it.

## Manage the plugin

Manage the plugin with `openclaw plugins list`, `openclaw plugins disable kesha-voice-kit`, or `openclaw plugins uninstall kesha-voice-kit`.
