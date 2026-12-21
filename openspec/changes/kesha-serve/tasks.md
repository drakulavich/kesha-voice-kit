## 1. The core

- [ ] 1.1 `kesha serve` with `--port`, the start checks, the Origin and Host checks, the queue with its aborts on disconnect, the 25 MB limit, and the log line

## 2. The OpenAI endpoint

- [ ] 2.1 `POST /v1/audio/transcriptions` with `json`; `scripts/orca-bridge.ts`, if merged, removed and `docs/orca.md` pointed at `kesha serve`

## 3. Latency

- [ ] 3.1 A script that posts 10 s and 60 s dictations to the endpoint and prints p50 and p95 from the end of the upload to the answer; its results for CoreML, the Linux ONNX Engine in CI and GigaAM go into design.md D3, and a miss of the 10 s budget files the warm-Engine issue

## 4. Docs

- [ ] 4.1 `docs/serve.md` with the Orca setup, README, CHANGELOG, completions

## 5. Definition of Done

What each command prints today is in brackets.

- [ ] 5.1 `kesha serve --port 9951` prints a line with `http://127.0.0.1:9951/v1` (`error [E_INVALID_ARG]: unknown command 'serve'`)
- [ ] 5.2 With it running, `curl -s -F file=@tests/fixtures/benchmark/02-apia-stolitsa-samoa.ogg http://127.0.0.1:9951/v1/audio/transcriptions | jq -r .text` prints the Russian text (`curl` fails to connect)
- [ ] 5.3 `curl -s -o /dev/null -w '%{http_code}\n' -F file=@tests/fixtures/benchmark/02-apia-stolitsa-samoa.ogg` to the same URL, once with `-H 'Origin: https://example.com'` and once with `-H 'Host: evil.example:9951'`, prints `403` each; the table test of 5.4 checks that no Engine starts (`000`: no connection)
- [ ] 5.4 A table test holds every row of the Examples in design.md, and goes red when the Origin check, the Host check, the 25 MB limit or the one-at-a-time order is changed
- [ ] 5.5 Orca with Speech Model → OpenAI-compatible at the local URL inserts dictated text
- [ ] 5.6 The latency table of 3.1 is in design.md D3 for CoreML, Linux ONNX and GigaAM
- [ ] 5.7 `bunx openspec validate kesha-serve --strict` passes, and the spec is synced and archived (`openspec/specs/local-server/` does not exist)
