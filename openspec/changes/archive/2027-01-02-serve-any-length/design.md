## Shape

```mermaid
flowchart TD
  F["kesha &lt;file&gt;"] --> B{"server busy?"}
  B -- no --> R["Resident Engine"]
  B -- yes --> O["an Engine of its own"]
  U["upload (Orca)"] --> Q["queue of uploads"]
  Q --> W{"a file runs?"}
  W -- no --> R
  W -- yes --> S["second Engine,<br/>gone when no upload is left"]
```

## Data

Nothing is stored. The server holds one more `ResidentEngine` object, empty most of the time. While an upload runs beside a file, the models are in memory twice: at most 1.1 GB more on Linux (#1833). The file's bytes pass through memory on both sides, so the 128 MB ceiling bounds them. 128 MB is 23 minutes of 48 kHz mono WAV, or about 12 hours of 24 kbit/s Opus.

## Decisions

**D1. A second `ResidentEngine`, not a process per upload and not a takeover.** A process per upload would load the models again for each upload of a queue. Taking the Resident Engine away from the file would start the file from the beginning in another Engine.

**D2. A file holds the Resident Engine from the moment the server admits it,** before its bytes arrive. An upload that comes in between goes to the second Engine.

**D3. Uploads keep one queue among themselves,** and each picks its Engine when its turn comes: the second one while a file runs, else the Resident Engine. A file skips that queue: it is admitted only when nothing else is open. So the server runs at most two Engines, with no check for it.

**D4. The second Engine is a `ResidentEngine` with keep-alive 0,** which exists already: it stops as soon as no upload runs or waits. `kesha stop`, and so `kesha install`, stops both, or an upload that waits would run on models the install has replaced. `kesha ps` keeps showing the Resident Engine only.

**D5. The CLI compares the size before it sends.** Above 128 MB the socket answers 413, but by then the CLI has read the whole file: a 1 GB file took its memory from 0.8 to 2.2 GB in a probe on Bun 1.5.0. The socket keeps Bun's own 128 MB; a file a few hundred bytes under it gets 413 for its form and runs in an Engine of its own.

**D6. The request to the server has no time limit.** Bun's `fetch` gives up after 300 s without an answer, and the CLI would then transcribe the file a second time.

## Examples

"Own Engine" means `kesha` started one: the fake Engine logs a cold `transcribe`.

| Input | Expected |
|---|---|
| free server, `kesha` on a 2,097,153-byte WAV | answered by the Resident Engine, no own Engine |
| free server, a file of 128 MB and 1 byte | own Engine; no request reaches the socket |
| an upload runs, then `kesha <file>` | own Engine at once, as today |
| `kesha <file>` runs, then an upload | the upload gets its text while the file still runs; the file then gets its own |
| a file is admitted and its body is still open, then an upload | the upload gets its text from the second Engine; the body then ends and the file gets its own from the Resident Engine |
| `kesha <file>` runs, then two uploads at once | both run one after the other in one second Engine |
| `kesha <file>` runs, an upload is answered | the second Engine exits; the Resident Engine stays |
| `kesha <file>` ends while an upload runs in the second Engine, then another upload | the other upload runs in the Resident Engine after the first |
| `kesha <file>` runs beside an upload, Ctrl-C on `kesha` | the Resident Engine stops, the upload gets its text |
| `kesha <file>` runs beside an upload, the upload's client disconnects | the second Engine stops, the file gets its text |
| `kesha <file>` and an upload run, a second upload waits, `kesha stop` | prints `stopped`; all three get their text, the second upload from a new Engine |
