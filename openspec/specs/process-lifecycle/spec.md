# Process Lifecycle Specification

## Purpose

Every command that does real work spawns the Engine as a subprocess, and some of
those runs take minutes. This spec covers what happens when such a run is
interrupted: which processes are terminated, how long they are given, what exit
code the CLI reports, and what a caller who cancels programmatically observes.

Every Engine subprocess is started through `spawnEngineProcess` and registered
for its lifetime, so this coverage is uniform across them: the two-hour
transcription, the near-instant `--list-voices` listing, a darwin Kokoro warmup,
model installation, and a `--version` health check are terminated the same way
when interrupted.

Ira runs batches in CI where a job cancellation must not leave a model-loading
Engine holding a runner's CPU. Maks presses Ctrl-C on a long meeting
transcription and expects his terminal back. Sona cancels an in-flight call from
her agent and needs a distinguishable outcome rather than an empty transcript.

## Non-Goals

- The Raycast extension's own termination ladder, which manages processes it
  spawned itself — see [raycast-extension](../raycast-extension/spec.md).
- Partial-download cleanup when an install is interrupted — see
  [installation](../installation/spec.md).
- Cooperative stop conditions that are not interruptions: `kesha record` ending
  on stdin EOF or `--max-seconds`
  ([audio-recording](../audio-recording/spec.md)), and Diarization's adaptive
  timeout ([speaker-diarization](../speaker-diarization/spec.md)).
- Signal handling inside the Engine itself; this spec covers what the CLI does
  to the Engine.

## Requirements

### Requirement: An interrupted command terminates its Engine subprocess and reports the signal in its Exit code

When the CLI receives an interrupt, termination or hangup signal while an Engine subprocess is running, it SHALL terminate that subprocess and exit with the code derived from the signal (130 interrupt, 143 termination, 129 hangup), not the command's own code. This holds for transcription, Language detection, synthesis, recording, both `--list-voices` listings (the CLI's and the MCP server's), the darwin Kokoro warmup, model installation, and executable health checks.

#### Scenario: Maks interrupts a long transcription

- GIVEN Maks is transcribing a two-hour recording
- WHEN Maks presses Ctrl-C
- THEN the Engine subprocess is terminated
- AND stderr reports the file as `error [E_INTERRUPTED]: interrupted (SIGINT)`
- AND the CLI exits 130
- AND no Engine process is left running

#### Scenario: Ira's CI job is cancelled

- GIVEN Ira's pipeline sends a termination signal to `kesha` mid-batch
- WHEN the signal arrives
- THEN the Engine subprocess is terminated and the CLI exits 143
- AND the interrupted file is reported as `error [E_INTERRUPTED]: interrupted (SIGTERM)`
- AND no Engine process is left running

#### Scenario: A wrapper greps stderr for coded errors

- GIVEN a wrapper treats every `error [E_` line as a failure to investigate
- WHEN the run it drives is cancelled with Ctrl-C
- THEN the only coded line it sees is `E_INTERRUPTED`, which its catalog entry says is a cancellation
- AND no `E_INTERNAL` line asks it to file a bug

#### Scenario: Maks closes the terminal

- GIVEN Maks is transcribing a long recording in a terminal window
- WHEN he closes the window and the shell hangs the CLI up
- THEN the Engine subprocess is terminated as if the CLI had received a termination signal
- AND the CLI exits 129, reporting the file as `error [E_INTERRUPTED]: interrupted (SIGHUP)`
- AND no Engine process is left running at PPID 1

#### Scenario: A signal arrives when nothing is running

- GIVEN no Engine subprocess is active
- WHEN the CLI receives an interrupt
- THEN it still exits with the signal's code without waiting on a cleanup that
  has nothing to clean

> *Technical Note — `src/process-tree.ts::ensureSignalHandlers`
> installs one `SIGINT` handler (exit code 130), one `SIGTERM` handler (exit
> code 143) and, off Windows, one `SIGHUP` handler (exit code 129, forwarding
> `SIGTERM` to the tree) the first time any Engine process is registered.
> `src/process-tree.ts::terminateActiveProcessTrees` records which signal arrived first,
> sets `process.exitCode`, signals every
> registered process, then schedules the actual `process.exit`. With no active
> processes the delay is `SIGNAL_EXIT_BUFFER_MS` (50 ms) instead of the full
> grace window. `src/process-tree.ts::interruptedRun` turns a non-zero exit under
> that recorded signal into the `E_INTERRUPTED` KeshaError; `src/engine.ts::runEngine`,
> `src/synth.ts::say`, `src/synth.ts::listVoiceIds` and `src/engine-install.ts::warmDarwinKokoro`
> consult it before reading the exit as a failure. These codes extend the Exit code taxonomy in the Glossary, and
> `docs/errors.md` lists them for callers scripting the CLI. All three signals are
> asserted end to end in `tests/integration/cli-contracts.test.ts` (#940).*

### Requirement: A hangup terminates the Engine tree as a termination does

On a hangup (the terminal closing), the CLI SHALL terminate the Engine tree exactly as a termination does, by forwarding termination to it. Windows, which has no terminal hangup, SHALL install no hangup handler.

#### Scenario: Ira's SSH session drops mid-synthesis

- GIVEN Ira is running `kesha say` over SSH with a long text
- WHEN the connection drops and the shell hangs the CLI up
- THEN the Engine tree is terminated
- AND the CLI exits 129 and no Engine process is left running

#### Scenario: Maks interrupts on Windows

- GIVEN Maks runs `kesha` on Windows
- WHEN the CLI installs its signal handlers
- THEN it handles interrupt and termination and installs no hangup handler
- AND Ctrl-C still terminates the Engine and exits 130

> *Technical Note — the Engine runs detached in its own process group, so a
> hangup never reaches it on its own; the `SIGHUP` handler in
> `src/process-tree.ts::ensureSignalHandlers` forwards `SIGTERM` to the tree and
> is skipped on Windows.*

### Requirement: A run cut short by a signal is reported as `E_INTERRUPTED`

A run the signal cut short SHALL be reported as the CLI-origin Error code `E_INTERRUPTED`, never as `E_INTERNAL`, naming the signal the CLI received (`error [E_INTERRUPTED]: interrupted (SIGINT)`) and carrying no hint to file a bug. A run that still exited 0 keeps its output.

#### Scenario: Maks's forwarded termination is a cancellation

- GIVEN Maks's transcription Engine exits 143 because the CLI forwarded a termination signal
- WHEN the CLI reads that exit
- THEN stderr reports `error [E_INTERRUPTED]: interrupted (SIGTERM)`
- AND no `E_INTERNAL` line and no bug-report hint appear

#### Scenario: A synthesis that finished under the signal keeps its file

- GIVEN Maks runs `kesha say "hello" > hello.wav` and the Engine exits 0 just as he presses Ctrl-C
- WHEN the CLI handles the interrupt
- THEN `hello.wav` keeps the audio the Engine wrote
- AND the CLI exits 130

> *Technical Note — an Engine that exits 130 or 143 because the CLI forwarded
> the signal is a cancellation, not an uncoded failure.
> `src/process-tree.ts::interruptedRun` turns only a non-zero exit under the
> recorded signal into `E_INTERRUPTED`.*

### Requirement: Termination targets the whole process tree, not just the direct child

The CLI SHALL terminate the Engine's whole process tree, so that a helper the Engine spawned, the text-language Sidecar among them, does not survive the run that started them.

#### Scenario: Maks interrupts a synthesis that is driving a Sidecar

- GIVEN `kesha say` without `--voice` is detecting the language of the text, so the
  `kesha-textlang` Sidecar is running under the Engine
- WHEN Maks presses Ctrl-C
- THEN both the Engine and the Sidecar are terminated

#### Scenario: The process tree cannot be addressed

- GIVEN the subprocess has no usable process id, or the platform call to signal
  the group fails
- WHEN termination runs
- THEN the CLI falls back to signalling the direct child, and a child that has
  already exited is not treated as an error

> *Technical Note — `src/process-tree.ts::terminateProcessTree` signals
> the negated pid (the process group) on POSIX and shells out to `taskkill /PID
> <pid> /T` (adding `/F` for a force kill) on Windows; both fall back to
> `src/process-tree.ts::safeKillDirect`, which swallows the error from a process
> that exited between the decision and the signal. Registration happens in
> `src/engine/spawn.ts::runEngineProcess`, which every Engine and Sidecar spawn goes
> through; `src/synth.ts::listVoiceIds` among them is reached by
> `src/cli/say.ts::sayCommand` (the `--list-voices` relay) and by
> `src/mcp/voices.ts::listVoices` (the MCP tool).*

### Requirement: A subprocess that ignores the first signal is force-killed

The CLI SHALL escalate to an unignorable kill after a bounded grace period, so a subprocess wedged inside a native call cannot hold the terminal open indefinitely. The escalation SHALL NOT change what the user is told: the report still names the signal the CLI received, not the kill it had to send.

#### Scenario: The Engine is wedged in a native call

- GIVEN the Engine is inside a CoreML call that does not observe the first
  signal
- WHEN Maks presses Ctrl-C
- THEN the Engine is force-killed shortly afterwards and the CLI exits 130
- AND stderr says `interrupted (SIGINT)`, with no mention of the force kill or of exit status 137

#### Scenario: The Engine exits cooperatively

- GIVEN the Engine handles the first signal and exits promptly
- WHEN it exits before the grace period elapses
- THEN no force kill is needed, and the CLI still exits with the signal's code

> *Technical Note — `src/process-tree.ts::FORCE_KILL_GRACE_MS` is 1 000 ms;
> `src/process-tree.ts::scheduleForceKill` arms the escalation.
> During signal cleanup the timer is deliberately `ref`'d so the escalation
> survives an otherwise-idle event loop, whereas the timer armed for a
> programmatic abort is `unref`'d. The message comes from the signal
> `terminateActiveProcessTrees` recorded, so the Engine's own wait status (137
> after the force kill) never reaches the user.*

### Requirement: The CLI does not exit before cleanup has had its window

The CLI SHALL let signal cleanup complete before exiting, so an interrupted command reports the signal's Exit code rather than racing its own failure path, and no subprocess outlives the CLI.

#### Scenario: A batch fails because its files were interrupted

- GIVEN Ira interrupts `kesha a.ogg b.ogg c.ogg` partway through
- WHEN the interrupted files are recorded as failures
- THEN the CLI waits for the pending cleanup and exits 130, not 1

#### Scenario: A batch fails for reasons unrelated to any signal

- GIVEN no signal was received and every file failed
- WHEN the batch finishes
- THEN the CLI exits 1 as [transcription](../transcription/spec.md) specifies

> *Technical Note — `src/cli/main.ts::createMainCommand` checks
> `getPendingSignalExitCode()` before the generic `process.exit(1)` and awaits
> `src/process-tree.ts::waitForPendingSignalCleanup` when one is pending. The
> cleanup promise resolves after `SIGNAL_EXIT_BUFFER_MS`, or after
> `FORCE_KILL_GRACE_MS + SIGNAL_EXIT_BUFFER_MS` when processes were signalled,
> as `src/process-tree.ts::terminateActiveProcessTrees` arms it.*

### Requirement: A signal stops the queue, and the CLI exits as soon as its Engine is gone

After a signal, the CLI SHALL start no further queued file and spawn no further Engine. Every file the signal kept from starting SHALL be reported as `E_INTERRUPTED` beside the one it cut short, in stderr and in the `--include-errors` envelope; results of files that finished before the signal SHALL still be written. The CLI SHALL then exit with the signal's Exit code as soon as the running Engine is gone; the force-kill grace period is only the ceiling for an Engine that ignores the signal.

#### Scenario: Ira interrupts a batch on its first file

- GIVEN Ira interrupts `kesha a.ogg b.ogg c.ogg` while `a.ogg` is being transcribed
- WHEN the Engine exits on the forwarded signal
- THEN `b.ogg` and `c.ogg` never start and no second Engine is spawned
- AND stderr reports all three files as `error [E_INTERRUPTED]: interrupted (SIGINT)`
- AND the CLI exits 130 well inside the force-kill grace period, leaving no Engine process behind

#### Scenario: Ira keeps the files that finished before the signal

- GIVEN Ira runs `kesha --json --include-errors a.ogg b.ogg c.ogg` and `a.ogg` has finished
- WHEN she presses Ctrl-C while `b.ogg` is being transcribed
- THEN the envelope's `results` hold `a.ogg`
- AND its `errors` carry `E_INTERRUPTED` records for `b.ogg` and `c.ogg`
- AND the CLI exits 130

#### Scenario: A file finishes under the signal

- GIVEN the Engine transcribing a file exits 0 on the forwarded signal
- WHEN the CLI would next spawn an Engine for that file's language detection
- THEN the spawn is refused and the file is reported as `E_INTERRUPTED`

#### Scenario: A batch fails for reasons unrelated to any signal

- GIVEN no signal was received and every file failed
- WHEN the batch finishes
- THEN the CLI exits 1 as [transcription](../transcription/spec.md) specifies

> *Technical Note — `src/engine/spawn.ts::spawnEngineProcess` throws
> `src/process-tree.ts::pendingInterruption` once a signal is recorded, and the
> batch loop in `src/cli/main.ts::createMainCommand` records the same error for
> every file it skips. The cleanup promise `src/cli/main.ts` awaits through
> `src/process-tree.ts::waitForPendingSignalCleanup` now settles when the last
> registered process is disposed, not only when the grace timer fires; the timer
> stays as the backstop that exits a command which never awaits it. Pinned end to
> end in `tests/integration/cli-contracts.test.ts`. Spawning nothing after the
> signal means the only Engine it has to terminate is the one that was running.*

### Requirement: A programmatic abort is a distinguishable outcome, not an empty result

When a caller of the Core API cancels an in-flight call, the call SHALL fail with a `KeshaError` whose `code` is `E_INTERRUPTED` rather than returning a partial or empty result, and the Engine subprocess it started SHALL be terminated. The error's `origin` is `cli`, its `exitCode` is 130, its `hint` names the caller's `AbortSignal`, and its `name` stays `AbortError` so callers matching on the name keep working.

#### Scenario: Sona cancels a transcription from her agent

- GIVEN Sona passed an abort signal into a Core API call and the Engine is
  running
- WHEN she aborts it
- THEN the call rejects with a `KeshaError` whose `code` is `E_INTERRUPTED`
- AND `err instanceof KeshaError` holds, so her one coded-error handler sees it
- AND the Engine subprocess is terminated, escalating to a force kill if needed

#### Scenario: The signal is already aborted before the call starts

- GIVEN Sona passes an already-aborted signal
- WHEN she makes the call
- THEN it rejects with the same `E_INTERRUPTED` error without spawning an Engine at all

> *Technical Note — `src/process-tree.ts::engineAbortError` returns a
> `KeshaError("E_INTERRUPTED")` with `exitCode: 130`, a hint naming the
> `AbortSignal`, and `name = "AbortError"`. `src/engine/spawn.ts::runEngineProcess` rejects
> on an already-aborted signal before spawning; its abort listener terminates
> the tree and arms the force kill, and the run it returns says it was aborted,
> which `src/engine.ts::runEngine` converts into the abort error. `src/engine/events.ts::CLI_EXIT_CODES` maps the code
> to 130 for a CLI that raises it without an explicit `exitCode`.*

## Open Issues

- The abort path (`opts.signal`) is reachable from the Core API and from an
  MCP cancellation; no CLI flag or timeout wires an `AbortSignal` into a run.
  The Raycast extension gets its cancellation by killing the CLI process
  instead, which lands on the signal path above rather than this one.
- `waitForPendingSignalCleanup` is consulted by the main transcription command,
  `kesha install` and `kesha record`; `kesha say` still relies on the
  handler's own `process.exit`, so whether its command-owned exit can race
  the signal cleanup is untested.
- The Windows path spawns `taskkill` and does not wait for it, so on Windows the
  tree kill is fire-and-forget; nothing verifies it completed before the CLI
  exits.
