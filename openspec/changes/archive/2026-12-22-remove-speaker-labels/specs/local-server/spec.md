## MODIFIED Requirements

### Requirement: `kesha <file>` runs on a running `kesha serve`

While `kesha serve` runs, `kesha <file>` SHALL get its Transcription from the Resident Engine, with the output of a run without the server. When the server gives anything but a success, `kesha` SHALL run an Engine of its own. `--no-server`, debug output and files over 2 MB SHALL not use the server.

#### Scenario: Maks transcribes a voice note

- GIVEN `kesha serve` runs and its Resident Engine holds the models
- WHEN Maks runs `kesha note.ogg`
- THEN stdout holds the text a run with `--no-server` prints
- AND the Resident Engine answered it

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

> *Technical Note — `src/engine.ts::transcribeEngine` and `transcribeEngineWithSegments` share the function that tries the server (design D5).*
