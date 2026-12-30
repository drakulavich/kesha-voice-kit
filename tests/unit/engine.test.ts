import { describe, test, expect } from "bun:test";
import { chmodSync, existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { holdWhile, pidIsAlive, stubbornShell, waitForPidExit, waitForPidFile } from "../helpers/process";
import { describeJson, envEchoEngine, saveEngineEnv, writeOutParsingEngine, writeTranscribingEngine } from "../helpers/fake-engine";
import { applyColorEnv } from "../../src/cli/context";
import {
  detectTextLanguageEngine,
  getDescribe,
  getEngineBinPath,
  getEngineCapabilities,
  parseLangResult,
  recordEngine,
  textLangFailureWarning,
  transcribeEngine,
  validateRecordRequest,
} from "../../src/engine";
import { KeshaError } from "../../src/engine/events";
import { runEngineProcess } from "../../src/engine/spawn";
import { log } from "../../src/log";
import { errorMessage } from "../../src/error-utils";
import { transcribeRouted, validateTranscribeRequest } from "../../src/transcribe";
import { tempDir } from "../helpers/temp-dir";
import { writeExecutable } from "../helpers/executable";

/** The thrown KeshaError, so a test can assert on code and hint rather than on prose. */
async function failure(run: () => Promise<unknown>): Promise<KeshaError> {
  try {
    await run();
  } catch (err) {
    if (err instanceof KeshaError) return err;
    throw err;
  }
  throw new Error("expected a KeshaError");
}

function fakeEngine(features: string[]): string {
  return writeTranscribingEngine("kesha-engine-test-", features, "  printf '%s\\n' 'ok'");
}

/** A stub answering one flagless lang-detect command, which it advertises; `body` runs before the forced `exit 0`. */
function langDetectEngine(prefix: string, command: string, body: string): string {
  const dir = tempDir(prefix);
  const path = join(dir, "kesha-engine");
  writeExecutable(
    path,
    `#!/bin/sh
if [ "$1" = "describe" ]; then
  printf '%s\\n' '${describeJson({ features: [command] })}'
  exit 0
fi
if [ "$1" = "${command}" ]; then
${body}
  exit 0
fi
exit 2
`,
  );
  return path;
}

function capsEngineWithVersion(protocolVersion: number): string {
  const path = join(tempDir("kesha-engine-proto-"), "kesha-engine");
  writeExecutable(
    path,
    `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ features: ["transcribe"], protocolVersion })}'\n  exit 0\nfi\nexit 2\n`,
  );
  return path;
}

function fakeLongRunningEngine(dir: string, helperPidFile: string): string {
  const path = join(dir, "kesha-engine-long-running");
  writeExecutable(
    path,
    `#!${process.execPath}
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ features: [] }))});
  process.exit(0);
}
if (args[0] === "transcribe") {
  const child = Bun.spawn(["sh", "-c", ${JSON.stringify(stubbornShell("TERM INT"))}], {
    stdout: "ignore",
    stderr: "ignore",
  });
  await Bun.write(${JSON.stringify(helperPidFile)}, String(child.pid));
  ${holdWhile()}
}
console.error("unexpected args: " + JSON.stringify(args));
process.exit(2);
`,
  );
  return path;
}

async function withEngineEnv<T>(enginePath: string, fn: () => T | Promise<T>, extraEnv: Record<string, string | undefined> = {}): Promise<T> {
  const savedEngine = process.env.KESHA_ENGINE_BIN;
  const savedExtra = Object.keys(extraEnv).map((key) => [key, process.env[key]] as const);
  try {
    process.env.KESHA_ENGINE_BIN = enginePath;
    for (const [key, value] of Object.entries(extraEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await fn();
  } finally {
    if (savedEngine === undefined) delete process.env.KESHA_ENGINE_BIN;
    else process.env.KESHA_ENGINE_BIN = savedEngine;
    for (const [key, value] of savedExtra) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const engineBasename = process.platform === "win32" ? "kesha-engine.exe" : "kesha-engine";

type PathEnv = Record<"KESHA_CACHE_DIR" | "KESHA_ENGINE_BIN" | "KESHA_HOME", string | undefined>;

/** Runs `fn` with the path-resolution vars forced to `env`, restoring the ones it mutated. */
function withPathEnv<T>(env: PathEnv, fn: () => T): T {
  const saved: PathEnv = {
    KESHA_CACHE_DIR: process.env.KESHA_CACHE_DIR,
    KESHA_ENGINE_BIN: process.env.KESHA_ENGINE_BIN,
    KESHA_HOME: process.env.KESHA_HOME,
  };
  const apply = (values: PathEnv) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  try {
    apply(env);
    return fn();
  } finally {
    apply(saved);
  }
}

describe("engine", () => {
  test("getEngineBinPath defaults to the XDG-style cache under $HOME", () => {
    withPathEnv({ KESHA_CACHE_DIR: undefined, KESHA_ENGINE_BIN: undefined, KESHA_HOME: undefined }, () => {
      expect(getEngineBinPath()).toBe(join(homedir(), ".cache", "kesha", "engine", "bin", engineBasename));
    });
  });

  test("getEngineBinPath lets KESHA_ENGINE_BIN outrank KESHA_CACHE_DIR", () => {
    withPathEnv({ KESHA_CACHE_DIR: "/tmp/kesha-cache", KESHA_ENGINE_BIN: "/tmp/kesha-explicit-engine", KESHA_HOME: undefined }, () =>
      expect(getEngineBinPath()).toBe("/tmp/kesha-explicit-engine"),
    );
  });

  test("getEngineBinPath follows KESHA_CACHE_DIR", () => {
    withPathEnv({ KESHA_CACHE_DIR: "/tmp/kesha-cache", KESHA_ENGINE_BIN: undefined, KESHA_HOME: undefined }, () => {
      expect(getEngineBinPath()).toBe(join("/tmp/kesha-cache", "engine", "bin", engineBasename));
    });
  });

  test("getEngineBinPath treats an empty KESHA_ENGINE_BIN as unset", () => {
    withPathEnv({ KESHA_CACHE_DIR: "/tmp/kesha-cache", KESHA_ENGINE_BIN: "", KESHA_HOME: undefined }, () => {
      expect(getEngineBinPath()).toBe(join("/tmp/kesha-cache", "engine", "bin", engineBasename));
    });
  });

  test("parseLangResult parses valid JSON", () => {
    expect(parseLangResult('{"code":"ru","confidence":0.94}')).toEqual({ code: "ru", confidence: 0.94 });
  });

  test("parseLangResult returns null for invalid JSON", () => {
    expect(parseLangResult("not json")).toBeNull();
  });

  test("parseLangResult returns null for empty string", () => {
    expect(parseLangResult("")).toBeNull();
  });

  test("parseLangResult returns null for missing code field", () => {
    expect(parseLangResult('{"confidence":0.94}')).toBeNull();
  });

  /** Answers "itn" when the pass was requested and "plain" otherwise. */
  function itnEngine(): string {
    return writeTranscribingEngine(
      "kesha-engine-itn-",
      ["transcribe.itn"],
      `  case " $* " in *" --itn "*) printf '%s\\n' itn ;; *) printf '%s\\n' plain ;; esac`,
    );
  }

  test("--itn forwards to the engine", async () => {
    await withEngineEnv(itnEngine(), async () => {
      expect(await transcribeEngine("audio.wav", { itn: true })).toBe("itn");
      expect(await transcribeEngine("audio.wav", {})).toBe("plain");
    });
  });

  test("validateTranscribeRequest with no engine is E_ENGINE_SPAWN naming the install step", async () => {
    const empty = tempDir("kesha-engine-absent-");
    await withEngineEnv(join(empty, "kesha-engine"), async () => {
      const err = await failure(() => validateTranscribeRequest({}));
      expect(err.code).toBe("E_ENGINE_SPAWN");
      expect(errorMessage(err)).toBe(
        `error [E_ENGINE_SPAWN]: No transcription backend is installed: no kesha-engine at ${join(empty, "kesha-engine")}\n` +
          "  hint: KESHA_ENGINE_BIN points at it; fix the path or unset it and run `kesha install`",
      );
    });
  });

  test("validateTranscribeRequest against an engine that cannot describe itself is E_ENGINE_PROTOCOL", async () => {
    const dir = tempDir("kesha-engine-old-transcribe-");
    const old = join(dir, "kesha-engine");
    writeExecutable(old, "#!/bin/sh\necho 'error: unrecognized subcommand describe' >&2\nexit 2\n");
    await withEngineEnv(old, async () => {
      const err = await failure(() => validateTranscribeRequest({}));
      expect(err.code).toBe("E_ENGINE_PROTOCOL");
      expect(err.hint).toContain("kesha install");
    });
  });

  test("validateTranscribeRequest refuses a flag the build lacks before any spawn", async () => {
    await withEngineEnv(fakeEngine(["transcribe"]), async () => {
      const err = await failure(() => validateTranscribeRequest({ itn: true }));
      expect(err.code).toBe("E_INVALID_ARG");
      expect(err.message).toContain("--itn");
      const engineErr = await failure(() => transcribeEngine("audio.wav", { itn: true }));
      expect(engineErr.code).toBe("E_INVALID_ARG");
    });
  });

  test("a library call with no engine is E_ENGINE_SPAWN from the engine layer", async () => {
    const empty = tempDir("kesha-engine-absent-lib-");
    await withEngineEnv(join(empty, "kesha-engine"), async () => {
      const err = await failure(() => transcribeRouted("audio.wav"));
      expect(err.code).toBe("E_ENGINE_SPAWN");
      expect(err.hint).toContain("kesha install");
    });
  });

  test("--live is refused where record.live is absent, with the two-step remedy", async () => {
    await withEngineEnv(fakeEngine(["transcribe"]), async () => {
      const err = await failure(() => validateRecordRequest({ live: true }, 10));
      expect(err.code).toBe("E_INVALID_ARG");
      expect(err.hint).toContain("kesha record --out note.wav");
    });
    await withEngineEnv(fakeEngine(["transcribe", "record.live"]), async () => {
      await expect(validateRecordRequest({ live: true }, 10)).resolves.toBeUndefined();
    });
  });

  test("auto-stop needs record.live.auto-stop", async () => {
    const autoStop = { silenceMs: 800, threshold: 0.5, minSpeechMs: 250 };
    await withEngineEnv(fakeEngine(["transcribe", "record.live"]), async () => {
      const err = await failure(() => validateRecordRequest({ live: true, autoStop }, 10));
      expect(err.code).toBe("E_INVALID_ARG");
      expect(err.message).toContain("--auto-stop");
    });
    await withEngineEnv(fakeEngine(["transcribe", "record.live", "record.live.auto-stop"]), async () => {
      await expect(validateRecordRequest({ live: true, autoStop }, 10)).resolves.toBeUndefined();
    });
  });

  test("an engine that cannot describe itself is E_ENGINE_PROTOCOL pointing at kesha install", async () => {
    const dir = tempDir("kesha-engine-old-");
    const old = join(dir, "kesha-engine");
    writeExecutable(old, "#!/bin/sh\necho 'error: unrecognized subcommand describe' >&2\nexit 2\n");
    await withEngineEnv(old, async () => {
      const err = await failure(() => validateRecordRequest({ out: join(dir, "o.wav") }, 10));
      expect(err.code).toBe("E_ENGINE_PROTOCOL");
      expect(err.hint).toContain("kesha install");
      expect(errorMessage(err)).toMatch(/^error \[E_ENGINE_PROTOCOL\]:/);
      expect(errorMessage(err)).toContain("hint: KESHA_ENGINE_BIN points at it; point it at a working engine, or unset it and run `kesha install`");
      expect(await getEngineCapabilities()).toBeNull();
    });
  });

  test("a newer protocol is E_ENGINE_PROTOCOL pointing at the CLI upgrade", async () => {
    await withEngineEnv(capsEngineWithVersion(5), async () => {
      const err = await failure(() => transcribeEngine("audio.wav"));
      expect(err.code).toBe("E_ENGINE_PROTOCOL");
      expect(err.hint).toContain("bun add -g @drakulavich/kesha-voice-kit@latest");
    });
  });

  test("transcribeEngine surfaces E_ENGINE_SPAWN instead of a raw spawn exception", async () => {
    const dir = tempDir("kesha-engine-not-exec-");
    const notExecutable = join(dir, "kesha-engine");
    writeFileSync(notExecutable, "not a binary");
    chmodSync(notExecutable, 0o644);
    await withEngineEnv(notExecutable, async () => {
      const err = await failure(() => transcribeEngine("audio.wav"));
      expect(err.code).toBe("E_ENGINE_SPAWN");
      expect(err.message).toContain(notExecutable);
      expect(errorMessage(err)).toMatch(/^error \[E_ENGINE_SPAWN\]: failed to launch kesha-engine at /);
      expect(err.hint).toContain("kesha install");
    });
  });

  /** A stub answering `record` with `body` on stderr, so the CLI's own rendering is what is asserted. */
  function writeRecordingEngine(prefix: string, body: string, exitCode = 0): string {
    const dir = tempDir(prefix);
    const path = join(dir, "kesha-engine");
    writeExecutable(
      path,
      `#!/bin/sh
if [ "$1" = "describe" ]; then
  printf '%s\\n' '${describeJson({ features: ["record.live"] })}'
  exit 0
fi
if [ "$1" = "record" ]; then
${body}
  exit ${exitCode}
fi
exit 2
`,
    );
    return path;
  }

  /** Captures what the CLI writes to stderr, with `isTTY` forced so the repaint path is the one under test. */
  const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");

  async function captureStderr(isTTY: boolean, run: () => Promise<unknown>): Promise<string> {
    const originalIsTTY = process.stderr.isTTY;
    const originalWrite = process.stderr.write;
    let out = "";
    try {
      Object.defineProperty(process.stderr, "isTTY", { value: isTTY, configurable: true });
      process.stderr.write = (chunk: string) => {
        out += chunk;
        return true;
      };
      await run();
    } finally {
      Object.defineProperty(process.stderr, "isTTY", { value: originalIsTTY, configurable: true });
      process.stderr.write = originalWrite;
    }
    return out;
  }

  /** Captures the terminal's view of a live recording: the CLI's stderr and the engine's stdout in one stream. */
  async function captureTerminal(run: () => Promise<unknown>): Promise<string> {
    const originalIsTTY = process.stderr.isTTY;
    const originalErr = process.stderr.write;
    const originalOut = process.stdout.write;
    let out = "";
    const append = ((chunk: string | Uint8Array) => {
      out += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
      return true;
    }) as typeof process.stderr.write;
    try {
      Object.defineProperty(process.stderr, "isTTY", { value: true, configurable: true });
      process.stderr.write = append;
      process.stdout.write = append;
      await run();
    } finally {
      Object.defineProperty(process.stderr, "isTTY", { value: originalIsTTY, configurable: true });
      process.stderr.write = originalErr;
      process.stdout.write = originalOut;
    }
    return out;
  }

  /**
   * Live recording prints its transcript on the engine's stdout while the ticker holds a \r row on
   * stderr, so an inherited stdout landed the transcript inside that row (review of #1185).
   */
  test("a live transcript starts at column 0, not inside the open ticker row", async () => {
    const engine = writeRecordingEngine(
      "kesha-engine-record-live-out-",
      `  printf '%s\\n' '{"kind":"progress","message":"Listening... 1s"}' >&2
  sleep 0.3
  printf '%s\\n' 'hello this is my transcript'`,
    );
    const out = await withEngineEnv(engine, () => captureTerminal(() => recordEngine({ live: true }, 10)));
    expect(out).toContain("\rListening... 1s\x1b[K\r\x1b[Khello this is my transcript");
  });

  /**
   * The engine painted this row itself until protocol 4 (#1181). One line per elapsed second
   * would fill a terminal over a minute of dictation, so the ticker must collapse to one row
   * while every other announcement keeps its own line.
   */
  test("recordTicksInPlace: the elapsed-second ticker repaints, other progress does not", async () => {
    const engine = writeRecordingEngine(
      "kesha-engine-record-tick-",
      `  printf '%s\\n' '{"kind":"progress","message":"Listening (16000 Hz)... transcript prints when recording stops."}' >&2
  printf '%s\\n' '{"kind":"progress","message":"Listening... 1s"}' >&2
  printf '%s\\n' '{"kind":"progress","message":"Listening... 2s"}' >&2
  printf '%s\\n' '{"kind":"progress","message":"Recorded /tmp/out.wav (16000 Hz, 1 channel, 160000 frames)"}' >&2`,
    );
    const out = await withEngineEnv(engine, () => captureStderr(true, () => recordEngine({ out: "/tmp/out.wav" }, 10)));
    expect(out).toContain("Listening (16000 Hz)...");
    expect(out).toContain("Recorded /tmp/out.wav");
    expect(out).toContain("\rListening... 1s");
    expect(out).toContain("\rListening... 2s");
    expect(out).not.toContain("Listening... 1s\n");
    expect(out).not.toContain("Listening... 2s\n");
  });

  /** The engine owned record's stderr until protocol 4, so `--quiet` never reached it; the CLI announces it now. */
  test("--quiet silences record's announcements but not its failures", async () => {
    const engine = writeRecordingEngine(
      "kesha-engine-record-quiet-",
      `  printf '%s\\n' '{"kind":"progress","message":"Listening (16000 Hz)... transcript prints when recording stops."}' >&2
  printf '%s\\n' '{"kind":"warn","code":"W_RECOVERY_AUDIO","message":"recovery audio stopped early"}' >&2`,
    );
    log.quietEnabled = true;
    try {
      const out = await withEngineEnv(engine, () => captureStderr(true, () => recordEngine({ out: "/tmp/out.wav" }, 10)));
      expect(out).not.toContain("Listening (16000 Hz)");
      expect(out).toContain("recovery audio stopped early");
    } finally {
      log.quietEnabled = false;
    }
  });

  /** Exploratory S3-F2: the recording's outcome is a result that lives on stderr, so quiet keeps it and drops only the chatter. */
  test("--quiet keeps the Recorded line and the no-speech outcome", async () => {
    const outEngine = writeRecordingEngine(
      "kesha-engine-record-quiet-result-",
      `  printf '%s\\n' '{"kind":"progress","message":"Listening (16000 Hz)... transcript prints when recording stops."}' >&2
  printf '%s\\n' '{"kind":"progress","message":"Listening... 1s"}' >&2
  printf '%s\\n' '{"kind":"progress","message":"Recorded /tmp/out.wav (16000 Hz, 1 channel, 160000 frames)"}' >&2`,
    );
    const liveEngine = writeRecordingEngine(
      "kesha-engine-record-quiet-silence-",
      `  printf '%s\\n' '{"kind":"progress","message":"Listening... 1s"}' >&2
  printf '%s\\n' '{"kind":"progress","message":"No speech detected."}' >&2`,
    );
    log.quietEnabled = true;
    try {
      const out = await withEngineEnv(outEngine, () => captureStderr(false, () => recordEngine({ out: "/tmp/out.wav" }, 10)));
      // CI counts as a colour terminal, so the notice arrives cyan there and plain locally.
      expect(stripAnsi(out)).toBe("Recorded /tmp/out.wav (16000 Hz, 1 channel, 160000 frames)\n");
      const live = await withEngineEnv(liveEngine, () => captureStderr(false, () => recordEngine({ live: true }, 10)));
      expect(stripAnsi(live)).toBe("No speech detected.\n");
    } finally {
      log.quietEnabled = false;
    }
  });

  test("record --out takes a file name starting with - (#1503)", async () => {
    const engine = writeOutParsingEngine("kesha-engine-record-dash-", "record", ["record.live"]);
    const dir = tempDir("kesha-record-dash-out-");
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      await withEngineEnv(engine, () => recordEngine({ out: "-x.wav" }, 10));
    } finally {
      process.chdir(cwd);
    }
    expect(readFileSync(join(dir, "-x.wav"), "utf8")).toBe("RIFF");
  });

  test("recordEngine reports an engine error event as a coded failure", async () => {
    const engine = writeRecordingEngine(
      "kesha-engine-record-err-",
      `  printf '%s\\n' '{"kind":"error","code":"E_AUDIO_DEVICE","message":"no input device","hint":"check System Settings"}' >&2`,
      1,
    );
    await withEngineEnv(engine, async () => {
      const err = await failure(() => recordEngine({ out: "/tmp/out.wav" }, 10));
      expect(err.code).toBe("E_AUDIO_DEVICE");
      expect(err.hint).toBe("check System Settings");
    });
  });

  /** Ctrl-C is how a live recording normally ends, so its status is not a failure to report. */
  test("recordEngine treats a signalled live exit as success", async () => {
    const engine = writeRecordingEngine("kesha-engine-record-sigint-", `  printf '%s\\n' '{"kind":"progress","message":"Listening... 1s"}' >&2`, 130);
    await withEngineEnv(engine, async () => {
      await expect(recordEngine({ live: true }, 10)).resolves.toBeUndefined();
    });
  });

  /**
   * A clean interrupt delivers the transcript and exits 128+signal saying nothing, so an error
   * event beside that status is a real failure the signal must not excuse (Greptile P1 on #1185).
   */
  test("an error event outranks an accepted signal exit", async () => {
    const engine = writeRecordingEngine(
      "kesha-engine-record-sig-err-",
      `  printf '%s\\n' '{"kind":"error","code":"E_AUDIO_DEVICE","message":"microphone went away"}' >&2`,
      130,
    );
    await withEngineEnv(engine, async () => {
      const err = await failure(() => recordEngine({ live: true }, 10));
      expect(err.code).toBe("E_AUDIO_DEVICE");
    });
  });

  test("an off-protocol line outranks an accepted signal exit", async () => {
    const engine = writeRecordingEngine("kesha-engine-record-sig-prose-", `  printf '%s\\n' 'thread panicked at src/record.rs:1' >&2`, 143);
    await withEngineEnv(engine, async () => {
      const err = await failure(() => recordEngine({ live: true }, 10));
      expect(err.code).toBe("E_INTERNAL");
      expect(err.message).toContain("not a protocol event");
    });
  });

  /**
   * Buffering a warning to EOF wastes it: a minutes-long recording would surface it once it can no
   * longer help (Greptile P2 on #1185). Order is the contract — the warning must precede the tick
   * that followed it out of the engine, not trail the whole run.
   */
  test("a warning reaches the user before the progress that followed it", async () => {
    const engine = writeRecordingEngine(
      "kesha-engine-record-warn-",
      `  printf '%s\\n' '{"kind":"warn","code":"W_RECOVERY_AUDIO","message":"recovery audio stopped early"}' >&2
  printf '%s\\n' '{"kind":"progress","message":"Recorded /tmp/out.wav (16000 Hz, 1 channel, 160000 frames)"}' >&2`,
    );
    const out = await withEngineEnv(engine, () => captureStderr(false, () => recordEngine({ out: "/tmp/out.wav" }, 10)));
    expect(out).toContain("recovery audio stopped early");
    expect(out.indexOf("recovery audio stopped early")).toBeLessThan(out.indexOf("Recorded /tmp/out.wav"));
  });

  test("recordEngine surfaces E_ENGINE_SPAWN instead of a raw spawn exception", async () => {
    const dir = tempDir("kesha-engine-not-exec-record-");
    const notExecutable = join(dir, "kesha-engine");
    writeFileSync(notExecutable, "not a binary");
    chmodSync(notExecutable, 0o644);
    await withEngineEnv(notExecutable, async () => {
      const out = join(dir, "out.wav");
      await expect(recordEngine({ out }, 10)).rejects.toThrow(/failed to launch kesha-engine at/);
      expect((await failure(() => recordEngine({ out }, 10))).code).toBe("E_ENGINE_SPAWN");
    });
  });

  /**
   * A live session that catches SIGINT/SIGTERM prints the transcript it has and
   * then exits 128+signal, so treating those two codes as a failure would put an
   * error line under a transcript that arrived intact (#962).
   */
  test("recordEngine accepts a live session that stopped on a signal", async () => {
    const dir = tempDir("kesha-engine-record-signal-");
    const enginePath = join(dir, "kesha-engine");
    writeExecutable(enginePath, "#!/bin/sh\nexit ${KESHA_TEST_RECORD_EXIT:-0}\n");
    await withEngineEnv(enginePath, async () => {
      for (const code of ["130", "143"]) {
        process.env.KESHA_TEST_RECORD_EXIT = code;
        await expect(recordEngine({ live: true }, 10)).resolves.toBeUndefined();
      }
      process.env.KESHA_TEST_RECORD_EXIT = "1";
      await expect(recordEngine({ live: true }, 10)).rejects.toThrow(/exited with code 1/);
      await expect(recordEngine({ out: join(dir, "out.wav") }, 10)).rejects.toThrow(/exited with code 1/);
    });
    delete process.env.KESHA_TEST_RECORD_EXIT;
  });

  /** A capture-to-WAV run has no signal handler, so a signalled exit really is a lost recording. */
  test("recordEngine still reports a signalled capture-to-WAV run as a failure", async () => {
    const dir = tempDir("kesha-engine-record-wav-signal-");
    const enginePath = join(dir, "kesha-engine");
    writeExecutable(enginePath, "#!/bin/sh\nexit 130\n");
    await withEngineEnv(enginePath, async () => {
      await expect(recordEngine({ out: join(dir, "out.wav") }, 10)).rejects.toThrow(/exited with code 130/);
    });
  });

  test("abort terminates the spawned engine process tree", async () => {
    const dir = tempDir("kesha-engine-tree-");
    const helperPidFile = join(dir, "helper.pid");
    const enginePath = fakeLongRunningEngine(dir, helperPidFile);
    await withEngineEnv(enginePath, async () => {
      const controller = new AbortController();
      const run = transcribeEngine("audio.wav", { signal: controller.signal });
      const helperPid = await waitForPidFile(helperPidFile);
      expect(pidIsAlive(helperPid)).toBe(true);

      controller.abort();

      await expect(run).rejects.toThrow("kesha-engine process aborted");
      expect(await waitForPidExit(helperPid)).toBe(true);
    });
  });

  /**
   * #1002: a 51 s model load read as a hang because the engine's stderr was
   * collected to EOF before any of it was forwarded, so the lines announcing the wait
   * only landed once the wait was over. The stub blocks until the caller acknowledges
   * the line and reports in its own transcript whether that happened, so the contract —
   * progress reaches the caller while the engine still works — is asserted with no
   * wall-clock comparison to go flaky.
   */
  test("progress reaches the caller while the engine is still running", async () => {
    const ack = join(tempDir("kesha-live-progress-"), "ack");
    const engine = writeTranscribingEngine(
      "kesha-engine-live-progress-",
      ["transcribe"],
      `  printf '%s\\n' '{"kind":"progress","phase":"download","message":"loading the CoreML model on all"}' >&2
  i=0
  while [ "$i" -lt 20 ]; do
    if [ -e '${ack}' ]; then
      printf '%s\\n' streamed
      exit 0
    fi
    sleep 0.05
    i=$((i + 1))
  done
  printf '%s\\n' buffered`,
    );

    const seen: string[] = [];
    const out = await withEngineEnv(engine, () =>
      transcribeEngine("audio.wav", {
        onProgressLine: (line) => {
          seen.push(line);
          writeFileSync(ack, "");
        },
      }),
    );

    expect(out).toBe("streamed");
    expect(seen).toEqual(["download: loading the CoreML model on all"]);
  });

  /** The other half of that contract: a failure still arrives whole through the thrown
   *  error, and the progress already shown live is not replayed inside it. */
  test("a failure keeps its own report and does not repeat live progress", async () => {
    const engine = writeTranscribingEngine(
      "kesha-engine-progress-failure-",
      ["transcribe"],
      `  printf '%s\\n' '{"kind":"progress","phase":"download","message":"loading the CoreML model on all"}' >&2
  printf '%s\\n' '{"kind":"error","code":"E_MODEL_LOAD","message":"the model stalled while loading the model"}' >&2
  exit 1`,
    );

    const seen: string[] = [];
    const err = await withEngineEnv(engine, () =>
      failure(() =>
        transcribeEngine("audio.wav", {
          onProgressLine: (line) => seen.push(line),
        }),
      ),
    );

    expect(seen).toEqual(["download: loading the CoreML model on all"]);
    expect(err.code).toBe("E_MODEL_LOAD");
    expect(err.exitCode).toBe(1);
    expect(errorMessage(err)).toContain("error [E_MODEL_LOAD]: the model stalled");
    expect(errorMessage(err)).not.toContain("loading the CoreML model");
  });

  test("a stderr line that is not an event is E_INTERNAL quoting the line", async () => {
    const engine = writeTranscribingEngine(
      "kesha-engine-prose-",
      ["transcribe"],
      `  echo 'Segmentation fault (core dumped)' >&2
  printf '%s\\n' ok`,
    );
    await withEngineEnv(engine, async () => {
      const err = await failure(() => transcribeEngine("audio.wav"));
      expect(err.code).toBe("E_INTERNAL");
      expect(err.message).toContain("Segmentation fault (core dumped)");
      expect(errorMessage(err)).toMatch(
        /^error \[E_INTERNAL\]: kesha-engine transcribe wrote a line that is not a protocol event: "Segmentation fault \(core dumped\)"/,
      );
    });
  });

  test("a describe that also writes a non-event line is E_INTERNAL, never a cached document", async () => {
    const dir = tempDir("kesha-engine-babble-");
    const path = join(dir, "kesha-engine");
    writeExecutable(
      path,
      `#!/bin/sh
if [ "$1" = "describe" ]; then
  echo "loading models..." >&2
  printf '%s\\n' '${describeJson({ features: ["transcribe"] })}'
  exit 0
fi
exit 2
`,
    );
    await withEngineEnv(path, async () => {
      const err = await failure(() => transcribeEngine("audio.wav"));
      expect(err.code).toBe("E_INTERNAL");
      expect(err.exitCode).toBeUndefined();
      expect(errorMessage(err)).toMatch(/^error \[E_INTERNAL\]: kesha-engine describe wrote a line that is not a protocol event: "loading models\.\.\."/);
      expect(await getEngineCapabilities()).toBeNull();
    });
  });

  test("a newer protocol plus a stray stderr line is still E_ENGINE_PROTOCOL", async () => {
    const dir = tempDir("kesha-engine-newer-babble-");
    const path = join(dir, "kesha-engine");
    writeExecutable(
      path,
      `#!/bin/sh
if [ "$1" = "describe" ]; then
  echo "ld.so: warning: cannot enable executable stack" >&2
  printf '%s\\n' '${describeJson({ protocolVersion: 5, features: ["transcribe"] })}'
  exit 0
fi
exit 2
`,
    );
    await withEngineEnv(path, async () => {
      const err = await failure(() => transcribeEngine("audio.wav"));
      expect(err.code).toBe("E_ENGINE_PROTOCOL");
      expect(err.hint).toContain("bun add -g @drakulavich/kesha-voice-kit@latest");
    });
  });

  test("CRLF-terminated events are accepted", async () => {
    const engine = writeTranscribingEngine(
      "kesha-engine-crlf-",
      ["transcribe"],
      `  printf '{"kind":"progress","message":"crlf"}\\r\\n' >&2
  printf '%s\\n' ok`,
    );
    const seen: string[] = [];
    await withEngineEnv(engine, async () => {
      await transcribeEngine("audio.wav", { onProgressLine: (line) => seen.push(line) });
    });
    expect(seen).toEqual(["crlf"]);
  });

  test("an error event fails the run even when the engine exits 0 (#1163)", async () => {
    const engine = writeTranscribingEngine(
      "kesha-engine-error-exit-0-",
      ["transcribe"],
      `  printf '%s\\n' '{"kind":"error","code":"E_MODEL_MISSING","message":"the ASR model is missing"}' >&2
  printf '%s\\n' 'this looks like a transcript but must not be returned'`,
    );
    await withEngineEnv(engine, async () => {
      const err = await failure(() => transcribeEngine("audio.wav"));
      expect(err.code).toBe("E_MODEL_MISSING");
      expect(errorMessage(err)).toBe("error [E_MODEL_MISSING]: the ASR model is missing");
    });
  });

  test("a run that fails on the error event alone is not also echoed to stderr as a warning (#1163)", async () => {
    const engine = writeTranscribingEngine(
      "kesha-engine-error-no-echo-",
      ["transcribe"],
      `  printf '%s\\n' '{"kind":"error","code":"E_MODEL_MISSING","message":"the ASR model is missing"}' >&2
  printf '%s\\n' 'this looks like a transcript but must not be returned'`,
    );
    const savedWrite = process.stderr.write;
    const captured: string[] = [];
    process.stderr.write = (chunk: string | Uint8Array) => {
      captured.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
      return true;
    };
    try {
      await withEngineEnv(engine, async () => {
        await failure(() => transcribeEngine("audio.wav"));
      });
    } finally {
      process.stderr.write = savedWrite;
    }
    expect(captured.join("")).not.toContain("E_MODEL_MISSING");
  });

  /** Parses like the engine's clap: a dash-led token is a flag until `--`, and an unknown one is refused. */
  function dashStrictEngine(): string {
    const dir = tempDir("kesha-engine-dash-");
    const path = join(dir, "kesha-engine");
    writeExecutable(
      path,
      `#!/bin/sh
if [ "$1" = "describe" ]; then
  printf '%s\\n' '${describeJson({ features: ["transcribe"] })}'
  exit 0
fi
cmd=$1
shift
file=
while [ $# -gt 0 ]; do
  case "$1" in
    --) file=$2; break ;;
    --vad|--no-vad|--itn) ;;
    -*) printf '%s\\n' "{\\"kind\\":\\"error\\",\\"code\\":\\"E_INVALID_ARG\\",\\"message\\":\\"unexpected argument $1 found\\"}"; exit 2 ;;
    *) file=$1 ;;
  esac
  shift
done
case "$cmd" in
  transcribe) printf 'heard %s\\n' "$file" ;;
esac
`,
    );
    return path;
  }

  test("a file name starting with - reaches the engine as a file (#1464)", async () => {
    await withEngineEnv(dashStrictEngine(), async () => {
      expect(await transcribeEngine("-dash.wav")).toBe("heard -dash.wav");
      expect(await transcribeEngine("--help.wav")).toBe("heard --help.wav");
    });
  });
});

describe("text language detection degrades loudly (#770)", () => {
  test("a darwin failure names the sidecar and the fix", () => {
    const warning = textLangFailureWarning("kesha-textlang helper exited 137", "darwin");
    expect(warning).toContain("kesha-textlang helper exited 137");
    expect(warning).toContain("kesha install");
  });

  // Text detection is macOS-only, so failing elsewhere is the documented behaviour, not a fault.
  test("no warning on platforms that never supported detection", () => {
    expect(textLangFailureWarning("unsupported on this platform", "linux")).toBeNull();
    expect(textLangFailureWarning("unsupported on this platform", "win32")).toBeNull();
  });

  test("a failing subprocess warns on stderr and still resolves null", async () => {
    const savedEngineBin = process.env.KESHA_ENGINE_BIN;
    const savedWrite = process.stderr.write;
    const captured: string[] = [];
    process.env.KESHA_ENGINE_BIN = fakeEngine(["detect-text-lang"]);
    process.stderr.write = (chunk: string | Uint8Array) => {
      captured.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
      return true;
    };

    try {
      expect(await detectTextLanguageEngine("Привет, как дела?")).toBeNull();
    } finally {
      process.stderr.write = savedWrite;
      if (savedEngineBin === undefined) delete process.env.KESHA_ENGINE_BIN;
      else process.env.KESHA_ENGINE_BIN = savedEngineBin;
    }

    const warned = captured.some((line) => line.includes("Text language detection failed"));
    expect(warned).toBe(process.platform === "darwin");
  });

  test("an engine that does not advertise detect-text-lang is not asked", async () => {
    const asked = join(tempDir("kesha-engine-no-text-lang-"), "asked");
    const path = join(dirname(asked), "kesha-engine");
    writeExecutable(
      path,
      `#!/bin/sh
if [ "$1" = "describe" ]; then
  printf '%s\\n' '${describeJson({ features: ["transcribe"] })}'
  exit 0
fi
: > '${asked}'
printf '%s\\n' '{"code":"ru","confidence":0.87}'
`,
    );
    writeFileSync(`${path}.version`, "2.15.0\n");
    await withEngineEnv(path, async () => {
      expect(await detectTextLanguageEngine("hello")).toBeNull();
    });
    expect(existsSync(asked)).toBe(false);
  });

  test("an error event on detect-text-lang is null, not a confident wrong guess, and still warns (#1166)", async () => {
    const engine = langDetectEngine(
      "kesha-engine-detect-text-lang-error-",
      "detect-text-lang",
      `  printf '%s\\n' '{"kind":"error","code":"E_MODEL_MISSING","message":"the language-id model is missing"}' >&2
  printf '%s\\n' '{"code":"xx","confidence":0.99}'`,
    );
    const savedWrite = process.stderr.write;
    const captured: string[] = [];
    process.stderr.write = (chunk: string | Uint8Array) => {
      captured.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
      return true;
    };
    try {
      await withEngineEnv(engine, async () => {
        expect(await detectTextLanguageEngine("hello")).toBeNull();
      });
    } finally {
      process.stderr.write = savedWrite;
    }
    const plain = captured.join("").replace(/\x1b\[[0-9;]*m/g, "");
    expect(plain.includes("Text language detection failed")).toBe(process.platform === "darwin");
  });

  test("a stray non-event line on detect-text-lang does not blind language detection (#1166 follow-up)", async () => {
    const engine = langDetectEngine(
      "kesha-engine-detect-text-lang-noisy-",
      "detect-text-lang",
      `  echo 'onnxruntime: some warning' >&2
  printf '%s\\n' '{"code":"ru","confidence":0.87}'`,
    );
    await withEngineEnv(engine, async () => {
      expect(await detectTextLanguageEngine("hello")).toEqual({ code: "ru", confidence: 0.87 });
    });
  });
});

/**
 * `Bun.spawn` snapshots `process.env` at process start unless an `env` is passed,
 * so a value the CLI resolves at runtime — `NO_COLOR` from `--no-color`
 * (`src/cli/context.ts::applyColorEnv`), or a `KESHA_*` override — reached the
 * parent and not the engine (#874).
 */
describe("engine subprocess env", () => {
  const readStdout = async (vars: string[]) => {
    const { binPath, args } = envEchoEngine(vars);
    const run = await runEngineProcess(binPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      readStdout: (stream) => new Response(stream).text(),
    });
    return run.stdout.trim();
  };

  test("forwards env resolved after startup, not the startup snapshot", async () => {
    const restore = saveEngineEnv();
    const savedNoColor = process.env.NO_COLOR;
    try {
      process.env.KESHA_CACHE_DIR = "/tmp/kesha-env-probe-cache";
      applyColorEnv(true);
      const out = await readStdout(["KESHA_CACHE_DIR", "NO_COLOR"]);
      expect(out).toContain("KESHA_CACHE_DIR=/tmp/kesha-env-probe-cache");
      expect(out).toContain("NO_COLOR=1");
    } finally {
      restore();
      if (savedNoColor === undefined) delete process.env.NO_COLOR;
      else process.env.NO_COLOR = savedNoColor;
    }
  });

  test("KESHA_HOME reaches the engine as the resolved KESHA_CACHE_DIR", async () => {
    const restore = saveEngineEnv();
    try {
      delete process.env.KESHA_CACHE_DIR;
      process.env.KESHA_HOME = "/tmp/kesha-home-probe";
      const out = await readStdout(["KESHA_CACHE_DIR", "KESHA_HOME"]);
      expect(out).toContain(`KESHA_CACHE_DIR=${join("/tmp/kesha-home-probe", "cache")}`);
      expect(out).toContain("KESHA_HOME=/tmp/kesha-home-probe");
    } finally {
      restore();
    }
  });

  test("a user-set KESHA_CACHE_DIR is never rewritten by KESHA_HOME", async () => {
    const restore = saveEngineEnv();
    try {
      process.env.KESHA_HOME = "/tmp/kesha-home-probe";
      process.env.KESHA_CACHE_DIR = "/tmp/kesha-own-cache";
      const out = await readStdout(["KESHA_CACHE_DIR"]);
      expect(out).toContain("KESHA_CACHE_DIR=/tmp/kesha-own-cache");
    } finally {
      restore();
    }
  });

  test("an empty KESHA_CACHE_DIR is unset for the engine too, so both sides fall to the same default", async () => {
    const restore = saveEngineEnv();
    try {
      delete process.env.KESHA_HOME;
      process.env.KESHA_CACHE_DIR = "";
      const out = await readStdout(["KESHA_CACHE_DIR"]);
      expect(out).toContain("KESHA_CACHE_DIR=UNSET");
    } finally {
      restore();
    }
  });

  test("a relative KESHA_CACHE_DIR reaches the engine already anchored", async () => {
    const restore = saveEngineEnv();
    try {
      delete process.env.KESHA_HOME;
      process.env.KESHA_CACHE_DIR = join("relative", "cache");
      const out = await readStdout(["KESHA_CACHE_DIR"]);
      const value = out
        .split("\n")
        .find((l) => l.startsWith("KESHA_CACHE_DIR="))!
        .slice("KESHA_CACHE_DIR=".length);
      expect(value.endsWith(join("relative", "cache"))).toBe(true);
      expect(value).not.toBe(join("relative", "cache"));
    } finally {
      restore();
    }
  });

  test("without KESHA_HOME the engine environment carries no synthesized KESHA_CACHE_DIR", async () => {
    const restore = saveEngineEnv();
    try {
      delete process.env.KESHA_HOME;
      delete process.env.KESHA_CACHE_DIR;
      const out = await readStdout(["KESHA_CACHE_DIR"]);
      expect(out).toContain("KESHA_CACHE_DIR=UNSET");
    } finally {
      restore();
    }
  });
});

describe("the engine boundary refuses to pass a malformed reply through", () => {
  function describingEngine(payload: string, exitCode = 0): string {
    const path = join(tempDir("kesha-engine-describe-"), "kesha-engine");
    writeExecutable(path, `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${payload}'\n  exit ${exitCode}\nfi\nexit 2\n`);
    return path;
  }

  // #647: a non-null return means "it described itself" — callers reach straight for .features.
  for (const [shape, payload] of [
    ["a JSON array", "[]"],
    ["a JSON scalar", '"onnx"'],
    ["null", "null"],
    ["no protocolVersion", '{"backend":"onnx","profile":"linux","features":[],"commands":{}}'],
    ["a non-numeric protocolVersion", '{"protocolVersion":"4","backend":"onnx","profile":"linux","features":[],"commands":{}}'],
    ["a non-string backend", '{"protocolVersion":4,"backend":3,"profile":"linux","features":[],"commands":{}}'],
    ["no profile", '{"protocolVersion":4,"backend":"onnx","features":[],"commands":{}}'],
    ["no commands", '{"protocolVersion":4,"backend":"onnx","profile":"linux","features":[]}'],
    ["features that are not an array", '{"protocolVersion":4,"backend":"onnx","profile":"linux","features":"tts","commands":{}}'],
    // #928: a present-but-malformed tts is an engine that failed to describe itself, not one without TTS.
    ["a tts key that is not an object", '{"protocolVersion":4,"backend":"onnx","profile":"linux","features":[],"commands":{},"tts":"yes"}'],
    ["tts languages that are not an array", '{"protocolVersion":4,"backend":"onnx","profile":"linux","features":[],"commands":{},"tts":{"languages":{}}}'],
    [
      "a tts language with no engines",
      '{"protocolVersion":4,"backend":"onnx","profile":"linux","features":[],"commands":{},"tts":{"languages":[{"code":"en"}]}}',
    ],
  ] as const) {
    test(`describe carrying ${shape} reads as no capabilities`, async () => {
      await withEngineEnv(describingEngine(payload), async () => {
        expect(await getEngineCapabilities()).toBeNull();
      });
    });
  }

  // The exit code is the engine's own verdict on what it just printed: a probe that failed
  // must read as no capabilities even when the bytes on stdout happen to parse.
  test("capabilities printed by a failing probe are not trusted", async () => {
    await withEngineEnv(describingEngine(describeJson({ features: ["tts"] }), 3), async () => {
      expect(await getEngineCapabilities()).toBeNull();
    });
  });

  // Null, not undefined: callers branch on `caps === null` for the "could not read it" message.
  test("stdout that is not JSON at all reads as no capabilities", async () => {
    await withEngineEnv(describingEngine("not json"), async () => {
      expect(await getEngineCapabilities()).toBeNull();
    });
  });

  test("well-formed capabilities are returned as they came", async () => {
    await withEngineEnv(describingEngine(describeJson({ backend: "onnx", features: ["tts"] })), async () => {
      expect(await getEngineCapabilities()).toMatchObject({
        protocolVersion: 4,
        backend: "onnx",
        features: ["tts", "transcribe.gigaam", "transcribe.lang_id"],
      });
    });
  });

  test("a binary replaced after missing the deadline is probed again even when its mtime is restored", async () => {
    const path = join(tempDir("kesha-engine-replaced-"), "kesha-engine");
    writeExecutable(path, "#!/bin/sh\nexec sleep 30\n");
    const stamp = 1_700_000_000;
    utimesSync(path, stamp, stamp);
    await withEngineEnv(path, async () => {
      expect(await getEngineCapabilities(300)).toBeNull();
      writeFileSync(
        path,
        `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ backend: "onnx", features: ["tts"] })}'\n  exit 0\nfi\nexit 2\n`,
      );
      utimesSync(path, stamp, stamp);
      expect(await getEngineCapabilities()).toMatchObject({ backend: "onnx" });
    });
  });

  test("an advertised tts language list survives the probe", async () => {
    const payload = describeJson({
      backend: "onnx",
      features: ["tts"],
      tts: {
        languages: [
          { code: "en", engines: ["kokoro"] },
          { code: "ru", engines: ["gigaedge"] },
        ],
      },
    });
    await withEngineEnv(describingEngine(payload), async () => {
      const caps = await getEngineCapabilities();
      expect(caps?.tts?.languages).toEqual([
        { code: "en", engines: ["kokoro"] },
        { code: "ru", engines: ["gigaedge"] },
      ]);
    });
  });
});

describe("an engine older than the minimum is refused (#1999)", () => {
  /** `reported` is what `--version` prints, `marker` the `.version` file; every call is appended to `calls`. */
  function versionedEngine(reported: string, marker?: string): { path: string; calls: () => string[] } {
    const dir = tempDir("kesha-engine-floor-");
    const path = join(dir, "kesha-engine");
    const callLog = join(dir, "calls");
    writeExecutable(
      path,
      `#!/bin/sh
printf '%s\\n' "$1" >> '${callLog}'
case "$1" in
  --version) echo '${reported}'; exit 0 ;;
  describe) printf '%s\\n' '${describeJson({ features: ["transcribe"] })}'; exit 0 ;;
esac
exit 2
`,
    );
    if (marker) writeFileSync(`${path}.version`, `${marker}\n`);
    return { path, calls: () => readFileSync(callLog, "utf8").trim().split("\n") };
  }

  test.each(["1.26.0", "2.14.0"])("without a .version file, by the version %s it reports", async (version) => {
    const { path } = versionedEngine(`kesha-engine ${version}`);
    await withEngineEnv(path, async () => {
      const err = await failure(() => getDescribe());
      expect(err.code).toBe("E_ENGINE_PROTOCOL");
      expect(err.message).toBe(`kesha-engine at ${path} is v${version}; this CLI needs v2.15.0 or newer`);
      expect(err.hint).toContain("run `kesha install`");

      expect((await failure(() => getDescribe())).code).toBe("E_ENGINE_PROTOCOL");
    });
  });

  test.each([
    ["the minimum", "kesha-engine 2.15.0"],
    ["a newer one", "kesha-engine 2.16.0"],
    ["one that names no version", "a build of my own"],
  ])("but %s without a .version file works, and is asked once", async (_, reported) => {
    const { path, calls } = versionedEngine(reported);
    await withEngineEnv(path, async () => {
      await getDescribe();
      expect((await getDescribe()).features).toContain("transcribe");
    });
    expect(calls()).toEqual(["describe", "--version"]);
  });

  test("a .version file answers without starting the engine for its version", async () => {
    const { path, calls } = versionedEngine("kesha-engine 2.15.0", "2.15.0");
    await withEngineEnv(path, async () => {
      expect((await getDescribe()).features).toContain("transcribe");
    });
    expect(calls()).toEqual(["describe"]);
  });
});

describe("the capability probe stays in step with the installed binary", () => {
  function capsEngine(dir: string, features: string[]): string {
    const path = join(dir, "kesha-engine");
    writeExecutable(path, `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ features })}'\n  exit 0\nfi\nexit 2\n`);
    return path;
  }

  // #248: `kesha install` overwrites the binary in place, so the path alone cannot key the cache.
  test("an in-place reinstall is not served from the cache", async () => {
    const dir = tempDir("kesha-engine-recache-");
    await withEngineEnv(capsEngine(dir, ["transcribe"]), async () => {
      expect((await getDescribe()).features).toEqual(["transcribe", "transcribe.gigaam", "transcribe.lang_id"]);

      const path = capsEngine(dir, ["transcribe", "transcribe.itn"]);
      const later = new Date(Date.now() + 2000);
      utimesSync(path, later, later);

      expect((await getDescribe()).features).toEqual(["transcribe", "transcribe.itn", "transcribe.gigaam", "transcribe.lang_id"]);
    });
  });

  // #1258: whole seconds, because a Date-based restore drops the sub-millisecond part and changes mtimeMs.
  test("a binary replaced with its mtime restored is not served from the cache", async () => {
    const dir = tempDir("kesha-engine-recache-mtime-");
    const stamp = 1_700_000_000;
    const path = capsEngine(dir, ["transcribe"]);
    utimesSync(path, stamp, stamp);
    await withEngineEnv(path, async () => {
      expect((await getDescribe()).features).toEqual(["transcribe", "transcribe.gigaam", "transcribe.lang_id"]);

      capsEngine(dir, ["transcribe", "transcribe.itn"]);
      utimesSync(path, stamp, stamp);

      expect((await getDescribe()).features).toEqual(["transcribe", "transcribe.itn", "transcribe.gigaam", "transcribe.lang_id"]);
    });
  });

  test("a missing binary reads as no capabilities rather than throwing", async () => {
    const missing = join(tempDir("kesha-engine-absent-"), "kesha-engine");
    await withEngineEnv(missing, async () => {
      expect(await getEngineCapabilities()).toBeNull();
      expect((await failure(() => getDescribe())).code).toBe("E_ENGINE_SPAWN");
    });
  });

  test("a describe that reports an error event fails even though its document parses (#1163 follow-up)", async () => {
    const dir = tempDir("kesha-engine-describe-error-");
    const path = join(dir, "kesha-engine");
    writeExecutable(
      path,
      `#!/bin/sh
if [ "$1" = "describe" ]; then
  printf '%s\\n' '{"kind":"error","code":"E_MODEL_MISSING","message":"the language-id model is missing"}' >&2
  printf '%s\\n' '${describeJson({ features: ["transcribe"] })}'
  exit 0
fi
exit 2
`,
    );
    await withEngineEnv(path, async () => {
      const err = await failure(() => getDescribe());
      expect(err.code).toBe("E_MODEL_MISSING");
      expect(errorMessage(err)).toBe("error [E_MODEL_MISSING]: the language-id model is missing");
    });
  });

  // Blank text has no language to detect; spending a subprocess on it would be pure latency.
  test("blank text resolves null while real text still reaches the engine", async () => {
    const path = langDetectEngine("kesha-engine-textlang-", "detect-text-lang", `  printf '%s\\n' '{"code":"ru","confidence":0.9}'`);
    await withEngineEnv(path, async () => {
      expect(await detectTextLanguageEngine("привет")).toEqual({ code: "ru", confidence: 0.9 });
      expect(await detectTextLanguageEngine("   \n\t ")).toBeNull();
      expect(await detectTextLanguageEngine("")).toBeNull();
    });
  });

  test.each([
    ["exactly 20,000 bytes", ` ${"a".repeat(19_999)}`, ` ${"a".repeat(19_999)}`],
    ["one byte over", "a".repeat(20_001), "a".repeat(20_000)],
    ["a Cyrillic letter across the limit", `a${"я".repeat(10_000)}`, `a${"я".repeat(9_999)}`],
    ["an emoji across the limit", `aa${"😀".repeat(5_000)}`, `aa${"😀".repeat(4_999)}`],
    ["whitespace up to the limit, then words", `${"\n".repeat(20_000)}привет`, "привет"],
    ["short text with outer whitespace", "  привет\n", "  привет\n"],
  ])("sends the Engine no more text than it accepts, and warns of nothing: %s (#1933)", async (_, text, sent) => {
    const received = join(tempDir("kesha-engine-textlang-received-"), "text");
    const path = langDetectEngine(
      "kesha-engine-textlang-limit-",
      "detect-text-lang",
      `  cat > '${received}'
  if [ "$(wc -c < '${received}')" -gt 20000 ]; then
    printf '%s\\n' '{"kind":"error","code":"E_TEXT_TOO_LONG","message":"detect-text-lang: stdin exceeds 20000 bytes (5000 characters at most)"}' >&2
    exit 1
  fi
  printf '%s\\n' '{"code":"ru","confidence":0.9}'`,
    );
    const warnings: string[] = [];
    await withEngineEnv(path, async () => {
      expect(await detectTextLanguageEngine(text, { onWarning: (message) => warnings.push(message) })).toEqual({ code: "ru", confidence: 0.9 });
    });
    expect(warnings).toEqual([]);
    expect(readFileSync(received, "utf8")).toBe(sent);
  });
});
