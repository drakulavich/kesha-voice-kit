## MODIFIED Requirements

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

## ADDED Requirements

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
