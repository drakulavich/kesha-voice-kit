# Local server (`kesha serve`)

`kesha serve` answers OpenAI's transcription endpoint, `POST /v1/audio/transcriptions`, on `127.0.0.1`, so an app
that dictates through an OpenAI-compatible server can use Kesha's model routing. Each recording runs the usual
Transcription: Kesha picks the model as `kesha <file>` does, and detects the language only when GigaAM or Cohere is installed.

```bash
kesha serve               # http://127.0.0.1:9950/v1
kesha serve --port 9951
```

It keeps running until Ctrl-C. Uploads run one at a time, and the others wait in order.

If you only dictate in Russian or another of [GigaAM's languages](languages.md#russian-and-eleven-more-languages), `KESHA_ASR=gigaam kesha serve` skips the language detection.
A file from `kesha <file>` follows the variable of its own shell, not the server's.

## Keep-alive, `kesha ps` and `kesha stop`

The first request starts one Engine, the Resident Engine, and every later request runs in it with its speech models
already loaded. Once no request has been waiting or running for the keep-alive, the Engine exits and frees its memory; the server keeps listening,
and the next request starts a new one.

```bash
kesha serve --keep-alive 30m     # or KESHA_KEEP_ALIVE=30m; the default is 5m
kesha serve --keep-alive 0       # free the models as soon as the queue is empty
kesha serve --keep-alive -1      # keep them until kesha serve stops
```

A duration is `30s`, `5m`, `1h30m` or a number of seconds, up to 24 days (`-1` for longer); the flag outranks `KESHA_KEEP_ALIVE`.

```text
$ kesha ps
MODELS            MEMORY   UNTIL
gigaam, lang-id   1.8 GB   4m 12s from now
$ kesha stop
stopped
```

`kesha ps` shows what the Resident Engine holds, `no model loaded` when there is none, and UNTIL `running` while it
works. `kesha stop` frees the models now; a running request finishes first, and `ps` shows `stopping` until it has.
With no server running both print `kesha serve is not running`.

They talk to the server over a Unix socket, `serve.sock` beside the default Stats DB (`<KESHA_HOME>/serve.sock` when
`KESHA_HOME` is set), readable only by you. On Windows there is no socket, so no `kesha ps` or `kesha stop`;
keep-alive works the same. A client that disconnects while its request runs stops the Resident Engine, and the
next request starts a fresh one.

## `kesha <file>` while the server runs

`kesha note.ogg` then goes to the Resident Engine and skips loading the models. The output is the same. Kesha runs
the file in an Engine of its own, as without a server, when the server is busy, fails, or runs another version,
Engine or Model cache, and always for:

- `--no-server`, `--debug` and `KESHA_DEBUG`;
- files over 128 MB;
- Windows.

An upload that arrives while the server transcribes a file does not wait for it: it runs in a second Engine, which
loads the models once more and exits when no upload is left. `kesha stop` frees both.

The Engine's progress lines are not shown for a file the server transcribes; `--no-server` brings them back. The server logs it as `serve: file …`.
`kesha install` stops the Resident Engine when it is done, so the next request uses the models now on disk.

## Login service

To keep it running without a terminal, install it as a login service; it starts now, at every login, and again
if it exits:

```bash
kesha serve --install [--port 9951]   # macOS: launchd agent dev.kesha.serve; Linux: systemd --user kesha-serve.service
kesha serve --uninstall
```

On macOS its log is `~/Library/Logs/kesha-serve.log`; on Linux, `journalctl --user -u kesha-serve`. After upgrading
Kesha, run `kesha serve --install` again so the service runs the new version. The service keeps the `KESHA_*` variables set when you ran `--install`, `KESHA_ASR` among them; with GigaAM installed, `--install` prints the model it will use: the one `KESHA_ASR` names, or `picked by language`. `--install` needs a fixed port, so `--port 0` is refused; Windows has no `--install`.

## Orca

1. Install Bun, then Kesha: `bun add -g @drakulavich/kesha-voice-kit && kesha install`. For Russian and eleven
   more languages add `kesha install --gigaam`.
2. Run `kesha serve --install` once, or start `kesha serve` and leave it running while you dictate.
3. In Orca: Settings → Voice → Speech Model → **OpenAI-compatible**, with Base URL `http://127.0.0.1:9950/v1`,
   Model `kesha` and no API key.

Dictate a sentence. The text appears in Orca, and `kesha serve` prints how it was routed:

```text
serve: http model=gigaam reason=audio lang=ru audio=3.0s wait=0ms run=310ms
```

`audio` comes from a WAV header, which is what Orca sends; another container shows `audio=?`. The language and model
Orca sends are not used. `lang` is there when Kesha detected the language to pick the model, and `warnings=1` when that detection failed or a segment was left out.

## Any other client

```bash
curl -s -F file=@note.ogg http://127.0.0.1:9950/v1/audio/transcriptions
# {"text":"…"}
```

The audio goes in the `file` field of a multipart form, up to 25 MB. `response_format` may be `json` or left out;
other formats get 400. A Transcription that fails answers OpenAI's error shape with Kesha's
[Error code](errors.md): `{"error":{"message":"…","code":"E_BAD_AUDIO"}}`.

## What it refuses

- Any request with an `Origin` header, which every web page sends: 403. A page you open cannot post audio to it.
- A `Host` other than `127.0.0.1:<port>` or `localhost:<port>`: 403, which stops DNS rebinding.
- Any other path or method: 404.

It never listens on another interface, and it writes neither the `Authorization` header nor a transcript to its
output.

## Starting fails

| Message | Cause |
|---|---|
| `error [E_ENGINE_SPAWN]` with a `kesha install` hint, exit 1 | The Engine is not installed. |
| `error [E_INVALID_ARG]: --port 9950: 127.0.0.1:9950 is taken by another program`, exit 2 | Another program, or another `kesha serve`, has the port. |
| `error [E_INVALID_ARG]: another server listens on …/serve.sock`, exit 2 | Another `kesha serve` runs for the same user and `KESHA_HOME`, or another program holds the socket. A socket left by a server that was killed is removed. |
| `error [E_INVALID_ARG]: the socket path … is over 103 bytes`, exit 2 | `KESHA_HOME` is too deep for a Unix socket; set a shorter one. |
| `error [E_INVALID_ARG]: --keep-alive 5x is not a duration`, exit 2 | Use `30s`, `5m`, `1h`, seconds, `0` or `-1`; the same for `KESHA_KEEP_ALIVE`. |
