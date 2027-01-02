import { execFileSync, spawn as defaultSpawn } from "node:child_process";
import { chmodSync, readFileSync } from "node:fs";
import type { Capture, HelperHandlers, HelperTask } from "./dictation-types";
import { capTail, stopProcessWithWatchdog, textDecoder } from "./process-tasks";
import type { ProcessTaskDeps } from "./process-tasks";

// Set by the helper when another one holds the lock (`busyExitCode` in swift/).
const BUSY_EXIT_CODE = 3;

type HelperEvent =
  | { event: "opening" }
  | { event: "level"; rms: number }
  | Exclude<Capture, { outcome: "busy" }>;

// The loudest channel, never the pooled average: a multi-input device leaves its
// unconnected channels digitally silent, and averaging those in divides real
// speech by sqrt(channelCount) — enough to read 2-channel speech as silence.
export function loudestChannelRms(levels: unknown): number {
  if (!Array.isArray(levels)) return 0;
  return levels.reduce<number>(
    (loudest, level) => Math.max(loudest, numberValue(level) ?? 0),
    0,
  );
}

export function parseHelperLine(line: string): HelperEvent | null {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  switch (parsed?.event) {
    case "opening":
      return { event: "opening" };
    case "level":
      return { event: "level", rms: loudestChannelRms(parsed.channelRms) };
    case "recorded":
      return {
        outcome: "recorded",
        peak: numberValue(parsed.peak) ?? 0,
        microphone: String(parsed.microphone),
        canPaste: parsed.canPaste === true,
      };
    case "cancelled":
      return { outcome: "cancelled" };
    default:
      return null;
  }
}

export function parseHelperChunk(
  previousRemainder: string,
  chunk: string,
): { events: HelperEvent[]; remainder: string } {
  const lines = `${previousRemainder}${chunk}`.split("\n");
  const remainder = lines.pop() ?? "";
  return {
    remainder,
    events: lines.flatMap((line) => parseHelperLine(line) ?? []),
  };
}

export function startHelper(
  executable: string,
  audioPath: string,
  pidFile: string,
  handlers: HelperHandlers,
  deps: ProcessTaskDeps = {},
): HelperTask {
  const spawn = deps.spawn ?? defaultSpawn;
  // The arguments `ray build` gives an exported Swift function: its name, then each value as JSON.
  const proc = spawn(
    executable,
    ["dictate", JSON.stringify(audioPath), JSON.stringify(pidFile)],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  const decodeStdout = textDecoder();
  const decodeStderr = textDecoder();
  // A helper that is already gone must not crash the command on a late write.
  proc.stdin?.on("error", () => undefined);
  proc.stderr?.on("data", (chunk: Buffer) => {
    stderr = capTail(stderr + decodeStderr(chunk), 8000);
  });

  const exited = new Promise<void>((resolve) => {
    proc.once("close", () => resolve());
    proc.once("error", () => resolve());
  });
  const captured = new Promise<Capture>((resolve, reject) => {
    proc.stdout?.on("data", (chunk: Buffer) => {
      const parsed = parseHelperChunk(stdout, decodeStdout(chunk));
      stdout = parsed.remainder;
      for (const event of parsed.events) {
        if ("event" in event) {
          if (event.event === "opening") handlers.onOpen();
          else handlers.onLevel(event.rms);
        } else {
          if (event.outcome === "cancelled") handlers.onCancel();
          resolve(event);
        }
      }
    });
    proc.once("error", reject);
    proc.once("close", (code) => {
      if (code === BUSY_EXIT_CODE) resolve({ outcome: "busy" });
      else
        reject(
          new Error(
            stderr.trim() ||
              `The recording stopped unexpectedly (exit code ${code}).`,
          ),
        );
    });
  });

  let closing = false;
  return {
    captured,
    stop: () => {
      proc.kill("SIGUSR1");
    },
    warn: (on) => {
      proc.stdin?.write(`warn ${on ? "on" : "off"}\n`);
    },
    close: () => {
      if (!closing && proc.exitCode == null)
        stopProcessWithWatchdog(proc, deps);
      closing = true;
      return exited;
    },
  };
}

/** Where `ray build` puts the program compiled from `swift/`. */
export function helperExecutable(assetsPath: string): string {
  const path = `${assetsPath}/compiled_raycast_swift/swift`;
  chmodSync(path, 0o755);
  return path;
}

export interface StopRunningDeps {
  readPid?: (pidFile: string) => string;
  commandOf?: (pid: number) => string;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
}

/** Tells a session started by an earlier launch to stop; false when there is none. */
export function stopRunningHelper(
  pidFile: string,
  deps: StopRunningDeps = {},
): boolean {
  const readPid = deps.readPid ?? ((path) => readFileSync(path, "utf8"));
  const commandOf =
    deps.commandOf ??
    ((pid) =>
      execFileSync("/bin/ps", ["-p", String(pid), "-o", "args="], {
        encoding: "utf8",
      }));
  const kill = deps.kill ?? process.kill;
  try {
    const pid = Number(readPid(pidFile));
    if (!Number.isInteger(pid) || pid <= 1) return false;
    // macOS reuses pids, and SIGUSR1 kills a program that does not expect it.
    if (!commandOf(pid).includes(pidFile)) return false;
    kill(pid, "SIGUSR1");
    return true;
  } catch {
    return false;
  }
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}
