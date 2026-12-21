# Local Server Specification

## Purpose

`kesha serve` answers OpenAI's transcription endpoint on 127.0.0.1, so a dictation app such as Orca runs the usual Transcription through it: one at a time, with the same model routing as `kesha <file>`, and refusing what a local page or another host could send.

## Requirements

### Requirement: `kesha serve` listens on 127.0.0.1 until it is stopped

`kesha serve` SHALL listen on `127.0.0.1` at `--port` (default 9950) and print one line with `http://127.0.0.1:<port>/v1`, after checking that the Engine starts. Any other path SHALL get 404. It SHALL refuse to start with `E_ENGINE_SPAWN` when the Engine is missing and with `E_INVALID_ARG` when the port is taken. On SIGINT or SIGTERM it SHALL stop any running Engine and exit as `kesha` does on a signal.

#### Scenario: Maks starts the server

- GIVEN Maks ran `kesha install`
- WHEN Maks runs `kesha serve`
- THEN stderr shows a line with `http://127.0.0.1:9950/v1`
- AND nothing listens on any address but `127.0.0.1`

#### Scenario: An endpoint Kesha does not serve

- WHEN Sona sends `GET /v1/models`
- THEN the answer is 404

#### Scenario: The port is taken

- GIVEN another program listens on `127.0.0.1:9950`
- WHEN Maks runs `kesha serve`
- THEN it exits 2 with `E_INVALID_ARG` and a message naming `--port`

#### Scenario: The Engine is missing

- GIVEN the Engine is not installed
- WHEN Ira runs `kesha serve`
- THEN it exits 1 with `E_ENGINE_SPAWN` and a hint naming `kesha install`, and listens on nothing

#### Scenario: Ctrl-C during a Transcription

- GIVEN a Transcription is running for a client
- WHEN Maks presses Ctrl-C
- THEN the Engine is stopped and `kesha serve` exits 130

> *Technical Note — new command in `src/serve/`, registered in `src/cli/dispatch.ts` next to `mcp` (`dispatch.ts:29`). The Engine check reuses `validateTranscribeRequest` (`src/transcribe.ts:143`); signals follow process-lifecycle.*

### Requirement: The OpenAI transcription endpoint answers with the routed text

`POST /v1/audio/transcriptions` SHALL take a multipart form with the audio in `file`, run a Transcription with Language detection (audio), and answer `{"text": …}`. A `response_format` other than `json` and a form without `file` SHALL get 400, and a Transcription error SHALL get its message and Error code in OpenAI's error shape. The `language` and `model` fields SHALL not change the model picked.

#### Scenario: Orca dictates in Russian

- GIVEN Maks installed GigaAM and set Orca's speech model to OpenAI-compatible at `http://127.0.0.1:9950/v1`
- WHEN Orca uploads a 3 s Russian WAV with `model=kesha` and `language=en`
- THEN the answer is 200 with `{"text": …}` holding the Russian text
- AND the Transcription ran on GigaAM

#### Scenario: Another response format

- WHEN Sona posts a WAV with `response_format=text`
- THEN the answer is 400 with `{"error":{"message":"response_format text is not supported; use json"}}` and no Engine starts

#### Scenario: Not audio

- WHEN Sona posts a text file in `file`
- THEN the answer is 400 with `{"error":{"message": …, "code":"E_BAD_AUDIO"}}`

#### Scenario: No file

- WHEN Sona posts a form without `file`
- THEN the answer is 400 with `{"error":{"message":"POST a form with the audio in \`file\`"}}` and no Engine starts

> *Technical Note — the handler calls `transcribeWithSegments(path, { langId: true, signal })` (`src/transcribe.ts:155`) on a temp file in a `0700` directory, removed in `finally`; the shape follows the #1812 bridge.*

### Requirement: Requests from web pages and unknown hosts are refused before any work

The server SHALL answer 403, before reading a body or starting an Engine, to any request that carries an `Origin` header or whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>`. It SHALL never write the `Authorization` header, the query string or a transcript to its log, and SHALL pass none of them to the Engine.

#### Scenario: A web page tries the endpoint

- GIVEN Maks has `kesha serve` running and opens a page that posts audio to `http://127.0.0.1:9950/v1/audio/transcriptions`
- WHEN the browser sends the request with `Origin: https://example.com`
- THEN the answer is 403 and no Engine starts

#### Scenario: DNS rebinding

- WHEN a request arrives with `Host: evil.example:9950`
- THEN the answer is 403

#### Scenario: The token stays out of the log

- GIVEN a client posts an upload with `Authorization: Bearer <token>`
- WHEN the request ends
- THEN neither the token nor the transcript appears in the server's output

> *Technical Note — one check in `src/serve/` before routing; the `Origin` check is the #1812 bridge's, the Host check is new (consult c-2c7dbaa2b187).*

### Requirement: One Transcription runs at a time, and a request has limits

The server SHALL run one Transcription at a time, each in its own Engine subprocess, and keep the other requests waiting in arrival order. A request SHALL be stopped, with its Engine, when its client disconnects. Audio over 25 MB SHALL get 413.

#### Scenario: Two clients at once

- GIVEN Orca's upload is being transcribed
- WHEN Sona posts another upload
- THEN Sona's audio is transcribed after Orca's, and both get their text
- AND each ran in an Engine subprocess of its own, and none is left when both are done

#### Scenario: The client disconnects mid-run

- GIVEN a Transcription runs for an upload
- WHEN the client closes the connection
- THEN its Engine is stopped and the next waiting request starts

#### Scenario: An over-long upload

- WHEN Sona posts a 26 MB file
- THEN the answer is 413 before the Engine starts

> *Technical Note — in `src/serve/`; the abort goes through the `signal` that `transcribeWithSegments` already takes (`src/transcribe.ts:166`), so the process-tree kill of process-lifecycle applies.*

### Requirement: Each request leaves one log line

The server SHALL write one line to stderr per upload that reaches the Engine queue: protocol, model, routing reason, audio language, audio length (from a WAV header, `?` otherwise), time waiting and time in the Engine, or the Error code when it failed; `warnings=<count>` when the Engine left out a segment it could not read, without the text. A request refused before the queue leaves no line: the response carries its reason.

#### Scenario: Maks checks how a note was routed

- WHEN Orca's 3 s Russian upload is transcribed
- THEN stderr shows `serve: http model=gigaam reason=audio lang=ru audio=3.0s wait=0ms run=` followed by the milliseconds

#### Scenario: A failed request

- WHEN an upload fails with `E_BAD_AUDIO`
- THEN stderr shows `serve: http error=E_BAD_AUDIO` with the audio length and the times

> *Technical Note — fields from `RoutedTranscription.asr` and `audioLanguage` (`src/transcribe.ts:183-186`).*
