import { describe, expect, it, vi } from "vitest";
import {
  capTail,
  startKeshaTranscriber,
  stopProcessWithWatchdog,
} from "../src/lib/process-tasks";
import { FakeProcess, createSpawnRecorder } from "./helpers/fake-process";
import { flushPromises } from "./helpers/async";

const TIMEOUT_MS = 90_000;

const kesha = { command: "kesha", prefixArgs: ["--prefix"] };

describe("process task helpers", () => {
  it("caps captured output to the tail", () => {
    expect(capTail("abcdef", 3)).toBe("def");
    expect(capTail("ab", 3)).toBe("ab");
  });

  it("stops a helper with stdin newline, SIGTERM watchdog, and SIGKILL watchdog", () => {
    vi.useFakeTimers();
    const proc = new FakeProcess();
    const kill = vi.fn();

    stopProcessWithWatchdog(proc.asChild(), { kill });

    expect(proc.stdin?.end).toHaveBeenCalledWith("\n");
    vi.advanceTimersByTime(1500);
    expect(kill).toHaveBeenCalledWith(proc.asChild(), "SIGTERM");
    vi.advanceTimersByTime(3500);
    expect(kill).toHaveBeenCalledWith(proc.asChild(), "SIGKILL");
    vi.useRealTimers();
  });

  it("runs plain transcribe, trims nothing in task, and resolves stdout", async () => {
    const { spawn, calls, processes } = createSpawnRecorder();
    const task = startKeshaTranscriber(kesha, "/tmp/audio.wav", TIMEOUT_MS, {
      spawn,
    });

    expect(calls[0]).toMatchObject({
      command: "kesha",
      args: ["--prefix", "/tmp/audio.wav"],
      options: { detached: true },
    });

    processes[0].emitStdout(" hello \n");
    processes[0].exit(0);
    await expect(task.done).resolves.toBe(" hello \n");
  });

  it("kills transcribe on the passed timeout and reports its duration in seconds", async () => {
    vi.useFakeTimers();
    const { spawn, processes } = createSpawnRecorder();
    const kill = vi.fn();
    const task = startKeshaTranscriber(kesha, "/tmp/audio.wav", TIMEOUT_MS, {
      spawn,
      kill,
    });

    vi.advanceTimersByTime(TIMEOUT_MS);
    expect(kill).toHaveBeenCalledWith(processes[0].asChild(), "SIGTERM");
    processes[0].exit(null);
    await expect(task.done).rejects.toThrow(
      "kesha transcription timed out after 90 seconds.",
    );
    vi.useRealTimers();
  });

  it("can stop an active transcribe task", () => {
    const { spawn, processes } = createSpawnRecorder();
    const kill = vi.fn();
    const task = startKeshaTranscriber(kesha, "/tmp/audio.wav", TIMEOUT_MS, {
      spawn,
      kill,
    });

    task.stop();

    expect(kill).toHaveBeenCalledWith(processes[0].asChild(), "SIGTERM");
  });

  it("surfaces stderr when transcribe exits nonzero", async () => {
    const { spawn, processes } = createSpawnRecorder();
    const task = startKeshaTranscriber(kesha, "/tmp/audio.wav", TIMEOUT_MS, {
      spawn,
    });
    processes[0].emitStderr("bad audio");
    processes[0].exit(1);
    await expect(task.done).rejects.toThrow("bad audio");
  });

  it("keeps a multi-line error, CRLF endings included", async () => {
    const { spawn, processes } = createSpawnRecorder();
    const task = startKeshaTranscriber(kesha, "/tmp/audio.wav", TIMEOUT_MS, { spawn });
    processes[0].emitStderr("error [E_MODEL_MISSING]: no model\r\n\r\nRun: kesha install\r\n");
    processes[0].exit(1);
    await expect(task.done).rejects.toThrow(
      "error [E_MODEL_MISSING]: no model\r\n\r\nRun: kesha install",
    );
  });

  it("keeps a letter split between two reads, in the text and in an error", async () => {
    const { spawn, processes } = createSpawnRecorder();
    const word = Buffer.from("Привет");
    const text = startKeshaTranscriber(kesha, "/tmp/audio.wav", TIMEOUT_MS, { spawn });
    processes[0].stdout?.emit("data", word.subarray(0, 3));
    processes[0].stdout?.emit("data", word.subarray(3));
    processes[0].exit(0);
    await expect(text.done).resolves.toBe("Привет");

    const error = startKeshaTranscriber(kesha, "/tmp/audio.wav", TIMEOUT_MS, { spawn });
    processes[1].stderr?.emit("data", word.subarray(0, 3));
    processes[1].stderr?.emit("data", word.subarray(3));
    processes[1].exit(1);
    await expect(error.done).rejects.toThrow("Привет");
  });

  it("names the exit code when the CLI says nothing", async () => {
    const { spawn, processes } = createSpawnRecorder();
    const task = startKeshaTranscriber(kesha, "/tmp/audio.wav", TIMEOUT_MS, { spawn });
    processes[0].exit(2);
    await expect(task.done).rejects.toThrow("kesha exited with code 2");
  });
});
