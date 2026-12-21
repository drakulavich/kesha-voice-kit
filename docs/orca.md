# Dictate in Orca through Kesha

[Orca](https://orca.dev) can send dictation to any OpenAI-compatible server. Until
[`kesha serve`](https://github.com/drakulavich/kesha-voice-kit/issues/1811) exists,
`scripts/orca-bridge.ts` is that server: it listens on `127.0.0.1` only, refuses requests from web pages, runs `kesha`
on each recording and returns the text.

## Set up

1. Install Bun, then Kesha: `bun add -g kesha-cli && kesha install`.
2. From a clone of this repo (the npm package leaves `scripts/` out), start the
   bridge and keep it running while you dictate:

   ```bash
   bun scripts/orca-bridge.ts   # PORT=9951 picks another port
   ```

3. In Orca: Settings → Voice → Speech Model → **OpenAI-compatible**, with Base URL
   `http://127.0.0.1:9950/v1`, Model `kesha` and no API key.

## Check

Dictate a sentence. The text appears in Orca and the bridge prints how it was routed,
such as `model=parakeet reason=default lang=ru`.

The language chosen in Orca is not passed on: Kesha detects it.
