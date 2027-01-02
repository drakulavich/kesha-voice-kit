import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loudestChannelRms,
  parseHelperChunk,
  parseHelperLine,
  startHelper,
  stopRunningHelper,
} from "../src/lib/dictation-helper";
import { createSpawnRecorder } from "./helpers/fake-process";

const PID_FILE = "/Users/maks/Library/Application Support/kesha/dictation.pid";

function start() {
  const { spawn, calls, processes } = createSpawnRecorder();
  const onLevel = vi.fn();
  const onCancel = vi.fn();
  const onOpen = vi.fn();
  const kill = vi.fn();
  const helper = startHelper(
    "/ext/assets/compiled_raycast_swift/swift",
    "/tmp/a b/dictation.wav",
    PID_FILE,
    { onOpen, onLevel, onCancel },
    { spawn, kill },
  );
  return { kill, helper, call: calls[0], proc: processes[0], onOpen, onLevel, onCancel };
}

describe("the helper's messages", () => {
  it("hears speech carried by one channel of a multi-input device", () => {
    // Pooled, this speech would read as 0.012/sqrt(4) = 0.006, a quiet room.
    expect(
      parseHelperLine('{"event":"level","channelRms":[0,0,0.012,0]}'),
    ).toEqual({ event: "level", rms: 0.012 });
  });

  it("reads no level when a sample has no usable channels", () => {
    expect(loudestChannelRms(undefined)).toBe(0);
    expect(loudestChannelRms([])).toBe(0);
    expect(loudestChannelRms(["0.5", null, 0.02])).toBe(0.02);
    expect(parseHelperLine('{"event":"level"}')).toEqual({
      event: "level",
      rms: 0,
    });
  });

  it("ignores lines that are not messages", () => {
    for (const line of ["", "nope", "null", "7", '{"event":"other"}']) {
      expect(parseHelperLine(line)).toBeNull();
    }
  });

  it("keeps a message that arrives in two parts", () => {
    const first = parseHelperChunk(
      "",
      '{"event":"level","channelRms":[0]}\n{"event":"lev',
    );
    expect(first.events).toEqual([{ event: "level", rms: 0 }]);

    const second = parseHelperChunk(
      first.remainder,
      'el","channelRms":[0.02]}\n',
    );
    expect(second).toEqual({
      events: [{ event: "level", rms: 0.02 }],
      remainder: "",
    });
  });
});

describe("the helper process", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts as the exported Swift function, with JSON arguments", () => {
    const { call } = start();
    expect(call).toMatchObject({
      command: "/ext/assets/compiled_raycast_swift/swift",
      args: ["dictate", '"/tmp/a b/dictation.wav"', `"${PID_FILE}"`],
    });
    expect(call.options.detached).toBeFalsy();
  });

  it("passes levels on and resolves with the recording", async () => {
    const { helper, proc, onLevel } = start();
    proc.emitStdout('{"event":"level","channelRms":[0.03,0.01]}\n');
    proc.emitStdout(
      '{"event":"recorded","peak":0.25,"microphone":"Микрофон AirPods","canPaste":true}\n',
    );

    expect(onLevel).toHaveBeenCalledWith(0.03);
    await expect(helper.captured).resolves.toEqual({
      outcome: "recorded",
      peak: 0.25,
      microphone: "Микрофон AirPods",
      canPaste: true,
    });
  });

  it("says when the microphone starts to open", () => {
    const { proc, onOpen } = start();
    expect(onOpen).not.toHaveBeenCalled();
    proc.emitStdout('{"event":"opening"}\n');
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("keeps a letter split between two reads", async () => {
    const { helper, proc } = start();
    const line = Buffer.from(
      '{"event":"recorded","peak":0.25,"microphone":"Микрофон","canPaste":true}\n',
    );
    const inside = line.indexOf("М") + 1;
    proc.stdout?.emit("data", line.subarray(0, inside));
    proc.stdout?.emit("data", line.subarray(inside));
    await expect(helper.captured).resolves.toMatchObject({
      microphone: "Микрофон",
    });
  });

  it("reports Esc, before and after the recording ended", async () => {
    const before = start();
    before.proc.emitStdout('{"event":"cancelled"}\n');
    await expect(before.helper.captured).resolves.toEqual({
      outcome: "cancelled",
    });
    expect(before.onCancel).toHaveBeenCalledTimes(1);

    const after = start();
    after.proc.emitStdout(
      '{"event":"recorded","peak":0.25,"microphone":"Mic","canPaste":true}\n',
    );
    expect(after.onCancel).not.toHaveBeenCalled();
    after.proc.emitStdout('{"event":"cancelled"}\n');
    expect(after.onCancel).toHaveBeenCalledTimes(1);
  });

  it("is busy when another helper holds the lock", async () => {
    const { helper, proc } = start();
    proc.emit("close", 3);
    await expect(helper.captured).resolves.toEqual({ outcome: "busy" });
  });

  it("fails with the helper's own words, or its exit code", async () => {
    const spoken = start();
    spoken.proc.emitStderr("No microphone is connected.");
    spoken.proc.emit("close", 1);
    await expect(spoken.helper.captured).rejects.toThrow(
      /^No microphone is connected\.$/,
    );

    const silent = start();
    silent.proc.emit("close", null);
    await expect(silent.helper.captured).rejects.toThrow(
      "The recording stopped unexpectedly (exit code null).",
    );
  });

  it("stops by signal and warns on stdin", () => {
    const { helper, proc } = start();
    helper.stop();
    expect(proc.kill).toHaveBeenCalledWith("SIGUSR1");

    helper.warn(true);
    helper.warn(false);
    expect(proc.stdin?.write.mock.calls).toEqual([["warn on\n"], ["warn off\n"]]);
  });

  it("closes by ending stdin once, and waits for the process", async () => {
    vi.useFakeTimers();
    const { helper, proc, kill } = start();
    helper.captured.catch(() => undefined);
    let gone = false;
    void helper.close().then(() => {
      gone = true;
    });
    const second = helper.close();
    expect(proc.stdin?.end).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(gone).toBe(false);
    vi.advanceTimersByTime(1_500);
    expect(kill.mock.calls).toEqual([[proc, "SIGTERM"]]);

    proc.emit("close", 0);
    await second;
    expect(gone).toBe(true);
  });
});

describe("a second launch", () => {
  const commandOf = () =>
    `/ext/assets/compiled_raycast_swift/swift dictate "/tmp/x.wav" "${PID_FILE}"`;

  it("signals the running session", () => {
    const kill = vi.fn();
    expect(
      stopRunningHelper(PID_FILE, { readPid: () => "4321", commandOf, kill }),
    ).toBe(true);
    expect(kill).toHaveBeenCalledWith(4321, "SIGUSR1");
  });

  it("leaves a stranger that got the old pid alone", () => {
    const kill = vi.fn();
    expect(
      stopRunningHelper(PID_FILE, {
        readPid: () => "4321",
        commandOf: () => "/Applications/Mail.app/Contents/MacOS/Mail",
        kill,
      }),
    ).toBe(false);
    expect(kill).not.toHaveBeenCalled();
  });

  it("finds nothing without a pid file, a pid or a process", () => {
    const kill = vi.fn();
    const gone = () => {
      throw new Error("ENOENT");
    };
    expect(stopRunningHelper(PID_FILE, { readPid: gone, kill })).toBe(false);
    for (const pid of ["", "0", "1", "-5", "abc"]) {
      expect(
        stopRunningHelper(PID_FILE, { readPid: () => pid, commandOf, kill }),
      ).toBe(false);
    }
    expect(
      stopRunningHelper(PID_FILE, {
        readPid: () => "4321",
        commandOf: gone,
        kill,
      }),
    ).toBe(false);
    expect(kill).not.toHaveBeenCalled();
  });
});
