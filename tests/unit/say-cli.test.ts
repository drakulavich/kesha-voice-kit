import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deviceOutRefusal, sayCommand, shouldRejectMissingSayText } from "../../src/cli/say";
import { parseArgs } from "citty";
import { setColorEnabled } from "../../src/log";
import { describeJson, saveEngineEnv, writeOutParsingEngine } from "../helpers/fake-engine";

// picocolors turns colour on under CI, and this harness captures the raw stderr bytes.
setColorEnabled(false);

describe("say CLI input guard (#324 P1)", () => {
  test("rejects missing text only when stdin is a TTY", () => {
    expect(shouldRejectMissingSayText(undefined, true)).toBe(true);
  });

  test("allows piped stdin when text is omitted", () => {
    expect(shouldRejectMissingSayText(undefined, false)).toBe(false);
    expect(shouldRejectMissingSayText(undefined, undefined)).toBe(false);
  });

  test("allows explicit positional text even from a TTY", () => {
    expect(shouldRejectMissingSayText("Hello", true)).toBe(false);
  });

  // T1-2: an explicit "" is text the user gave, so it is E_TEXT_EMPTY rather than a reason to read stdin.
  test("an explicitly empty positional is not the missing-text case, on a TTY or off it", () => {
    expect(shouldRejectMissingSayText("", true)).toBe(false);
    expect(shouldRejectMissingSayText("", false)).toBe(false);
  });
});

// T1-15: `--out /dev/stdout` reported `Saved` and exit 0 while delivering zero bytes.
describe("say --out destinations (T1-15)", () => {
  test("a regular file and a FIFO are accepted", () => {
    if (process.platform === "win32") return;
    const dir = mkdtempSync(join(tmpdir(), "kesha-say-out-dest-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "note.wav");
    writeFileSync(file, "");
    const fifo = join(dir, "note.fifo");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);

    expect(deviceOutRefusal(file)).toBeNull();
    expect(deviceOutRefusal(fifo)).toBeNull();
    expect(deviceOutRefusal(join(dir, "not-created-yet.wav"))).toBeNull();
    expect(deviceOutRefusal(undefined)).toBeNull();
  });

  test("a character device is refused, naming the plain-stdout default", () => {
    if (process.platform === "win32") return;
    for (const path of ["/dev/stdout", "/dev/stderr", "/dev/fd/1", "/dev/null"]) {
      const refusal = deviceOutRefusal(path);
      expect(refusal).toContain(`--out ${path} is a character device`);
      expect(refusal).toContain("omit --out to write it to stdout");
    }
  });
});

class ExitCalled extends Error {
  constructor(readonly code: number) {
    super(`process.exit(${code})`);
  }
}

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const undo of cleanups.splice(0).reverse()) undo();
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A stub engine whose `say` fails the way the real one does: a protocol 4 error event and a status. */
function failingEngine(exitCode: number, code: string, message: string): string {
  const dir = tempDir("kesha-say-fail-");
  const binPath = join(dir, "kesha-engine");
  writeFileSync(
    binPath,
    `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ features: ["tts"] })}'\n  exit 0\nfi\ncat > /dev/null\nprintf '%s\\n' '{"kind":"error","code":"${code}","message":"${message}"}' >&2\nexit ${exitCode}\n`,
  );
  chmodSync(binPath, 0o755);
  cleanups.push(saveEngineEnv());
  process.env.KESHA_ENGINE_BIN = binPath;
  return binPath;
}

/** Runs `kesha say` in-process and returns the status it exits with plus everything it wrote to stderr/stdout. */
async function runSay(args: Record<string, unknown>, rawArgs: string[] = []): Promise<{ exitCode: number; stderr: string; stdout: string }> {
  const savedExit = process.exit;
  const savedWrite = process.stderr.write;
  const savedStdoutWrite = process.stdout.write;
  let stderr = "";
  let stdout = "";
  process.stderr.write = ((chunk: unknown) => {
    stderr += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  process.stdout.write = ((chunk: unknown) => {
    stdout += chunk instanceof Uint8Array ? new TextDecoder().decode(chunk) : String(chunk);
    return true;
  }) as typeof process.stdout.write;
  process.exit = ((code?: number) => {
    throw new ExitCalled(code ?? 0);
  }) as typeof process.exit;
  try {
    await sayCommand.run?.({ args, rawArgs } as never);
    return { exitCode: 0, stderr, stdout };
  } catch (err) {
    if (err instanceof ExitCalled) return { exitCode: err.code, stderr, stdout };
    throw err;
  } finally {
    process.exit = savedExit;
    process.stderr.write = savedWrite;
    process.stdout.write = savedStdoutWrite;
  }
}

const skipOnWin32 = process.platform === "win32" ? test.skip : test;

// Nothing exercised this path: `say.test.ts` only ever hands the CLI an engine that succeeds,
// so a failure flattened into "exit 1, generic message" would have gone unnoticed.
describe("kesha say relays an engine failure", () => {
  skipOnWin32("exits with the engine's own status and prints its stderr", async () => {
    failingEngine(3, "E_VOICE_NOT_FOUND", "voice zz-nobody is not installed");

    const { exitCode, stderr } = await runSay({
      text: "Hello",
      voice: "zz-nobody",
      out: join(tempDir("kesha-say-out-"), "reply.wav"),
      rate: "1.0",
    });

    expect(exitCode).toBe(3);
    expect(stderr).toContain("E_VOICE_NOT_FOUND");
    expect(stderr).toContain("voice zz-nobody is not installed");
  });

  skipOnWin32("does not swallow a failure into a success exit", async () => {
    failingEngine(1, "E_INTERNAL", "synthesis aborted");

    const { exitCode, stderr } = await runSay({ text: "Hello", voice: "en-am_michael", rate: "1.0" });

    expect(exitCode).toBe(1);
    expect(stderr).toContain("synthesis aborted");
  });
});

function engineRecordedAs(version: string): void {
  const binPath = join(tempDir("kesha-say-old-engine-"), "kesha-engine");
  writeFileSync(
    binPath,
    `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ features: ["tts"] })}'\n  exit 0\nfi\nif [ "$1" = "detect-text-lang" ]; then\n  if [ -z "$2" ]; then\n    printf '%s\\n' 'Usage: kesha-engine detect-text-lang <TEXT>' >&2\n    exit 2\n  fi\n  printf '%s\\n' '{"code":"ru","confidence":0.9}'\n  exit 0\nfi\ncat > /dev/null\nprintf RIFF\nexit 0\n`,
  );
  chmodSync(binPath, 0o755);
  writeFileSync(`${binPath}.version`, `${version}\n`);
  cleanups.push(saveEngineEnv());
  process.env.KESHA_ENGINE_BIN = binPath;
}

describe("kesha say refuses an engine older than the CLI supports (#1365)", () => {
  skipOnWin32("an engine recorded as 1.25.0 is refused before detection or synthesis, naming both versions", async () => {
    engineRecordedAs("1.25.0");
    const { exitCode, stderr, stdout } = await runSay({ text: "Привет, как дела", rate: "1.0" });
    expect(exitCode).toBe(1);
    expect(stderr).toContain("error [E_ENGINE_PROTOCOL]:");
    expect(stderr).toContain("v1.25.0");
    expect(stderr).toContain("v1.26.0");
    expect(stderr).toContain("kesha install");
    expect(stderr).not.toContain("Text language detection failed");
    expect(stdout).toBe("");
  });

  skipOnWin32("with an explicit voice, an engine recorded as 1.25.0 is still refused before synthesis", async () => {
    engineRecordedAs("1.25.0");
    const { exitCode, stderr, stdout } = await runSay({ text: "Hello", voice: "en-am_michael", rate: "1.0" });
    expect(exitCode).toBe(1);
    expect(stderr).toContain("error [E_ENGINE_PROTOCOL]:");
    expect(stderr).toContain("v1.26.0 or newer");
    expect(stdout).toBe("");
  });

  skipOnWin32("an engine recorded as 1.26.0 is not refused", async () => {
    engineRecordedAs("1.26.0");
    const { exitCode, stderr } = await runSay({ text: "Hello", voice: "en-am_michael", rate: "1.0" });
    expect(stderr).not.toContain("E_ENGINE_PROTOCOL");
    expect(exitCode).toBe(0);
  });
});

describe("kesha say with an explicitly empty positional (T1-2)", () => {
  skipOnWin32("is E_TEXT_EMPTY exit 2 and never reaches the engine", async () => {
    failingEngine(3, "E_VOICE_NOT_FOUND", "the engine must not have been asked");
    const { exitCode, stderr, stdout } = await runSay({ text: "", rate: "1.0" });
    expect(exitCode).toBe(2);
    expect(stderr.trim()).toBe("error [E_TEXT_EMPTY]: text is empty");
    expect(stdout).toBe("");
  });

  skipOnWin32("does not announce synthesis to an --out file it will never write", async () => {
    failingEngine(3, "E_VOICE_NOT_FOUND", "the engine must not have been asked");
    const out = join(tempDir("kesha-say-empty-out-"), "e.wav");
    const { exitCode, stderr } = await runSay({ text: "", out, rate: "1.0" });
    expect(exitCode).toBe(2);
    expect(stderr).not.toContain("Synthesizing");
  });
});

describe("kesha say --out with a file name starting with - (#1503)", () => {
  skipOnWin32("writes the file instead of the engine reading the name as a flag", async () => {
    cleanups.push(saveEngineEnv());
    process.env.KESHA_ENGINE_BIN = writeOutParsingEngine("kesha-engine-say-dash-", "say", ["tts"]);
    const dir = tempDir("kesha-say-dash-out-");
    const cwd = process.cwd();
    process.chdir(dir);
    cleanups.push(() => process.chdir(cwd));

    const { exitCode, stderr } = await runSay({ text: "Hello", voice: "en-am_michael", out: "-x.wav", rate: "1.0" });

    expect(stderr).not.toContain("E_INVALID_ARG");
    expect(exitCode).toBe(0);
    expect(readFileSync(join(dir, "-x.wav"), "utf8")).toBe("RIFF");
  });
});

describe("kesha say --out with an extension kesha cannot encode (#1473 S2-4)", () => {
  skipOnWin32("is E_INVALID_ARG exit 2 naming the supported extensions, and writes nothing", async () => {
    failingEngine(3, "E_VOICE_NOT_FOUND", "the engine must not have been asked");
    const dir = tempDir("kesha-say-mp3-");
    for (const name of ["x.mp3", "x.m4a"]) {
      const out = join(dir, name);
      const { exitCode, stderr } = await runSay({ text: "hi", voice: "en-am_michael", out, rate: "1.0" });
      expect(exitCode).toBe(2);
      expect(stderr).toContain("E_INVALID_ARG");
      expect(stderr).toContain(".wav, .ogg, .opus, .oga, .flac");
      expect(stderr).not.toContain("E_VOICE_NOT_FOUND");
      expect(existsSync(out)).toBe(false);
    }
  });

  skipOnWin32("an extensionless name and every supported extension still synthesize", async () => {
    cleanups.push(saveEngineEnv());
    process.env.KESHA_ENGINE_BIN = writeOutParsingEngine("kesha-engine-say-ext-", "say", ["tts"]);
    const dir = tempDir("kesha-say-ext-");
    for (const name of ["reply", "x.wav", "x.OGG", "x.opus", "x.oga", "x.flac"]) {
      const out = join(dir, name);
      const { exitCode } = await runSay({ text: "hi", voice: "en-am_michael", out, rate: "1.0" });
      expect(exitCode).toBe(0);
      expect(readFileSync(out, "utf8")).toBe("RIFF");
    }
  });
});

/** A stub engine whose `say` echoes the text it was given as the audio. */
function echoTextEngine(): void {
  const binPath = join(tempDir("kesha-say-echo-"), "kesha-engine");
  writeFileSync(binPath, `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ features: ["tts"] })}'\n  exit 0\nfi\ncat\n`);
  chmodSync(binPath, 0o755);
  cleanups.push(saveEngineEnv());
  process.env.KESHA_ENGINE_BIN = binPath;
}

describe("kesha say with text starting with a negative number (#1473 S2-5)", () => {
  skipOnWin32("synthesizes the whole text", async () => {
    echoTextEngine();
    const rawArgs = ["-5 degrees outside", "--voice", "en-am_michael"];
    const { exitCode, stderr, stdout } = await runSay(parseArgs(rawArgs, sayCommand.args as never), rawArgs);
    expect(stderr).not.toContain("E_TEXT_EMPTY");
    expect(exitCode).toBe(0);
    expect(stdout).toBe("-5 degrees outside");
  });
});

// T1-14: a FluidAudio line quoted the user's whole input, and the transcript then echoed it again.
describe("kesha say reports a non-event engine line once, bounded", () => {
  skipOnWin32("quotes at most 200 characters of it and does not echo the input again", async () => {
    const token = "x".repeat(400);
    const dir = tempDir("kesha-say-rawline-");
    const binPath = join(dir, "kesha-engine");
    writeFileSync(
      binPath,
      `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ features: ["tts"] })}'\n  exit 0\nfi\ncat > /dev/null\nprintf '[WARN] G2P failed on word %s\\n' "${token}" >&2\nexit 4\n`,
    );
    chmodSync(binPath, 0o755);
    cleanups.push(saveEngineEnv());
    process.env.KESHA_ENGINE_BIN = binPath;

    const { exitCode, stderr } = await runSay({ text: "Hello", voice: "en-am_michael", rate: "1.0" });

    expect(exitCode).toBe(4);
    expect(stderr).toContain("error [E_INTERNAL]: kesha-engine say wrote a line that is not a protocol event:");
    expect(stderr).toContain("…");
    expect(stderr).not.toContain(token);
    expect(stderr.split("[WARN] G2P failed on word")).toHaveLength(2);
  });
});

/** A stub engine whose `say --list-voices` fails with a protocol 4 error event and a status, after answering `describe`. */
function failingListVoicesEngine(exitCode: number, code: string, message: string): string {
  const dir = tempDir("kesha-say-listfail-");
  const binPath = join(dir, "kesha-engine");
  writeFileSync(
    binPath,
    `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ features: ["tts"] })}'\n  exit 0\nfi\nif [ "$1" = "say" ] && [ "$2" = "--list-voices" ]; then\n  printf '%s\\n' '{"kind":"error","code":"${code}","message":"${message}"}' >&2\n  exit ${exitCode}\nfi\necho "unexpected invocation: $*" >&2\nexit 99\n`,
  );
  chmodSync(binPath, 0o755);
  cleanups.push(saveEngineEnv());
  process.env.KESHA_ENGINE_BIN = binPath;
  return binPath;
}

/** A stub engine whose `say --list-voices` succeeds but writes untrimmed ids with a blank line, after answering `describe`. */
function untrimmedListVoicesEngine(): string {
  const dir = tempDir("kesha-say-listuntrim-");
  const binPath = join(dir, "kesha-engine");
  writeFileSync(
    binPath,
    `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ features: ["tts"] })}'\n  exit 0\nfi\nif [ "$1" = "say" ] && [ "$2" = "--list-voices" ]; then\n  printf '  en-am_adam  \\n\\nru-vosk-m02\\n'\n  exit 0\nfi\necho "unexpected invocation: $*" >&2\nexit 99\n`,
  );
  chmodSync(binPath, 0o755);
  cleanups.push(saveEngineEnv());
  process.env.KESHA_ENGINE_BIN = binPath;
  return binPath;
}

/** A stub engine whose `say --list-voices` reports a genuine error event on stderr, still prints voice ids on stdout, and exits 0 — the well-formed-error-but-exit-0 case Greptile flagged on #1162. */
function listVoicesErrorEventExitsZero(code: string, message: string): string {
  const dir = tempDir("kesha-say-listerr0-");
  const binPath = join(dir, "kesha-engine");
  writeFileSync(
    binPath,
    `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ features: ["tts"] })}'\n  exit 0\nfi\nif [ "$1" = "say" ] && [ "$2" = "--list-voices" ]; then\n  printf '%s\\n' '{"kind":"error","code":"${code}","message":"${message}"}' >&2\n  printf 'en-am_michael\\nru-vosk-m02\\n'\n  exit 0\nfi\necho "unexpected invocation: $*" >&2\nexit 99\n`,
  );
  chmodSync(binPath, 0o755);
  cleanups.push(saveEngineEnv());
  process.env.KESHA_ENGINE_BIN = binPath;
  return binPath;
}

/** A stub engine that answers `describe` with the given features and refuses anything else. */
function engineAdvertising(features: string[]): string {
  const dir = tempDir("kesha-say-describe-");
  const binPath = join(dir, "kesha-engine");
  writeFileSync(
    binPath,
    `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ features })}'\n  exit 0\nfi\necho "unexpected invocation: $@" >&2\nexit 9\n`,
  );
  chmodSync(binPath, 0o755);
  cleanups.push(saveEngineEnv());
  process.env.KESHA_ENGINE_BIN = binPath;
  return binPath;
}

/** A stub engine that fails `describe` outright, the way an engine predating protocol 4 would. */
function engineWithoutDescribe(exitCode: number): string {
  const dir = tempDir("kesha-say-nodescribe-");
  const binPath = join(dir, "kesha-engine");
  writeFileSync(binPath, `#!/bin/sh\nexit ${exitCode}\n`);
  chmodSync(binPath, 0o755);
  cleanups.push(saveEngineEnv());
  process.env.KESHA_ENGINE_BIN = binPath;
  return binPath;
}

/** A stub engine whose `describe` answers with a genuine protocol 4 error event, not just a bad exit status. */
function engineDescribeReportsError(exitCode: number, code: string, message: string): string {
  const dir = tempDir("kesha-say-describe-err-");
  const binPath = join(dir, "kesha-engine");
  writeFileSync(
    binPath,
    `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '{"kind":"error","code":"${code}","message":"${message}"}' >&2\n  exit ${exitCode}\nfi\necho "unexpected invocation: $*" >&2\nexit 99\n`,
  );
  chmodSync(binPath, 0o755);
  cleanups.push(saveEngineEnv());
  process.env.KESHA_ENGINE_BIN = binPath;
  return binPath;
}

/** Points `KESHA_ENGINE_BIN` at a path with nothing there, the way an unfinished install would. */
function missingEngine(): string {
  const dir = tempDir("kesha-say-missing-");
  const binPath = join(dir, "kesha-engine");
  cleanups.push(saveEngineEnv());
  process.env.KESHA_ENGINE_BIN = binPath;
  return binPath;
}

// getDescribe()/validateArgv() throw a KeshaError with no exit code; it must not flatten to E_INTERNAL/exit 4.
describe("kesha say relays a bare KeshaError from the describe/validateArgv preflight", () => {
  skipOnWin32("an ungated flag reports E_INVALID_ARG and exits 2, never spawning `say`", async () => {
    engineAdvertising(["tts"]);

    const { exitCode, stderr } = await runSay({ text: "Hello", voice: "en-am_michael", rate: "1.2" });

    expect(exitCode).toBe(2);
    expect(stderr).toContain("error [E_INVALID_ARG]:");
    expect(stderr).not.toContain("unexpected invocation");
  });

  skipOnWin32("an engine that fails `describe` reports E_ENGINE_PROTOCOL and exits 1, not the probe's own status", async () => {
    engineWithoutDescribe(2);

    const { exitCode, stderr } = await runSay({ text: "Hello", voice: "en-am_michael", rate: "1.0" });

    expect(exitCode).toBe(1);
    expect(stderr).toContain("error [E_ENGINE_PROTOCOL]:");
    expect(stderr).toContain("kesha install");
  });

  skipOnWin32("a missing/unspawnable engine reports E_ENGINE_SPAWN and exits 1", async () => {
    missingEngine();

    const { exitCode, stderr } = await runSay({ text: "Hello", voice: "en-am_michael", rate: "1.0" });

    expect(exitCode).toBe(1);
    expect(stderr).toContain("error [E_ENGINE_SPAWN]:");
    expect(stderr).toContain("kesha install");
  });
});

describe("kesha say --list-voices speaks protocol 4", () => {
  skipOnWin32("an engine that fails the listing exits with its status and prints the coded line", async () => {
    failingListVoicesEngine(3, "E_MODEL_MISSING", "no voices installed");
    const { exitCode, stderr } = await runSay({ "list-voices": true });
    expect(exitCode).toBe(3);
    expect(stderr).toContain("error [E_MODEL_MISSING]: no voices installed");
  });

  skipOnWin32("a build without tts is refused before any spawn", async () => {
    // No tts feature means no `say` subcommand at all (describe.rs's `("say", _) => TTS_BUILD`), not a gated flag.
    engineAdvertising([]);
    const { exitCode, stderr } = await runSay({ "list-voices": true });
    expect(exitCode).toBe(2);
    expect(stderr).toContain("error [E_INVALID_ARG]:");
    expect(stderr).toContain("kesha-engine has no `say` subcommand");
    expect(stderr).not.toContain("unexpected invocation");
  });

  skipOnWin32("an engine that fails `describe` is E_ENGINE_PROTOCOL, exit 1", async () => {
    engineWithoutDescribe(3);
    const { exitCode, stderr } = await runSay({ "list-voices": true });
    expect(exitCode).toBe(1);
    expect(stderr).toContain("error [E_ENGINE_PROTOCOL]:");
    expect(stderr).toContain("kesha install");
  });

  skipOnWin32("an engine whose describe reports an error event exits with its own status, not 4", async () => {
    engineDescribeReportsError(1, "E_MODEL_MISSING", "the TTS bundle is missing");
    const { exitCode, stderr } = await runSay({ "list-voices": true });
    expect(exitCode).toBe(1);
    expect(stderr).toContain("error [E_MODEL_MISSING]: the TTS bundle is missing");
  });

  skipOnWin32("trims each id and drops blank lines before printing them", async () => {
    untrimmedListVoicesEngine();
    const { exitCode, stdout } = await runSay({ "list-voices": true });
    expect(exitCode).toBe(0);
    expect(stdout).toBe("en-am_adam\nru-vosk-m02\n");
  });

  skipOnWin32("an error event fails the listing even though the engine exits 0, and no ids reach stdout", async () => {
    listVoicesErrorEventExitsZero("E_MODEL_MISSING", "the TTS bundle is missing");
    const { exitCode, stderr, stdout } = await runSay({ "list-voices": true });
    expect(exitCode).toBe(4);
    expect(stderr).toContain("error [E_MODEL_MISSING]: the TTS bundle is missing");
    expect(stdout).toBe("");
  });
});

/**
 * A stub engine that logs the argv of every call but `describe`, one line per call, answers `say` with
 * audio, and writes `voiceEvent` as the `voice` event when it was handed `--voice auto`.
 */
function routingEngine(features: string[], voiceEvent?: string): { calls: () => string[] } {
  const dir = tempDir("kesha-say-routing-");
  const binPath = join(dir, "kesha-engine");
  const log = join(dir, "calls");
  const event = voiceEvent === undefined ? "" : `printf '%s\\n' '{"kind":"voice","voice":"${voiceEvent}"}' >&2`;
  writeFileSync(
    binPath,
    `#!/bin/sh
if [ "$1" = "describe" ]; then
  printf '%s\\n' '${describeJson({ features })}'
  exit 0
fi
printf '%s\\n' "$*" >> '${log}'
cat > /dev/null
case " $* " in *" --voice auto "*) ${event || ":"} ;; esac
printf RIFF
exit 0
`,
  );
  chmodSync(binPath, 0o755);
  cleanups.push(saveEngineEnv());
  process.env.KESHA_ENGINE_BIN = binPath;
  return { calls: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []) };
}

describe("kesha say leaves the voice to the Engine (#1676)", () => {
  skipOnWin32("one Engine process: an Engine with voice routing is asked once, for say --voice auto", async () => {
    const engine = routingEngine(["tts", "tts.voice_routing"], "ru-vosk-m02");
    const { exitCode, stderr } = await runSay({ text: "Привет", rate: "1.0" });
    expect(stderr).toBe("");
    expect(exitCode).toBe(0);
    expect(engine.calls()).toEqual(["say --voice auto"]);
  });

  skipOnWin32("one Engine process: --lang still reaches the Engine beside --voice auto", async () => {
    const engine = routingEngine(["tts", "tts.voice_routing"], "ru-vosk-m02");
    const { exitCode } = await runSay({ text: "Сборка прошла успешно", lang: "ru", rate: "1.0" });
    expect(exitCode).toBe(0);
    expect(engine.calls()).toEqual(["say --voice auto --lang ru"]);
  });

  skipOnWin32("an explicit --voice is passed as given and never replaced by auto", async () => {
    const engine = routingEngine(["tts", "tts.voice_routing"]);
    const { exitCode } = await runSay({ text: "Привет", voice: "ru-vosk-f01", rate: "1.0" });
    expect(exitCode).toBe(0);
    expect(engine.calls()).toEqual(["say --voice ru-vosk-f01"]);
  });

  skipOnWin32("older Engine: without tts.voice_routing the CLI passes no --voice and the run exits 0", async () => {
    const engine = routingEngine(["tts"]);
    const { exitCode, stderr } = await runSay({ text: "Hola", rate: "1.0" });
    expect(stderr).toBe("");
    expect(exitCode).toBe(0);
    expect(engine.calls()).toEqual(["say"]);
  });

  skipOnWin32("--verbose names the voice the Engine's voice event reported", async () => {
    routingEngine(["tts", "tts.voice_routing"], "macos-com.apple.voice.compact.ja-JP.Otoya");
    const { exitCode, stderr } = await runSay({ text: "こんにちは世界", rate: "1.0", verbose: true });
    expect(exitCode).toBe(0);
    expect(stderr).toContain("Voice: macos-com.apple.voice.compact.ja-JP.Otoya\n");
  });
});
