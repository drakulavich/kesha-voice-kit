# Hermes Agent integration

Kesha Voice Kit can run as a local voice backend for
[Hermes Agent](https://hermes-agent.nousresearch.com/) through Hermes' command
provider surfaces. No API keys are required; audio stays on the machine where
Hermes runs.

Hermes exposes two useful integration points:

- **Voice message transcription (STT)** through `stt.providers.<name>.type: command`.
- **Text-to-speech (TTS)** through `tts.providers.<name>.type: command`.

## Install Kesha

```bash
bun add -g kesha-cli
kesha install
```

Install TTS models only if you want Hermes replies as audio:

```bash
kesha install --tts
```

## Speech-to-text

Hermes writes each incoming voice message to `{input_path}`, runs the command,
and reads the transcript from its stdout.

In `~/.hermes/config.yaml`:

```yaml
stt:
  enabled: true
  provider: kesha
  providers:
    kesha:
      type: command
      command: "kesha {input_path}"
      format: txt
```

Use `kesha --format transcript {input_path}` instead if you want the
`[lang: ...]` footer.

## Text-to-speech

Hermes command providers write input text to `{input_path}` and expect the
configured command to create audio at `{output_path}`. Kesha's `say` command
already reads text from stdin, so no wrapper script is required.

In `~/.hermes/config.yaml`:

```yaml
tts:
  provider: kesha
  providers:
    kesha:
      type: command
      command: "kesha say --format ogg-opus --out {output_path} < {input_path}"
      output_format: ogg
      timeout: 60
      voice_compatible: true
      max_text_length: 2000
```

On Linux and Windows, for replies in Spanish, French, Italian or Portuguese, add
`--lang <code>` to the command (for example `kesha say --lang es ...`) and install
that language with `kesha install --tts <code>`; without `--lang` the English
voice reads them.

To force a specific Kesha voice, add `--voice`. The Russian voice below needs
`kesha install --tts en ru`; bare `--tts` installs English only.

```yaml
tts:
  provider: kesha-ru
  providers:
    kesha-ru:
      type: command
      command: "kesha say --voice ru-giga-m01 --format ogg-opus --out {output_path} < {input_path}"
      output_format: ogg
      timeout: 60
      voice_compatible: true
      max_text_length: 2000
```

## Verify

```bash
which kesha
kesha status

tmp="$(mktemp -d)"
# Replace /path/to/audio.ogg with your own audio file:
kesha /path/to/audio.ogg > "$tmp/transcript.txt"
cat "$tmp/transcript.txt"

echo "Hello from Hermes" | kesha say --format ogg-opus --out "$tmp/reply.ogg"
test -s "$tmp/reply.ogg"
```

Then check the whole path: send the agent a voice note in Telegram, wait for
its voice reply, and look for both providers in the Hermes log:

```bash
grep -E "command (STT|TTS) provider 'kesha" ~/.hermes/logs/agent.log | tail -2
```

## Notes

- `kesha audio.ogg` keeps the bare transcript on stdout and progress or
  warnings on stderr, which matches Hermes' command contract without adding
  language metadata to the prompt surface.
- `kesha say --format ogg-opus` emits messenger-ready OGG/Opus directly.
- Hermes command providers run trusted local shell commands with the user's
  permissions. Keep the command template in your own config or deployment
  automation.

Hermes reference docs:
[Voice & TTS](https://hermes-agent.nousresearch.com/docs/user-guide/features/tts/)
and
[Build a Hermes Plugin](https://hermes-agent.nousresearch.com/docs/guides/build-a-hermes-plugin/).
