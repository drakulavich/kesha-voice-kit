## 1. Claude Code's protocol

- [ ] 1.1 Record one `/voice` session of Claude Code through a logging proxy with the token cut out; replace its speech with a FLEURS clip; keep the frames as a fixture named with the Claude Code version, and note in design.md what differs from the protocol described there

## 2. The core and the OpenAI endpoint

- [ ] 2.1 `kesha serve` with `--port`, the start checks, the Origin and Host checks, the queue with its deadlines and aborts, and the log line
- [ ] 2.2 `POST /v1/audio/transcriptions` with `json`; `scripts/orca-bridge.ts`, if merged, removed and `docs/orca.md` pointed at `kesha serve`

## 3. The Claude Code stream

- [ ] 3.1 The WebSocket adapter, tested by replaying the fixture of 1.1

## 4. Latency

- [ ] 4.1 A script that replays 5, 10, 20, 40 and 60 s dictations (continuous speech, an unclear opening) through both endpoints and prints p50 and p95 from release to final; its results for CoreML, the Linux ONNX Engine in CI and GigaAM go into design.md D4, and a miss of the budget files the warm-Engine issue

## 5. Docs

- [ ] 5.1 `docs/serve.md` with the Orca and Claude Code setup, README, CHANGELOG, completions

## 6. Definition of Done

What each command prints today is in brackets.

- [ ] 6.1 `kesha serve --port 9951` prints a line with `http://127.0.0.1:9951/v1` and `VOICE_STREAM_BASE_URL=ws://127.0.0.1:9951` (`error [E_INVALID_ARG]: unknown command 'serve'`)
- [ ] 6.2 With it running, `curl -s -F file=@tests/fixtures/benchmark/02-apia-stolitsa-samoa.ogg http://127.0.0.1:9951/v1/audio/transcriptions | jq -r .text` prints the Russian text (`curl` fails to connect)
- [ ] 6.3 `curl -s -o /dev/null -w '%{http_code}\n' -F file=@tests/fixtures/benchmark/02-apia-stolitsa-samoa.ogg` to the same URL, once with `-H 'Origin: https://example.com'` and once with `-H 'Host: evil.example:9951'`, prints `403` each; the table test of 6.4 checks that no Engine starts (`000`: no connection)
- [ ] 6.4 A table test holds every row of the Examples in design.md, and goes red when the Origin check, the Host check, the 25 MB limit, the 10-minute limit, the queue length of four or the deadline of 30 s plus twice the audio length is changed
- [ ] 6.5 Replaying the fixture of 1.1 against `kesha serve` gets `TranscriptText` and `TranscriptEndpoint`, and Claude Code with `VOICE_STREAM_BASE_URL` puts dictated text into the prompt on the maintainer's Mac
- [ ] 6.6 Orca with Speech Model → OpenAI-compatible at the local URL inserts dictated text
- [ ] 6.7 The latency table of 4.1 is in design.md D4 for CoreML, Linux ONNX and GigaAM, measured against the endpoint window task 1.1 captured
- [ ] 6.8 `bunx openspec validate kesha-serve --strict` passes, and the spec is synced and archived
