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

**D3. Uploads keep one queue among themselves,** and each picks its Engine when its turn comes: the second one while a file runs, else the Resident Engine. So the server runs at most two Engines.

**D4. The second Engine has no keep-alive.** It stops as soon as no upload runs or waits. `kesha stop`, and so `kesha install`, stops both. `kesha ps` keeps showing the Resident Engine only.

**D5. The CLI compares the size before it sends.** Above 128 MB the socket answers 413, but by then the CLI has read the whole file: a 1 GB file took its memory from 0.8 to 2.2 GB in a probe on Bun 1.5.0. The CLI and the socket share one constant.

**D6. The request to the server has no time limit.** Bun's `fetch` gives up after 300 s without an answer, and the CLI would then transcribe the file a second time.

## Examples

"Own Engine" means `kesha` started one: the fake Engine logs a cold `transcribe`.

| Input | Expected |
|---|---|
| free server, `kesha` on a 2,097,153-byte WAV | answered by the Resident Engine, no own Engine |
| free server, a file of exactly 128 MB | answered by the Resident Engine |
| free server, a file of 128 MB and 1 byte | own Engine; the server logs nothing |
| an upload runs, then `kesha <file>` | own Engine at once, as today |
| `kesha <file>` runs, then an upload | the upload gets its text while the file still runs; the file then gets its own |
| `kesha <file>` runs, then two uploads at once | both run one after the other in one second Engine |
| `kesha <file>` runs, an upload is answered | the second Engine exits; the Resident Engine stays |
| `kesha <file>` ends while an upload runs in the second Engine, then another upload | the other upload runs in the Resident Engine after the first |
| `kesha <file>` runs beside an upload, Ctrl-C on `kesha` | the Resident Engine stops, the upload gets its text |
| `kesha <file>` runs beside an upload, the upload's client disconnects | the second Engine stops, the file gets its text |
| both run, `kesha stop` | prints `stopped`; both get their text, then both Engines exit |
| the server answers after more than 300 s | `kesha` prints that answer, no own Engine |
