import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createRecordingWatch,
  pruneOldRecordings,
  runDictation,
  staleRecordingDirs,
} from "../src/lib/dictation-controller";
import type {
  Capture,
  DictationControllerDeps,
  HelperHandlers,
  RunningTask,
} from "../src/lib/dictation-types";
import { deferred, flushPromises } from "./helpers/async";

const WAV = "/tmp/session/dictation.wav";

describe("a dictation", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("saves, copies and then pastes the trimmed transcript, and deletes the recording", async () => {
    const s = setup({ transcript: " hello world\n" });
    s.finish();
    await s.done;

    expect(s.log).toEqual([
      "helper " + WAV,
      "transcribe " + WAV,
      "close",
      "save hello world",
      "copy hello world",
      "paste hello world",
      "close",
      "delete /tmp/session",
    ]);
  });

  it("only copies after 45 s of silence, and says so", async () => {
    const s = setup();
    await s.start();
    s.hear(0.02);
    await vi.advanceTimersByTimeAsync(44_500);
    expect(s.log).not.toContain("stop");

    await vi.advanceTimersByTimeAsync(500);
    expect(s.log).toContain("stop");
    s.finish();
    await s.done;

    expect(s.log).toContain("copy spoken text");
    expect(s.log).toContain("notify Stopped after silence. Text copied, not pasted.");
    expect(s.log).not.toContain("paste spoken text");
  });

  it("only copies when the time limit ended the recording", async () => {
    const s = setup();
    await s.start();
    for (let second = 0; second < 1_800; second++) {
      s.hear(0.02);
      expect(s.log).not.toContain("stop");
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(s.log).toContain("stop");
    s.finish();
    await s.done;

    expect(s.log).toContain("copy spoken text");
    expect(s.log).toContain("notify Stopped after 30 minutes. Text copied, not pasted.");
    expect(s.log).not.toContain("paste spoken text");
  });

  it("only copies when Raycast may not paste, and names the permission", async () => {
    const s = setup();
    s.finish({ canPaste: false });
    await s.done;

    expect(s.log).toContain("copy spoken text");
    expect(s.log).toContain(
      "notify Text copied. To paste it, allow Raycast in Accessibility settings.",
    );
    expect(s.log).not.toContain("paste spoken text");
  });

  it("discards everything on Esc while recording", async () => {
    const s = setup();
    await s.start();
    s.cancel();
    s.captured.resolve({ outcome: "cancelled" });
    await s.done;

    expect(s.log).toEqual(["helper " + WAV, "close", "delete /tmp/session"]);
  });

  it("discards everything on Esc while transcribing", async () => {
    const transcriber = deferred<string>();
    const s = setup({
      startTranscriber: () => ({
        done: transcriber.promise,
        stop: () => transcriber.reject(new Error("killed")),
      }),
    });
    s.finish();
    await flushTimers();
    s.cancel();
    await s.done;

    expect(s.log).toEqual(["helper " + WAV, "close", "delete /tmp/session"]);
  });

  it("delivers nothing when Esc lands as the transcript arrives", async () => {
    const s = setup({
      startTranscriber: () => ({
        done: Promise.resolve().then(() => {
          s.cancel();
          return "late words";
        }),
        stop: () => undefined,
      }),
    });
    s.finish();
    await s.done;

    expect(s.log).toEqual(["helper " + WAV, "close", "delete /tmp/session"]);
  });

  it("ends without an error when another session holds the microphone", async () => {
    const s = setup();
    await s.start();
    s.captured.resolve({ outcome: "busy" });
    await s.done;

    expect(s.log).toEqual(["helper " + WAV, "close", "delete /tmp/session"]);
  });

  it.each([
    { name: "noise without words", peak: 0.3, hears: true },
    { name: "digital silence", peak: 0, hears: true },
    { name: "no level at all", peak: 0, hears: false },
  ])("says that no speech was heard in 2.9 s of $name", async ({ peak, hears }) => {
    const s = setup({ transcript: " \n" });
    await s.start();
    s.open();
    if (hears) s.hear(0.005);
    await vi.advanceTimersByTimeAsync(2_900);
    s.finish({ peak, microphone: "USB Mic" });
    await s.done;

    expect(s.errors).toEqual([]);
    expect(s.log.filter((entry) => !entry.startsWith("transcribe"))).toEqual([
      "helper " + WAV,
      "close",
      "notify No speech heard from USB Mic.",
      "close",
      "delete /tmp/session",
    ]);
    expect(s.log.includes("transcribe " + WAV)).toBe(peak > 0);
  });

  it("says that no speech was heard when stopped before the microphone opened", async () => {
    const s = setup();
    await vi.advanceTimersByTimeAsync(10_000);
    s.finish({ peak: 0 });
    await s.done;

    expect(s.errors).toEqual([]);
    expect(s.log).toContain("notify No speech heard from MacBook Pro Microphone.");
  });

  it("says nothing when Esc comes while the capsule of a short recording closes", async () => {
    const s = setup({ transcript: "", whileClosing: () => s.cancel() });
    s.finish();
    await s.done;

    expect(s.log.filter((entry) => entry.startsWith("notify"))).toEqual([]);
    expect(s.log).toContain("delete /tmp/session");
  });

  it("pastes a word said in under 3 s", async () => {
    const s = setup({ transcript: "yes" });
    await s.start();
    s.hear(0.02);
    await vi.advanceTimersByTimeAsync(1_000);
    s.finish();
    await s.done;

    expect(s.log).toContain("paste yes");
  });

  it("reports a microphone that gave no sound for 45 s", async () => {
    const s = setup();
    await s.start();
    s.open();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(s.log).toContain("stop");
    s.finish({ peak: 0 });
    await s.done;

    expect(s.errors).toMatchObject([
      { message: expect.stringContaining("Recorded audio is silent.") },
    ]);
  });

  it("waits for the answer to the macOS microphone question", async () => {
    const s = setup();
    await s.start();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(s.log).toEqual(["helper " + WAV]);

    s.open();
    await vi.advanceTimersByTimeAsync(44_500);
    expect(s.log).not.toContain("stop");
    await vi.advanceTimersByTimeAsync(500);
    expect(s.log).toContain("stop");
    s.finish();
    await s.done;
  });

  it("discards the text when Esc comes while the capsule closes", async () => {
    const s = setup({ whileClosing: () => s.cancel() });
    await s.start();
    s.hear(0.02);
    s.finish();
    await s.done;

    expect(s.errors).toEqual([]);
    expect(s.log.filter((entry) => /^(save|copy|paste)/.test(entry))).toEqual([]);
    expect(s.log).toContain("delete /tmp/session");
  });

  it("refuses a silent recording before transcription and names the microphone", async () => {
    const s = setup();
    await s.start();
    s.hear(0);
    await vi.advanceTimersByTimeAsync(3_000);
    s.finish({ peak: 0.0001, microphone: "Studio Display Microphone" });
    await s.done;

    expect(s.errors).toEqual([
      {
        message:
          "Recorded audio is silent. Check macOS Microphone permission for Raycast and the selected input device, Studio Display Microphone.",
        hint: undefined,
      },
    ]);
    expect(s.log).not.toContain("transcribe " + WAV);
    expect(s.log).toContain("delete /tmp/session");
  });

  it("transcribes a recording just above digital silence", async () => {
    const s = setup();
    s.finish({ peak: 0.00011 });
    await s.done;

    expect(s.log).toContain("transcribe " + WAV);
  });

  it("keeps the recording and names it when transcription fails (#944)", async () => {
    const s = setup({
      startTranscriber: () =>
        task(Promise.reject(new Error("line one\n\nRun: kesha install"))),
    });
    s.finish();
    await s.done;

    expect(s.errors).toEqual([
      {
        message: "line one\n\nRun: kesha install",
        hint: `Your recording was kept at ${WAV}\nTranscribe it from a terminal with: kesha "${WAV}"`,
      },
    ]);
    expect(s.log).not.toContain("delete /tmp/session");
  });

  it("keeps the recording when no speech was recognised (#943)", async () => {
    const s = setup({ transcript: " \n" });
    await s.start();
    s.hear(0.005);
    await vi.advanceTimersByTimeAsync(3_000);
    s.finish();
    await s.done;

    expect(s.errors).toMatchObject([
      {
        message: "No speech was detected in the recording.",
        hint: expect.stringContaining(WAV),
      },
    ]);
    expect(s.log.filter((entry) => /^(copy|paste|save|delete)/.test(entry))).toEqual([]);
  });

  it("deletes the recording when only the delivery failed: the history has the text", async () => {
    const s = setup({
      copyToClipboard: () => Promise.reject(new Error("clipboard")),
    });
    s.finish();
    await s.done;

    expect(s.log).toContain("save spoken text");
    expect(s.errors).toEqual([{ message: "clipboard", hint: undefined }]);
    expect(s.log).toContain("delete /tmp/session");
  });

  it("keeps the recording when the history cannot be written", async () => {
    const s = setup({
      saveTranscript: () => Promise.reject(new Error("storage")),
    });
    s.finish();
    await s.done;

    expect(s.errors).toMatchObject([
      { message: "storage", hint: expect.stringContaining(WAV) },
    ]);
    expect(s.log).not.toContain("delete /tmp/session");
  });

  it("shows why the helper died and delivers nothing", async () => {
    const s = setup();
    await s.start();
    s.captured.reject(new Error("No microphone is connected."));
    await s.done;

    expect(s.errors).toEqual([
      { message: "No microphone is connected.", hint: undefined },
    ]);
    expect(s.log).toContain("delete /tmp/session");
    expect(s.log).not.toContain("transcribe " + WAV);
  });

  it("gives a long recording a longer timeout (#944)", async () => {
    const startTranscriber = vi.fn(() => task(Promise.resolve("words")));
    const s = setup({ startTranscriber });
    await s.start();
    await vi.advanceTimersByTimeAsync(5_000); // opening the microphone is not recorded time
    for (let second = 0; second < 120; second++) {
      s.hear(0.02);
      await vi.advanceTimersByTimeAsync(1_000);
    }
    s.finish();
    await s.done;

    // floor 60 s + 120 s * 2 s/s
    expect(startTranscriber).toHaveBeenCalledWith(expect.anything(), WAV, 300_000);
  });

  it("prunes stale recordings at the start (#944)", async () => {
    const pruneOldRecordings = vi.fn(async () => undefined);
    const s = setup({ pruneOldRecordings });
    s.finish();
    await s.done;

    expect(pruneOldRecordings).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "the CLI is missing",
      { resolveKesha: async () => null },
      "kesha CLI not found.",
      "brew install drakulavich/tap/kesha-voice-kit",
    ],
    [
      "the engine was never installed",
      {
        preflight: async () => ({
          ok: false,
          reason: "missing" as const,
          hint: "Run: kesha install",
        }),
      },
      "Kesha setup isn't finished yet.",
      "Run: kesha install",
    ],
    [
      "the engine is broken (#647)",
      {
        preflight: async () => ({
          ok: false,
          reason: "unusable" as const,
          hint: "kesha install --no-cache",
        }),
      },
      "Kesha's engine is installed but not working.",
      "kesha install --no-cache",
    ],
    [
      "the CLI and the extension are out of step (#647)",
      {
        preflight: async () => ({
          ok: false,
          reason: "contract" as const,
          hint: "Update the kesha CLI",
        }),
      },
      "Kesha CLI and this extension are out of sync.",
      "Update the kesha CLI",
    ],
    [
      "the check fails without a hint",
      { preflight: async () => ({ ok: false }) },
      "Kesha setup isn't finished yet.",
      "brew install drakulavich/tap/kesha-voice-kit",
    ],
  ])("shows the setup step and no capsule when %s", async (_, overrides, message, hint) => {
    const s = setup(overrides);
    await s.done;

    expect(s.errors).toEqual([{ message, hint: expect.stringContaining(hint) }]);
    expect(s.log).toEqual([]);
  });

});

describe("the recording watch", () => {
  function watch() {
    let clock = 0;
    const log: string[] = [];
    const recording = createRecordingWatch({
      now: () => clock,
      warn: (on) => log.push(`warn ${on}`),
      stop: () => log.push("stop"),
    });
    return {
      ...recording,
      log,
      at: (seconds: number, rms?: number) => {
        clock = seconds * 1000;
        if (rms !== undefined) recording.hear(rms);
        recording.check();
      },
    };
  }

  // Thresholds are the rms percentiles measured on a built-in mic (#648).
  it("takes a quiet room for silence and warns once at 30 s", () => {
    const w = watch();
    w.at(0, 0.0075);
    w.at(29.9, 0.0075);
    expect(w.log).toEqual([]);
    w.at(30, 0.0021);
    w.at(31, 0.0021);
    expect(w.log).toEqual(["warn true"]);
  });

  it("does not warn when speech comes at 29 s", () => {
    const w = watch();
    w.at(0, 0);
    w.at(29, 0.012);
    w.at(58, 0);
    expect(w.log).toEqual([]);
  });

  it("takes the warning back when speech resumes, and counts anew", () => {
    const w = watch();
    w.at(0, 0);
    w.at(35, 0);
    w.at(36, 0.0352);
    expect(w.log).toEqual(["warn true", "warn false"]);
    w.at(80, 0);
    expect(w.log).toEqual(["warn true", "warn false", "warn true"]);
    w.at(81, 0);
    expect(w.log.at(-1)).toBe("stop");
    expect(w.stoppedAfter()).toBe("silence");
  });

  it("stops once", () => {
    const w = watch();
    w.at(0, 0);
    w.at(45, 0);
    w.at(60, 0);
    expect(w.log).toEqual(["stop"]);
  });

  it("stops a microphone that never sends a level", () => {
    const w = watch();
    w.open();
    w.at(30);
    w.at(45);
    expect(w.log).toEqual(["warn true", "stop"]);
  });

  it("keeps a noisy room recording until the limit", () => {
    const w = watch();
    for (let second = 0; second < 1_800; second++) w.at(second, 0.027);
    expect(w.log).toEqual([]);
    w.at(1_800, 0.027);
    expect(w.log).toEqual(["stop"]);
    expect(w.stoppedAfter()).toBe("30 minutes");
  });

  it("counts from the first level, not from the launch", () => {
    const w = watch();
    w.at(20, 0);
    w.at(64, 0);
    expect(w.log).toEqual(["warn true"]);
    expect(w.seconds()).toBe(44);
  });
});

describe("staleRecordingDirs", () => {
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
  const now = 1_000_000_000_000;

  it("selects only dictation temp dirs older than a week (#944)", () => {
    const entries = [
      { name: "raycast-kesha-dictate-old", mtimeMs: now - WEEK_MS - 1 },
      { name: "raycast-kesha-dictate-fresh", mtimeMs: now - 1_000 },
      { name: "some-other-temp-dir", mtimeMs: now - WEEK_MS - 10_000 },
    ];
    expect(staleRecordingDirs(entries, now)).toEqual([
      "raycast-kesha-dictate-old",
    ]);
  });

  it("keeps a dictation temp dir exactly at the age boundary", () => {
    const entries = [
      { name: "raycast-kesha-dictate-edge", mtimeMs: now - WEEK_MS },
    ];
    expect(staleRecordingDirs(entries, now)).toEqual([]);
  });
});

describe("pruneOldRecordings", () => {
  const now = 2_000_000_000_000;

  it("removes week-old dictation temps and spares fresh and unrelated ones (#944)", async () => {
    const removed: string[] = [];
    await pruneOldRecordings({
      baseDir: "/tmp",
      now: () => now,
      readdir: async () => [
        "raycast-kesha-dictate-old",
        "raycast-kesha-dictate-fresh",
        "unrelated-dir",
      ],
      stat: async (path) => ({
        mtimeMs: path.includes("old")
          ? now - 8 * 24 * 60 * 60 * 1000
          : now - 60_000,
      }),
      rm: async (path) => {
        removed.push(path);
      },
    });
    expect(removed).toEqual(["/tmp/raycast-kesha-dictate-old"]);
  });

  it("swallows a readdir failure instead of throwing", async () => {
    await expect(
      pruneOldRecordings({
        readdir: async () => {
          throw new Error("EACCES");
        },
      }),
    ).resolves.toBeUndefined();
  });
});

interface Setup extends Partial<DictationControllerDeps> {
  transcript?: string;
  whileClosing?: () => void;
}

/** Runs a session whose every side effect lands in `log`, in order. */
function setup({ transcript = "spoken text", whileClosing, ...overrides }: Setup = {}) {
  const log: string[] = [];
  const errors: unknown[] = [];
  const captured = deferred<Capture>();
  let handlers: HelperHandlers | undefined;
  const record = (name: string) => async (value: string) => {
    log.push(`${name} ${value}`);
  };
  const done = runDictation({}, {
    resolveKesha: async () => ({ command: "kesha", prefixArgs: [] }),
    preflight: async () => ({ ok: true }),
    createTempDir: async () => "/tmp/session",
    cleanupTempDir: record("delete"),
    pruneOldRecordings: async () => undefined,
    startHelper: (audioPath, given) => {
      log.push(`helper ${audioPath}`);
      handlers = given;
      return {
        captured: captured.promise,
        stop: () => log.push("stop"),
        warn: (on) => log.push(`warn ${on}`),
        close: async () => {
          // The real helper exits later, never within the call.
          await Promise.resolve();
          log.push("close");
          whileClosing?.();
        },
      };
    },
    startTranscriber: (_, audioPath) => {
      log.push(`transcribe ${audioPath}`);
      return task(Promise.resolve(transcript));
    },
    saveTranscript: record("save"),
    copyToClipboard: record("copy"),
    paste: record("paste"),
    notify: record("notify"),
    showError: async (error) => {
      errors.push(error);
    },
    ...overrides,
  });
  return {
    done,
    log,
    errors,
    captured,
    start: flushTimers,
    open: () => handlers!.onOpen(),
    hear: (rms: number) => handlers!.onLevel(rms),
    cancel: () => handlers!.onCancel(),
    finish: (capture: Partial<Extract<Capture, { outcome: "recorded" }>> = {}) =>
      captured.resolve({
        outcome: "recorded",
        peak: 0.3,
        microphone: "MacBook Pro Microphone",
        canPaste: true,
        ...capture,
      }),
  };
}

async function flushTimers() {
  await vi.advanceTimersByTimeAsync(0);
  await flushPromises();
}

function task<T>(done: Promise<T>): RunningTask<T> {
  return { done, stop: () => undefined };
}
