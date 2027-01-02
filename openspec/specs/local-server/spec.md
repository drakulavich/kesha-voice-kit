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

> *Technical Note — new command in `src/serve/`, registered in `src/cli/dispatch.ts` next to `mcp`. The Engine check reuses `src/transcribe.ts::validateTranscribeRequest`; signals follow process-lifecycle.*

### Requirement: The OpenAI transcription endpoint answers with the routed text

`POST /v1/audio/transcriptions` SHALL take a multipart form with the audio in `file`, run a Transcription on the model `KESHA_ASR` names, or else on the one `kesha <file>` would pick, with Language detection (audio) in the same cases, and answer `{"text": …}`. A `response_format` other than `json` and a form without `file` SHALL get 400, and a Transcription error SHALL get its message and Error code in OpenAI's error shape. The `language` and `model` fields SHALL not change the model picked.

#### Scenario: Orca dictates in Russian

- GIVEN Maks installed GigaAM and set Orca's speech model to OpenAI-compatible at `http://127.0.0.1:9950/v1`
- WHEN Orca uploads a 3 s Russian WAV with `model=kesha` and `language=en`
- THEN the answer is 200 with `{"text": …}` holding the Russian text
- AND the Transcription ran on GigaAM

#### Scenario: Maks dictates only in Russian

- GIVEN `KESHA_ASR=gigaam kesha serve` runs and GigaAM is installed
- WHEN Orca uploads a 3 s Russian WAV as the first request
- THEN the answer holds the Russian text, and the log line has `model=gigaam reason=asked` and no `lang=`
- AND `kesha ps` lists `gigaam` without `lang-id`

#### Scenario: Only Parakeet is installed

- GIVEN neither GigaAM nor Cohere is installed
- WHEN Orca uploads a 3 s Russian WAV
- THEN the answer holds Parakeet's text and no Language detection (audio) runs
- AND the log line has `model=parakeet reason=default` and no `lang=`

#### Scenario: Another response format

- WHEN Sona posts a WAV with `response_format=text`
- THEN the answer is 400 with `{"error":{"message":"response_format text is not supported; use json"}}` and no Engine starts

#### Scenario: Not audio

- WHEN Sona posts a text file in `file`
- THEN the answer is 400 with `{"error":{"message": …, "code":"E_BAD_AUDIO"}}`

#### Scenario: No file

- WHEN Sona posts a form without `file`
- THEN the answer is 400 with `{"error":{"message":"POST a form with the audio in \`file\`"}}` and no Engine starts

> *Technical Note — the handler sends the flags of the model `KESHA_ASR` names, or `--asr auto`, never `--lang-id`, to `src/serve/resident.ts::ResidentEngine` on a temp file in a `0700` directory, removed in `finally`; the shape follows the #1812 bridge.*

### Requirement: Requests from web pages and unknown hosts are refused before any work

The server SHALL answer 403, before reading a body or starting an Engine, to any request that carries an `Origin` header, and to a TCP request whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>`. A request on the Unix socket SHALL pass with any `Host`. It SHALL never write the `Authorization` header, the query string or a transcript to its log, and SHALL pass none of them to the Engine.

#### Scenario: A web page tries the endpoint

- GIVEN Maks has `kesha serve` running and opens a page that posts audio to `http://127.0.0.1:9950/v1/audio/transcriptions`
- WHEN the browser sends the request with `Origin: https://example.com`
- THEN the answer is 403 and no Engine starts

#### Scenario: DNS rebinding

- WHEN a request arrives with `Host: evil.example`
- THEN the answer is 403

#### Scenario: The socket takes any Host

- WHEN Maks runs `curl --unix-socket <serve.sock> http://kesha/api/ps`
- THEN the answer is 200, though curl sent `Host: kesha`

#### Scenario: A web page header on the socket

- WHEN a request on the socket carries `Origin: https://example.com`
- THEN the answer is 403

#### Scenario: The token stays out of the log

- GIVEN a client posts an upload with `Authorization: Bearer <token>`
- WHEN the request ends
- THEN neither the token nor the transcript appears in the server's output

> *Technical Note — one check in `src/serve/` before routing; the `Origin` check is the #1812 bridge's, the Host check is new (consult c-2c7dbaa2b187). The socket is `0600` to its user, and a Unix socket has no host name to rebind, so only the Origin check runs there.*

### Requirement: One Transcription runs at a time, and a request has limits

The server SHALL run uploads one at a time in arrival order, in its Resident Engine unless a file from `kesha` holds it. A request whose client disconnects while it waits SHALL leave the queue. A request whose client disconnects while it runs SHALL be stopped together with its Engine, and the next waiting request SHALL start a new one. A client that disconnects after its answer SHALL stop nothing. An upload over 25 MB SHALL get 413.

#### Scenario: Two clients at once

- GIVEN Orca's upload is being transcribed
- WHEN Sona posts another upload
- THEN Sona's audio is transcribed after Orca's, and both get their text
- AND both ran in the same Resident Engine process

#### Scenario: The client disconnects mid-run

- GIVEN a Transcription runs for an upload and Sona's upload waits
- WHEN the first client closes the connection
- THEN the Resident Engine's process tree is stopped
- AND Sona's upload gets its text from a new Resident Engine

#### Scenario: A waiting client disconnects

- GIVEN Orca's upload runs and Sona's waits
- WHEN Sona closes the connection
- THEN Sona's upload leaves the queue and Orca's upload gets its text from the same Engine

#### Scenario: A client leaves after its answer

- GIVEN Orca's upload was answered and Sona's upload now runs in the same Engine
- WHEN Orca closes its connection
- THEN Sona's upload gets its text and the Engine process is the same

#### Scenario: An over-long upload

- WHEN Sona posts a 26 MB file
- THEN the answer is 413 before the Engine starts

> *Technical Note — in `src/serve/`; the queue is `oneAtATime` in `src/serve/server.ts`, and the abort of a running request kills the Resident Engine through the process-tree kill of process-lifecycle (`src/engine/spawn.ts::runEngineProcess`). The Resident Engine itself is new in `src/serve/`.*

### Requirement: Each request leaves one log line

The server SHALL write one line to stderr per upload that reaches the Engine queue: `http`, or `file` for `kesha <file>`, model, routing reason, audio language when it was detected, audio length (from a WAV header, `?` otherwise), time waiting and time in the Engine, or the Error code when it failed; `warnings=<count>` when the Engine warned, without the text. A request refused before the queue leaves no line: the response's status and message carry its reason.

#### Scenario: Maks checks how a note was routed

- WHEN Orca's 3 s Russian upload is transcribed
- THEN stderr shows `serve: http model=gigaam reason=audio lang=ru audio=3.0s wait=0ms run=` followed by the milliseconds

#### Scenario: The detection the routing needs fails

- GIVEN GigaAM is installed and the lang-id model cannot read an upload
- WHEN the upload is transcribed
- THEN the line has `model=parakeet reason=default`, no `lang=`, and `warnings=1`

#### Scenario: A failed request

- WHEN an upload fails with `E_BAD_AUDIO`
- THEN stderr shows `serve: http error=E_BAD_AUDIO` with the audio length and the times

> *Technical Note — fields from `RoutedTranscription.asr` and `audioLanguage` (`src/transcribe.ts::RoutedTranscription`).*

### Requirement: The Resident Engine stays for the keep-alive after the last request

`kesha serve` SHALL keep its Resident Engine for `--keep-alive` after the queue empties: `KESHA_KEEP_ALIVE` when the flag is absent, `5m` when both are. Then the Engine SHALL exit while the server keeps listening. `0` SHALL stop it as soon as the queue empties, and a negative value SHALL keep it until the server stops. A request in time SHALL reuse it. An invalid duration SHALL exit 2 with `E_INVALID_ARG`.

#### Scenario: Maks dictates twice in a minute

- GIVEN Maks runs `kesha serve` and Orca uploads a 3 s Russian WAV
- WHEN Orca uploads another one 30 s later
- THEN the same Engine process answers, with no `loading the speech model` progress event

#### Scenario: The keep-alive runs out

- GIVEN Ira runs `KESHA_KEEP_ALIVE=10s kesha serve` and posts one upload
- WHEN 11 s pass with no request
- THEN the Engine process is gone and `kesha ps` prints `no model loaded`
- AND the next upload still gets its text

#### Scenario: Keep-alive zero

- GIVEN Ira runs `kesha serve --keep-alive 0`
- WHEN one upload is answered
- THEN no Engine process is left

#### Scenario: Keep-alive zero with a request waiting

- GIVEN Ira runs `kesha serve --keep-alive 0`
- WHEN a second upload arrives while the first runs
- THEN both are answered by the same Engine process, which exits after the second

#### Scenario: The flag outranks the variable

- GIVEN `KESHA_KEEP_ALIVE=10s`
- WHEN Maks runs `kesha serve --keep-alive 1h` and posts one upload
- THEN `kesha ps` shows UNTIL near 1h from now

#### Scenario: A negative keep-alive

- GIVEN Maks runs `kesha serve --keep-alive -1` and posts one upload
- WHEN Maks runs `kesha ps` an hour later
- THEN UNTIL reads `forever` and the same Engine process answers the next upload

#### Scenario: A bad duration

- WHEN Maks runs `kesha serve --keep-alive 5x`
- THEN it exits 2 with `E_INVALID_ARG` naming `--keep-alive`, and listens on nothing

#### Scenario: The Mac slept past the keep-alive

- GIVEN the keep-alive is 5m and the Mac slept for an hour with an idle Resident Engine
- WHEN Orca uploads after the wake
- THEN the upload gets its text from a new Engine process

> *Technical Note — the timer and the deadline in `src/serve/`; durations as Ollama's `keep_alive` (design D2). The cold path is the `transcribeRouted` call in `src/serve/server.ts`.*

### Requirement: A failed request on the Resident Engine fails alone

A request that fails in the Resident Engine with an Error code SHALL get that code, and the Engine SHALL answer the next request. An Engine that exits during a request SHALL fail only that request, which SHALL not be retried. The next request SHALL start a new Engine. An Engine that exits while idle SHALL be replaced at the next request, as SHALL one whose binary was replaced since it started.

#### Scenario: Not audio, then audio

- GIVEN a Resident Engine is idle
- WHEN Sona posts a text file and then a WAV
- THEN the first answer is 400 with `E_BAD_AUDIO`, and the second is 200 with its text from the same Engine process

#### Scenario: The Engine crashes mid-request

- GIVEN a request runs in the Resident Engine
- WHEN the Engine is killed by SIGKILL
- THEN that request gets 500 with `E_INTERNAL` naming the signal
- AND the next upload gets its text from a new Engine

#### Scenario: The Engine dies while idle

- GIVEN a Resident Engine is idle
- WHEN it is killed by SIGKILL and Orca uploads
- THEN the upload gets its text from a new Engine

#### Scenario: An upgrade while the Engine is idle

- GIVEN a Resident Engine is idle
- WHEN `kesha install` replaces the Engine binary and Orca uploads
- THEN the old Engine is stopped and the upload runs on the new binary

> *Technical Note — the binary check reuses the describe cache's key, path, inode, size and `ctimeMs` (`src/engine.ts::fileIdentity`), and its test of a binary replaced with its `mtime` restored; the exit cause is `src/engine/spawn.ts::engineExitCause`.*

### Requirement: A private socket serves `kesha ps` and `kesha stop`

`kesha serve` SHALL also listen on `serve.sock`, a `0600` socket, and remove the file on SIGINT or SIGTERM. `kesha ps` SHALL show every model the Resident Engine holds, its memory and time left, or `no model loaded`. `kesha stop` SHALL stop it after its running request, and the server keeps listening. With no server, both SHALL print `kesha serve is not running` and exit 0. A live socket, or a path too long for one, SHALL fail the start with `E_INVALID_ARG`. A stale one SHALL be removed.

#### Scenario: Maks checks what is loaded

- GIVEN `kesha serve` answered a 3 s Russian upload a minute ago
- WHEN Maks runs `kesha ps`
- THEN it prints a row with `gigaam, lang-id`, the Engine's memory, and UNTIL near 4m from now

#### Scenario: A model that only helped to route

- GIVEN `kesha serve` answered a short Russian upload whose language detection was unsure, so Parakeet read its opening and GigaAM transcribed it
- WHEN Maks runs `kesha ps`
- THEN the row shows `parakeet, gigaam, lang-id`

#### Scenario: Maks frees the memory

- GIVEN a Resident Engine is idle
- WHEN Maks runs `kesha stop`
- THEN it prints `stopped`, the Engine process is gone, and the next upload still gets its text

#### Scenario: No server

- GIVEN no `kesha serve` runs
- WHEN Ira runs `kesha ps`
- THEN it prints `kesha serve is not running` and exits 0

#### Scenario: Control stays off TCP

- WHEN Sona sends `GET /api/ps` to `127.0.0.1:9950`
- THEN the answer is 404

#### Scenario: Maks stops a busy Engine

- GIVEN Orca's upload runs in the Resident Engine
- WHEN Maks runs `kesha stop`, then `kesha ps`, then `kesha stop` again
- THEN each `kesha stop` prints `stopped` at once, and `kesha ps` shows UNTIL `stopping`
- AND Orca's upload gets its text, after which the Engine process is gone

#### Scenario: Ctrl-C with an idle Engine

- GIVEN a Resident Engine is idle
- WHEN Maks presses Ctrl-C
- THEN the Engine is stopped, `serve.sock` is removed, and `kesha serve` exits 130

#### Scenario: A socket left by a killed server

- GIVEN `kesha serve` was killed with SIGKILL and its `serve.sock` remains
- WHEN Maks runs `kesha serve`
- THEN it removes the old file and listens

#### Scenario: A second server

- GIVEN `kesha serve` runs
- WHEN Maks runs `kesha serve --port 9951`
- THEN it exits 2 with `E_INVALID_ARG` naming the socket path

#### Scenario: A socket path too long

- GIVEN `KESHA_HOME` makes the socket path 110 bytes long
- WHEN Ira runs `kesha serve`
- THEN it exits 2 with `E_INVALID_ARG` naming the path, and listens on nothing

> *Technical Note — the models come from `loaded` in the last answer (`src/serve/resident.ts`, engine-contract); `Bun.serve({ unix })` beside the TCP listener in `src/serve/server.ts`; the path resolves through `src/state-paths.ts` (design D8); `ps` and `stop` are new commands in `src/cli/dispatch.ts`. Windows has no socket in this change.*

### Requirement: `kesha <file>` runs on a running `kesha serve`

While `kesha serve` runs, `kesha <file>` SHALL get its Transcription from the Resident Engine, with the output of a run without the server. When the server gives anything but a success, `kesha` SHALL run an Engine of its own. `--no-server`, debug output and files over 128 MB SHALL not use the server. `kesha` SHALL wait for the answer without a time limit.

#### Scenario: Maks transcribes a voice note

- GIVEN `kesha serve` runs and its Resident Engine holds the models
- WHEN Maks runs `kesha note.ogg`
- THEN stdout holds the text a run with `--no-server` prints
- AND the Resident Engine answered it

#### Scenario: A long Raycast dictation

- GIVEN `kesha serve` is free and its Resident Engine holds the models
- WHEN Maks dictates for five minutes in Raycast, a 48 kHz WAV of 28.8 MB
- THEN the Resident Engine answers it and no other Engine starts

#### Scenario: A file over the ceiling

- GIVEN `kesha serve` is free
- WHEN Ira runs `kesha` on a 200 MB WAV
- THEN an Engine of its own transcribes it, and the server logs nothing

#### Scenario: Not audio

- GIVEN `kesha serve` runs
- WHEN Ira runs `kesha notes.txt`
- THEN stderr shows `E_BAD_AUDIO` naming `notes.txt` and the exit code is 1, as without the server

#### Scenario: The Engine dies mid-run

- GIVEN `kesha note.ogg` runs in the Resident Engine
- WHEN that Engine is killed by SIGKILL
- THEN an Engine of its own transcribes the file, and the exit code is 0

#### Scenario: Ira keeps a run off the server

- GIVEN `kesha serve` runs
- WHEN Ira runs `kesha --no-server note.ogg`
- THEN an Engine of its own transcribes it, and the server logs nothing

#### Scenario: Ctrl-C

- GIVEN `kesha note.ogg` runs in the Resident Engine
- WHEN Maks presses Ctrl-C
- THEN `kesha` exits 130 without starting an Engine, and the server keeps listening

> *Technical Note — `src/engine.ts::transcribeEngine` tries the server first, in `runOnServer` (design D5).*

### Requirement: The server refuses a file from `kesha` when it is busy or not the same

On the Unix socket only, `kesha serve` SHALL transcribe a file for `kesha <file>`. It SHALL refuse it at once, without queueing it, while another request has no answer yet, and when the CLI version, Engine binary, Model cache or home directory differ from its own.

#### Scenario: A dictation is running

- GIVEN Orca's upload runs in the Resident Engine
- WHEN Maks runs `kesha note.ogg`
- THEN an Engine of its own transcribes it, and Orca's upload gets its text

#### Scenario: Another Model cache

- GIVEN `kesha serve` runs with the default Model cache
- WHEN Ira runs `KESHA_CACHE_DIR=/tmp/other kesha note.ogg`
- THEN the run uses `/tmp/other`

#### Scenario: The route stays off TCP

- WHEN Sona posts to `http://127.0.0.1:9950/api/transcribe`
- THEN the answer is 404

> *Technical Note — a route beside `/api/ps` in `src/serve/server.ts::handle`; the identity adds to `src/engine.ts::fileIdentity` (design Data).*

### Requirement: `kesha install` frees the models a running server holds

After it changed the Engine or a model, `kesha install` SHALL stop the Resident Engine of a running `kesha serve` as `kesha stop` does. Without a server it SHALL finish as it does today.

#### Scenario: Maks adds GigaAM

- GIVEN a Resident Engine is idle
- WHEN Maks runs `kesha install --gigaam`
- THEN that Engine exits, and the next upload gets its text from a new one

#### Scenario: No server runs

- GIVEN no `kesha serve` runs
- WHEN Maks runs `kesha install`
- THEN the output does not mention `kesha serve`

> *Technical Note — `src/serve/socket.ts::askServer` with `/api/stop`, from `src/cli/install.ts`.*

### Requirement: `kesha serve --install` names the speech model of the service

With GigaAM installed, `kesha serve --install` SHALL print on stderr, after the line that names the service, `kesha serve: speech model: <model>` with the model `KESHA_ASR` names, or `kesha serve: speech model: picked by language` when it is unset or empty. Without GigaAM or with `--quiet` it SHALL print neither.

#### Scenario: Maks installs the service with GigaAM named

- GIVEN GigaAM is installed and `KESHA_ASR=gigaam` is set
- WHEN Maks runs `kesha serve --install`
- THEN stderr has `kesha serve: speech model: gigaam`

#### Scenario: Maks installs the service without naming a model

- GIVEN GigaAM is installed and `KESHA_ASR` is not set
- WHEN Maks runs `kesha serve --install`
- THEN stderr has `kesha serve: speech model: picked by language`

#### Scenario: Ira has no GigaAM

- GIVEN only Parakeet is installed
- WHEN Ira runs `kesha serve --install`
- THEN the output names the service and its URL, and no speech model

#### Scenario: Ira installs the service quietly

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --quiet serve --install`
- THEN the output names the service and its URL, and no speech model

> *Technical Note — `src/cli/serve.ts`; the model comes from `src/asr-routing.ts::resolveAsr`, and whether GigaAM is installed from `asr.models` of the Engine's `describe`.*

### Requirement: An upload does not wait for a file from `kesha`

From the moment the server accepts a file from `kesha <file>` until it answers it, an upload SHALL run in a second Engine at once, and further uploads SHALL wait only for uploads. The server SHALL run no more than these two Engines. The second Engine SHALL stop when no upload runs or waits, and `kesha stop` SHALL stop it after its running request, as it does the Resident Engine.

#### Scenario: Orca dictates during a long file

- GIVEN `kesha meeting.ogg` runs in the Resident Engine
- WHEN Orca uploads a dictation
- THEN Orca gets its text before the meeting is done, and the meeting's text is complete
- AND afterwards only the Resident Engine is left

#### Scenario: Orca dictates while the file is still being sent

- GIVEN the server accepted `kesha meeting.ogg` and has not received all of its bytes
- WHEN Orca uploads a dictation
- THEN Orca gets its text from the second Engine before the rest of the file arrives

#### Scenario: Two dictations during a long file

- GIVEN `kesha meeting.ogg` runs in the Resident Engine
- WHEN Orca and Sona upload at the same time
- THEN both get their text from one second Engine, one after the other

#### Scenario: Maks stops both

- GIVEN `kesha meeting.ogg` and Orca's upload run, and Sona's upload waits
- WHEN Maks runs `kesha stop`
- THEN it prints `stopped`, and each Engine exits after its running request
- AND Sona's upload gets its text from a new Engine

#### Scenario: Ctrl-C on the long file

- GIVEN `kesha meeting.ogg` and Orca's upload run
- WHEN Maks presses Ctrl-C in the terminal of `kesha meeting.ogg`
- THEN the Resident Engine stops and Orca's upload gets its text

> *Technical Note — a second `ResidentEngine` in `src/serve/server.ts`; the uploads' queue stays `oneAtATime` (design D1-D4).*
