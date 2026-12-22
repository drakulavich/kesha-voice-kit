## ADDED Requirements

### Requirement: `kesha <file>` runs on a running `kesha serve`

While `kesha serve` runs, `kesha <file>` SHALL get its Transcription from the Resident Engine, with the output and exit code of a run without the server. It SHALL use an Engine of its own when the server does not answer with a success, and for `--no-server`, `--speakers`, debug output and files over 2 MB.

#### Scenario: Maks transcribes a voice note

- GIVEN `kesha serve` runs and its Resident Engine holds the models
- WHEN Maks runs `kesha note.ogg`
- THEN stdout holds the text a run with `--no-server` prints
- AND the Resident Engine answered it

#### Scenario: Ira asks for segments

- GIVEN `kesha serve` runs
- WHEN Ira runs `kesha --json --timestamps note.ogg`
- THEN the JSON equals that of a `--no-server` run except `sttTimeMs`

#### Scenario: Ira keeps a run off the server

- GIVEN `kesha serve` runs
- WHEN Ira runs `kesha --no-server note.ogg`
- THEN an Engine of its own transcribes it, and the server logs nothing

#### Scenario: A long recording

- GIVEN `kesha serve` runs
- WHEN Maks runs `kesha lecture.m4a` on a file over 2 MB
- THEN an Engine of its own transcribes it, and a dictation posted meanwhile does not wait for it

#### Scenario: Not audio

- GIVEN `kesha serve` runs
- WHEN Ira runs `kesha notes.txt`
- THEN stderr shows `E_BAD_AUDIO` naming `notes.txt` and the exit code is 1, as without the server

#### Scenario: The server dies mid-run

- GIVEN `kesha note.ogg` runs in the Resident Engine
- WHEN `kesha serve` is killed by SIGKILL
- THEN an Engine of its own transcribes the file, and the exit code is 0

#### Scenario: Ctrl-C

- GIVEN `kesha note.ogg` runs in the Resident Engine
- WHEN Maks presses Ctrl-C
- THEN `kesha` exits 130 without starting an Engine, and the server keeps listening

> *Technical Note — `src/engine.ts::transcribeEngine` and `transcribeEngineWithSegments` share the function that tries the server (design D7); `--speakers` is refused by `rust/src/transcribe_loop.rs::parse`.*

### Requirement: The server takes a file from `kesha` only when it is free and runs the same Engine

On the Unix socket only, `kesha serve` SHALL take a file of up to 2 MB from `kesha <file>` when no request runs or waits and both sides have the same CLI version, Engine binary, Model cache and home directory. Otherwise it SHALL refuse it at once instead of queueing it. `kesha <file>` SHALL send the file only after the server has shown within 1 s that these are the same.

#### Scenario: A dictation is running

- GIVEN Orca's upload runs in the Resident Engine
- WHEN Maks runs `kesha note.ogg`
- THEN the server refuses it, an Engine of its own transcribes it, and Orca's upload gets its text

#### Scenario: Another Model cache

- GIVEN `kesha serve` runs with the default Model cache
- WHEN Ira runs `KESHA_CACHE_DIR=/tmp/other kesha note.ogg`
- THEN no file reaches the server and the run uses `/tmp/other`

#### Scenario: A server that hangs

- GIVEN a program listens on `serve.sock` and answers nothing
- WHEN Maks runs `kesha note.ogg`
- THEN after 1 s an Engine of its own transcribes the file

#### Scenario: The route stays off TCP

- WHEN Sona posts to `http://127.0.0.1:9950/api/transcribe`
- THEN the answer is 404

> *Technical Note — a route beside `/api/ps` in `src/serve/server.ts::handle`; the identity is in the answer of `/api/ps` and adds the CLI version, the home directory and `src/paths.ts::keshaCacheDir` to `src/engine.ts::fileIdentity` (design D5).*

### Requirement: `kesha install` frees the models a running server holds

After it changed the Engine or a model, `kesha install` SHALL stop the Resident Engine of a running `kesha serve` as `kesha stop` does, so the next request loads what is on disk. Without a server, or with one that does not answer within 1 s, it SHALL finish as it does today.

#### Scenario: Maks adds GigaAM

- GIVEN a Resident Engine is idle
- WHEN Maks runs `kesha install --gigaam`
- THEN that Engine exits, and the next upload gets its text from a new one

#### Scenario: No server runs

- GIVEN no `kesha serve` runs
- WHEN Maks runs `kesha install`
- THEN the output does not mention `kesha serve`

> *Technical Note — `src/serve/socket.ts::askServer` with `/api/stop`, from `src/cli/install.ts`.*

## MODIFIED Requirements

### Requirement: One Transcription runs at a time, and a request has limits

The server SHALL run one Transcription at a time in its Resident Engine and keep the other uploads waiting in arrival order. A request whose client disconnects while it waits SHALL leave the queue. A request whose client disconnects while it runs SHALL be stopped together with the Resident Engine, and the next waiting request SHALL start a new one. A client that disconnects after its answer SHALL stop nothing. Audio over 25 MB SHALL get 413.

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

The server SHALL write one line to stderr per upload that reaches the Engine queue: `http`, or `file` for `kesha <file>`, model, routing reason, audio language, audio length (from a WAV header, `?` otherwise), time waiting and time in the Engine, or the Error code when it failed; `warnings=<count>` when the Engine left out a segment it could not read, without the text. A request refused before the queue leaves no line: the response's status and message carry its reason.

#### Scenario: Maks checks how a note was routed

- WHEN Orca's 3 s Russian upload is transcribed
- THEN stderr shows `serve: http model=gigaam reason=audio lang=ru audio=3.0s wait=0ms run=` followed by the milliseconds

#### Scenario: A failed request

- WHEN an upload fails with `E_BAD_AUDIO`
- THEN stderr shows `serve: http error=E_BAD_AUDIO` with the audio length and the times

> *Technical Note — fields from `RoutedTranscription.asr` and `audioLanguage` (`src/transcribe.ts::RoutedTranscription`).*
