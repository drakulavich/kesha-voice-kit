## MODIFIED Requirements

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
