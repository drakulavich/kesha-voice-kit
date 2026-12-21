## ADDED Requirements

### Requirement: `kesha serve` takes Claude Code's voice_stream over a WebSocket

`kesha serve` SHALL accept a WebSocket upgrade at `/api/ws/speech_to_text/voice_stream`, buffer the binary `linear16` frames until `{"type":"CloseStream"}`, run one Transcription with Language detection (audio) on the whole buffer, and answer `TranscriptText` with the text, then `TranscriptEndpoint`. `KeepAlive`, unknown text frames and the query's `language` SHALL change nothing.

#### Scenario: Maks dictates into Claude Code

- GIVEN Maks runs `kesha serve` and starts `claude` with `VOICE_STREAM_BASE_URL` at it
- WHEN Maks holds the voice key, says a Russian sentence and releases it
- THEN the server answers `TranscriptText` with the Russian text, then `TranscriptEndpoint`
- AND the text appears in Claude Code's prompt

#### Scenario: A stream with no audio

- WHEN a session sends only `KeepAlive` and then `CloseStream`
- THEN the server answers `TranscriptEndpoint` alone and no Engine starts

#### Scenario: The client leaves before it finishes

- GIVEN a session has sent audio frames
- WHEN the client closes the socket before `CloseStream`
- THEN no Engine starts and the buffer is dropped

#### Scenario: The Engine fails

- WHEN the Transcription fails
- THEN the server answers `TranscriptError` with the Kesha Error code and message in `description`

> *Technical Note — the adapter sits beside the HTTP one in `src/serve/` and hands the core a WAV built from the buffer; frame sizes, timings and message shapes come from the captured fixture (design D1).*

### Requirement: The voice_stream session has the HTTP endpoint's limits and checks

The upgrade SHALL get the HTTP endpoint's Origin and Host checks before it is accepted, and its Transcription SHALL wait in the same one-at-a-time queue. Audio past 25 MiB SHALL get `TranscriptError` with `audio_too_long` and a close, before any Engine starts. The `Authorization` value SHALL appear in no output and reach no Engine.

#### Scenario: A web page opens the socket

- WHEN an upgrade arrives with `Origin: https://example.com`
- THEN the answer is 403 and the socket is never opened

#### Scenario: Too much audio

- WHEN a session sends more than 25 MiB of PCM
- THEN the server answers `TranscriptError` with `error_code` `audio_too_long`, closes the socket, and no Engine starts

#### Scenario: The token stays out of the log

- GIVEN Claude Code sends `Authorization: Bearer <token>` on the upgrade
- WHEN the session ends
- THEN neither the token nor the transcript appears in the server's output

#### Scenario: An HTTP upload and a stream at once

- GIVEN an HTTP upload is being transcribed
- WHEN a session sends `CloseStream`
- THEN its Transcription starts after the upload's, and both get their text

#### Scenario: The log names the protocol

- WHEN a 3 s Russian session is transcribed
- THEN stderr shows `serve: ws model=gigaam reason=audio lang=ru audio=3.0s wait=0ms run=` followed by the milliseconds

> *Technical Note — the checks, the queue and the log line are the ones `kesha-serve` added; only the protocol name and the error message shape differ.*
