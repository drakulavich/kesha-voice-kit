import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { MAX_TEXT_CHARS } from "../../src/synth";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { engineVersion } from "../../src/package-info";
import { engineTarget } from "../../src/engine-targets";
import { SUBCOMMAND_NAMES } from "../../src/cli/dispatch";
import { pidIsAlive, stubbornShell, waitForPidExit, waitForPidFile } from "../helpers/process";
import { describeDocument, describeJson, writeTranscribingEngine } from "../helpers/fake-engine";
import { wav } from "../helpers/loop-engine";
import { tempDir as makeTempDir } from "../helpers/temp-dir";
import { DEFAULT_TIMEOUT_MS, runCliScenario, type CliScenarioOptions, type CliScenarioResult } from "./cli-scenario";

// bun's 5 s per-test default sits below the harness budget, so a scenario dies by
// opaque SIGTERM before it can report what the CLI had managed to do (#805).
setDefaultTimeout(DEFAULT_TIMEOUT_MS * 2);

const DEFAULT_CWD = `${import.meta.dir}/../..`;
const NO_SERVER = process.platform === "win32" ? "kesha serve has no socket on Windows: stop kesha serve to free its models" : "kesha serve is not running";

async function runCli(args: string[], opts: CliScenarioOptions = {}): Promise<CliScenarioResult> {
  return runCliScenario(args, opts);
}

function isolatedEnv(dir = makeTempDir("kesha-cli-contract-")): {
  HOME: string;
  KESHA_CACHE_DIR: string;
  KESHA_LOG_DIR: string;
  KESHA_STATS_DB: string;
} {
  return {
    HOME: dir,
    KESHA_CACHE_DIR: join(dir, "cache"),
    KESHA_LOG_DIR: join(dir, "logs"),
    KESHA_STATS_DB: join(dir, "stats.sqlite"),
  };
}

function enableDiagnosticLogs(logDir: string): void {
  mkdirSync(logDir, { recursive: true });
  writeFileSync(join(logDir, "diagnostic-logs.json"), `${JSON.stringify({ mode: "on" })}\n`);
}

function readDiagnosticLog(logDir: string): { raw: string; events: Array<Record<string, unknown>> } {
  const raw = readFileSync(join(logDir, "kesha.ndjson"), "utf8");
  return {
    raw,
    events: raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  };
}

function createFakeEngine(dir: string): string {
  const enginePath = join(dir, "kesha-engine");
  writeFileSync(
    enginePath,
    `#!${process.execPath}
import { appendFileSync } from "node:fs";
const args = Bun.argv.slice(2);

if (process.env.KESHA_FAKE_FAIL_COMMAND === args[0]) {
  console.error(JSON.stringify({ kind: "error", code: "E_INTERNAL", message: "fake " + args[0] + " failed" }));
  process.exit(1);
}

if (args[0] === "describe") {
  const doc = JSON.parse(
    process.env.KESHA_FAKE_COHERE
      ? ${JSON.stringify(
        describeJson({
          backend: "fake",
          features: ["transcribe.cohere", "transcribe.lang_id", "tts"],
          asr: {
            models: [
              { name: "parakeet", languages: ["en", "ru"] },
              { name: "cohere", languages: ["en", "ja"], state: "missing" },
            ],
          },
        }),
      )}
      : ${JSON.stringify(describeJson({ backend: "fake", features: ["transcribe.gigaam", "tts"] }))},
  );
  if (!process.env.KESHA_FAKE_TEXT_LANG_UNSUPPORTED) doc.features.push("detect-text-lang");
  console.log(JSON.stringify(doc));
  process.exit(0);
}

if (args[0] === "detect-lang") {
  if (process.env.KESHA_FAKE_DETECT_LANG_ERROR) {
    console.error(JSON.stringify({ kind: "error", code: "E_MODEL_MISSING", message: process.env.KESHA_FAKE_DETECT_LANG_ERROR }));
    process.exit(1);
  }
  if (process.env.KESHA_FAKE_DETECT_LANG_MARKER) {
    appendFileSync(process.env.KESHA_FAKE_DETECT_LANG_MARKER, "called\\n");
  }
  console.log(JSON.stringify({ code: process.env.KESHA_FAKE_DETECT_LANG_CODE ?? "ru", confidence: Number(process.env.KESHA_FAKE_DETECT_LANG_CONFIDENCE ?? "0.99") }));
  process.exit(0);
}

if (args[0] === "detect-text-lang") {
  if (process.env.KESHA_FAKE_TEXT_LANG_UNSUPPORTED) {
    console.error("detect-text-lang is only available on macOS");
    process.exit(1);
  }
  console.log(JSON.stringify({ code: process.env.KESHA_FAKE_TEXT_LANG_CODE ?? "ru", confidence: Number(process.env.KESHA_FAKE_TEXT_LANG_CONFIDENCE ?? "0.98") }));
  process.exit(0);
}

if (args[0] === "transcribe") {
  if (process.env.KESHA_FAKE_TRANSCRIBE_ERROR) {
    const raw = process.env.KESHA_FAKE_TRANSCRIBE_ERROR;
    const coded = raw.match(/^error \\[([A-Z0-9_]+)\\]: ([\\s\\S]*)$/);
    console.error(JSON.stringify({
      kind: "error",
      code: coded ? coded[1] : "E_TRANSCRIBE_FAILED",
      message: coded ? coded[2] : raw,
    }));
    process.exit(Number(process.env.KESHA_FAKE_TRANSCRIBE_EXIT ?? "42"));
  }
  if (process.env.KESHA_FAKE_ASR_EVENT) console.error(process.env.KESHA_FAKE_ASR_EVENT);
  console.log(args.includes("--no-vad") ? "Привет без VAD" : "Привет с воркшопа");
  process.exit(0);
}

if (args[0] === "say") {
  const out = args.find((a) => a.startsWith("--out="))?.slice(6);
  await Bun.write(out ?? Bun.stdout, new Uint8Array(Number(process.env.KESHA_FAKE_SAY_BYTES || "4096")));
  process.exit(0);
}

if (args[0] === "record") {
  console.error(JSON.stringify({ kind: "progress", message: "Listening (16000 Hz)... stop with Ctrl-C." }));
  console.error(JSON.stringify({ kind: "progress", message: "Recorded " + args.find((a) => a.startsWith("--out=")).slice(6) }));
  process.exit(0);
}

if (args[0] === "install") {
  if (process.env.KESHA_FAKE_INSTALL_ERROR) {
    console.error(process.env.KESHA_FAKE_INSTALL_ERROR);
    process.exit(42);
  }
  if (process.env.KESHA_FAKE_INSTALL_RAW_LINE) {
    console.error(JSON.stringify({ kind: "progress", message: "GET parakeet" }));
    console.error(process.env.KESHA_FAKE_INSTALL_RAW_LINE);
    console.error(JSON.stringify({ kind: "progress", message: "OK  parakeet" }));
  }
  if (process.env.KESHA_FAKE_INSTALL_SILENT_EXIT) {
    process.exit(Number(process.env.KESHA_FAKE_INSTALL_SILENT_EXIT));
  }
  if (process.env.KESHA_FAKE_INSTALL_ARGS_PATH) {
    await Bun.write(process.env.KESHA_FAKE_INSTALL_ARGS_PATH, JSON.stringify(args.slice(1)));
  }
  process.exit(0);
}

console.error("unexpected fake engine args: " + JSON.stringify(args));
process.exit(2);
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

/** A `gh` that never answers, shadowing the scenario's fast stub via a PATH override. */
function createWedgedGh(dir: string): string {
  const binDir = join(dir, "wedged-bin");
  mkdirSync(binDir, { recursive: true });
  const staging = join(binDir, "gh.staging");
  writeFileSync(staging, "#!/bin/sh\nexec sleep 30\n");
  chmodSync(staging, 0o755);
  renameSync(staging, join(binDir, "gh"));
  return binDir;
}

function markFakeEngineInstalled(enginePath: string): void {
  writeFileSync(`${enginePath}.version`, `${engineVersion}\n`);
  if (process.platform === "darwin" && process.arch === "arm64") {
    for (const sidecar of ["kesha-textlang"]) {
      const path = join(dirname(enginePath), sidecar);
      // Must actually run: install re-downloads a sidecar it cannot spawn (#770).
      writeFileSync(path, "#!/bin/sh\nexit 0\n");
      chmodSync(path, 0o755);
    }
  }
}

function createFailingEngine(dir: string): string {
  const enginePath = join(dir, "kesha-engine-fail-on-use");
  writeFileSync(
    enginePath,
    `#!/usr/bin/env bun
console.error("fake engine should not have been invoked: " + JSON.stringify(Bun.argv.slice(2)));
process.exit(99);
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

function createSignalAwareEngine(dir: string, helperPidPath: string): string {
  const enginePath = join(dir, "kesha-engine-signal-aware");
  writeFileSync(
    enginePath,
    `#!${process.execPath}
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ backend: "fake", features: [] }))});
  process.exit(0);
}
if (args[0] === "transcribe") {
  const child = Bun.spawn(["sh", "-c", ${JSON.stringify(stubbornShell("TERM"))}], {
    stdout: "ignore",
    stderr: "ignore",
  });
  await Bun.write(${JSON.stringify(helperPidPath)}, String(child.pid));
  await Bun.sleep(2 ** 31 - 1);
}
if (args[0] === "detect-lang") {
  await Bun.write(${JSON.stringify(helperPidPath)}, String(process.pid));
  await Bun.sleep(2 ** 31 - 1);
}
console.error("unexpected fake engine args: " + JSON.stringify(args));
process.exit(2);
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

function createSiblingCancellationEngine(dir: string, langPidPath: string): string {
  const enginePath = join(dir, "kesha-engine-sibling-cancel");
  writeFileSync(
    enginePath,
    `#!${process.execPath}
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ backend: "fake", features: [] }))});
  process.exit(0);
}
if (args[0] === "detect-lang") {
  await Bun.write(${JSON.stringify(langPidPath)}, String(process.pid));
  await Bun.sleep(2 ** 31 - 1);
}
if (args[0] === "transcribe") {
  await Bun.sleep(100);
  console.error("transcribe failed quickly");
  process.exit(42);
}
if (args[0] === "detect-text-lang") {
  console.log(JSON.stringify({ code: "en", confidence: 0.95 }));
  process.exit(0);
}
console.error("unexpected fake engine args: " + JSON.stringify(args));
process.exit(2);
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

function createHangingTranscribeEngine(dir: string, enginePidPath: string): string {
  const enginePath = join(dir, "kesha-engine-transcribe-hang");
  writeFileSync(
    enginePath,
    `#!${process.execPath}
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ backend: "fake", features: [] }))});
  process.exit(0);
}
if (args[0] === "transcribe") {
  await Bun.write(${JSON.stringify(enginePidPath)}, String(process.pid));
  await Bun.sleep(2 ** 31 - 1);
}
console.error("unexpected fake engine args: " + JSON.stringify(args));
process.exit(2);
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

function createSignalIgnoringTranscribeEngine(dir: string, enginePidPath: string): string {
  const enginePath = join(dir, "kesha-engine-transcribe-ignores-signals");
  writeFileSync(
    enginePath,
    `#!${process.execPath}
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ backend: "fake", features: [] }))});
  process.exit(0);
}
if (args[0] === "transcribe") {
  process.on("SIGINT", () => {});
  process.on("SIGTERM", () => {});
  await Bun.write(${JSON.stringify(enginePidPath)}, String(process.pid));
  await Bun.sleep(2 ** 31 - 1);
}
console.error("unexpected fake engine args: " + JSON.stringify(args));
process.exit(2);
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

/** Hangs in `transcribe` like `createHangingTranscribeEngine`, but appends a pid line per spawn so a batch can show how many engines it started. */
function createPidLoggingTranscribeEngine(dir: string, enginePidsPath: string): string {
  const enginePath = join(dir, "kesha-engine-transcribe-pid-log");
  writeFileSync(
    enginePath,
    `#!${process.execPath}
import { appendFileSync } from "fs";
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ backend: "fake", features: [] }))});
  process.exit(0);
}
if (args[0] === "transcribe") {
  appendFileSync(${JSON.stringify(enginePidsPath)}, process.pid + "\\n");
  await Bun.sleep(2 ** 31 - 1);
}
console.error("unexpected fake engine args: " + JSON.stringify(args));
process.exit(2);
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

/** Finishes `transcribe` cleanly on SIGINT, the way a cooperative engine does, so the language-ID spawn that follows is the first thing the signal has to refuse. */
function createFinishOnSignalTranscribeEngine(dir: string, enginePidsPath: string): string {
  const enginePath = join(dir, "kesha-engine-transcribe-finish-on-signal");
  writeFileSync(
    enginePath,
    `#!${process.execPath}
import { appendFileSync } from "fs";
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ backend: "fake", features: ["detect-text-lang"] }))});
  process.exit(0);
}
appendFileSync(${JSON.stringify(enginePidsPath)}, process.pid + "\\n");
if (args[0] === "transcribe") {
  process.on("SIGINT", async () => {
    await Bun.write(Bun.stdout, "finished anyway\\n");
    process.exit(0);
  });
}
await Bun.sleep(2 ** 31 - 1);
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

function createHangingRecordEngine(dir: string, enginePidPath: string): string {
  const enginePath = join(dir, "kesha-engine-record-hang");
  writeFileSync(
    enginePath,
    `#!${process.execPath}
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ backend: "fake", features: [] }))});
  process.exit(0);
}
if (args[0] === "record") {
  await Bun.write(${JSON.stringify(enginePidPath)}, String(process.pid));
  await Bun.sleep(2 ** 31 - 1);
}
console.error("unexpected fake engine args: " + JSON.stringify(args));
process.exit(2);
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

function createLifecycleEngine(dir: string, enginePidPath: string, hangsDuring: "probe" | "model-install" | "warmup" | "version-check"): string {
  const enginePath = join(dir, `kesha-engine-${hangsDuring}`);
  // "warmup" reaches the Kokoro warmup only if install's describe-driven gate accepts --tts.
  const capabilities =
    hangsDuring === "probe" ? "" : `console.log(${JSON.stringify(describeJson({ backend: "fake", features: hangsDuring === "warmup" ? ["tts"] : [] }))});`;
  const hang = `
  await Bun.write(${JSON.stringify(enginePidPath)}, String(process.pid));
  await Bun.sleep(2 ** 31 - 1);
`;
  writeFileSync(
    enginePath,
    `#!${process.execPath}
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  ${capabilities}
  process.exit(0);
}
if (args[0] === "--version" && ${JSON.stringify(hangsDuring)} !== "probe" && ${JSON.stringify(hangsDuring)} !== "version-check") {
  console.log("kesha-engine ${engineVersion}");
  process.exit(0);
}
if (
  (${JSON.stringify(hangsDuring)} === "probe" && args[0] === "--version") ||
  (${JSON.stringify(hangsDuring)} === "model-install" && args[0] === "install") ||
  (${JSON.stringify(hangsDuring)} === "warmup" && args[0] === "say") ||
  (${JSON.stringify(hangsDuring)} === "version-check" && args[0] === "--version")
) {${hang}}
if (args[0] === "install") process.exit(0);
console.error("unexpected fake engine args: " + JSON.stringify(args));
process.exit(2);
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

async function interruptInstallAndReadExit(
  args: readonly string[],
  env: Record<string, string>,
  enginePidPath: string,
): Promise<{ exitCode: number | null; engineStopped: boolean; output: Promise<string> }> {
  const proc = Bun.spawn([process.execPath, "run", "src/cli-entry.ts", ...args], {
    cwd: DEFAULT_CWD,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", ...env },
  });
  const output = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]).then((parts) => parts.join(""));
  const enginePid = await waitForPidFile(enginePidPath, 800);
  proc.kill("SIGINT");
  const exitCode = await Promise.race([proc.exited, Bun.sleep(5_000).then(() => null)]);
  let engineStopped = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    if (!pidIsAlive(enginePid)) {
      engineStopped = true;
      break;
    }
    await Bun.sleep(25);
  }
  if (exitCode === null) proc.kill("SIGKILL");
  if (!engineStopped) process.kill(enginePid, "SIGKILL");
  return { exitCode, engineStopped, output };
}

function createListVoicesHangEngine(dir: string, enginePidPath: string): string {
  const enginePath = join(dir, "kesha-engine-listvoices-hang");
  writeFileSync(
    enginePath,
    `#!${process.execPath}
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ backend: "fake", features: ["tts"] }))});
  process.exit(0);
}
if (args[0] === "say" && args[1] === "--list-voices") {
  await Bun.write(${JSON.stringify(enginePidPath)}, String(process.pid));
  await Bun.sleep(2 ** 31 - 1);
}
console.error("unexpected fake engine args: " + JSON.stringify(args));
process.exit(2);
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Runs the CLI under a real shell so its stdout can be redirected or piped. `runCliScenario`
 * drains stdout to completion, so it can never produce the reader-went-away case #1001 is
 * about; `${PIPESTATUS[0]}` reports the CLI's own status rather than the consumer's.
 */
async function runCliWithShellStdout(args: string[], stdoutSuffix: string, env: Record<string, string>): Promise<{ exitCode: number; stderr: string }> {
  const cli = [process.execPath, "run", "src/cli-entry.ts", ...args].map(shellQuote).join(" ");
  const proc = Bun.spawn(["bash", "-c", `${cli} ${stdoutSuffix}; exit \${PIPESTATUS[0]}`], {
    cwd: DEFAULT_CWD,
    stdout: "ignore",
    stderr: "pipe",
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", ...env },
  });
  const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  return { exitCode, stderr };
}

async function runCliPipedTo(
  args: string[],
  consumer: string,
  opts: { env: Record<string, string>; sinkPath: string },
): Promise<{ exitCode: number; stderr: string; stdoutBytes: number }> {
  const run = await runCliWithShellStdout(args, `| ${consumer} > ${shellQuote(opts.sinkPath)}`, opts.env);
  return {
    ...run,
    stdoutBytes: existsSync(opts.sinkPath) ? statSync(opts.sinkPath).size : 0,
  };
}

// 129, 130 and 143 are signal exits, which carry no error line.
const UNCODED_EXITS = new Set([0, 129, 130, 143]);
const CODED_ERROR_LINE = /(^|: )error \[E_[A-Z_]+\]/m;

function expectContract(
  actual: CliScenarioResult,
  expected: {
    exitCode: number;
    stdoutContains?: string[];
    stdoutNotContains?: string[];
    stderrContains?: string[];
    stderrNotContains?: string[];
    stdoutEmpty?: boolean;
    stderrEmpty?: boolean;
  },
): void {
  expect(actual.exitCode).toBe(expected.exitCode);
  if (!UNCODED_EXITS.has(actual.exitCode)) {
    expect(actual.stderr).toMatch(CODED_ERROR_LINE);
  }
  if (expected.stdoutEmpty) expect(actual.stdout).toBe("");
  if (expected.stderrEmpty) expect(actual.stderr).toBe("");
  for (const needle of expected.stdoutContains ?? []) {
    expect(actual.stdout).toContain(needle);
  }
  for (const needle of expected.stdoutNotContains ?? []) {
    expect(actual.stdout).not.toContain(needle);
  }
  for (const needle of expected.stderrContains ?? []) {
    expect(actual.stderr).toContain(needle);
  }
  for (const needle of expected.stderrNotContains ?? []) {
    expect(actual.stderr).not.toContain(needle);
  }
}

describe.concurrent("CLI contracts", () => {
  test("entrypoint help, version, and empty invocation keep stable stream contracts", async () => {
    const help = await runCli(["--help"]);
    expectContract(help, {
      exitCode: 0,
      stdoutContains: ["Kesha Voice Kit", "install", "--help --all", "--json", "--format"],
      stderrEmpty: true,
    });
    const helpLines = help.stdout.trimEnd().split("\n");
    expect(helpLines.length).toBeLessThanOrEqual(24);
    expect(Math.max(...helpLines.map((line) => line.length))).toBeLessThanOrEqual(80);
    const all = await runCli(["--help", "--all"]);
    expectContract(all, {
      exitCode: 0,
      stdoutContains: ["kesha install", "logs", "support-bundle", "--include-errors"],
      stdoutNotContains: ["--timestamps"],
      stderrEmpty: true,
    });
    for (const [, name] of help.stdout.matchAll(/^ {2}([a-z-]+) {2,}/gm)) expect(SUBCOMMAND_NAMES).toContain(name!);
    for (const [flag] of help.stdout.matchAll(/--[a-z-]+/g)) if (flag !== "--help" && flag !== "--all") expect(all.stdout).toContain(flag);
    expect((await runCli(["-h"])).stdout).toBe(help.stdout);
    expectContract(await runCli(["--all"]), { exitCode: 2, stderrContains: ["unknown option --all"] });

    const version = await runCli(["--version"]);
    expectContract(version, { exitCode: 0, stderrEmpty: true });
    expect(version.stdout).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/);
    // The documented short alias must survive the unknown-option gate (Greptile on #1216).
    const short = await runCli(["-v"]);
    expectContract(short, { exitCode: 0, stderrEmpty: true });
    expect(short.stdout).toBe(version.stdout);
    // #1473 S5-9: --version wins over other arguments, and never transcribes a file next to it.
    for (const args of [
      ["--version", "--json"],
      ["--json", "--version"],
      ["--version", "missing.wav"],
      ["-v", "missing.wav"],
    ]) {
      const mixed = await runCli(args);
      expectContract(mixed, { exitCode: 0, stderrEmpty: true });
      expect(mixed.stdout).toBe(version.stdout);
    }
    for (const args of [
      ["say", "--version"],
      ["status", "--version"],
      ["logs", "-v"],
      ["say", "-v"],
    ]) {
      const sub = await runCli(args);
      expectContract(sub, { exitCode: 0, stderrEmpty: true });
      expect(sub.stdout).toBe(version.stdout);
    }

    // S1-1: a consumer that asked for JSON must never receive the usage prose on stdout.
    for (const args of [[], ["--json"]]) {
      const empty = await runCli(args);
      expectContract(empty, {
        exitCode: 2,
        stdoutEmpty: true,
        stderrContains: ["error [E_INVALID_ARG]: no input file", "Usage: kesha <audio_file>"],
      });
      // #938 drift guard, at the observable layer: every dispatchable subcommand must
      // surface in the bare-invocation usage the user actually sees. Coupling the loop
      // to SUBCOMMAND_NAMES makes adding a command without listing it fail here; the
      // per-name line anchor (leading whitespace, then `kesha <name>` followed by a
      // space or end of line) stops a shorter name from prefix-matching a longer one.
      for (const name of SUBCOMMAND_NAMES) {
        expect(empty.stderr).toMatch(new RegExp(`^\\s+kesha ${name}( |$)`, "m"));
      }
    }
  });

  test("help colour follows the terminal and --no-color, not citty's own detection (#1367)", async () => {
    const pipe = { NO_COLOR: "", FORCE_COLOR: "", CI: "", TEST: "", TERM: "xterm-256color" };
    const forced = { ...pipe, FORCE_COLOR: "1" };
    const help = (args: string[], env: Record<string, string>) => runCli(args, { env, stripAnsi: false });

    const piped = await Promise.all([["--help"], ...SUBCOMMAND_NAMES.map((name) => [name, "--help"])].map((args) => help(args, pipe)));
    for (const run of piped) {
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("USAGE");
      expect(run.stdout).not.toContain("\u001b");
    }

    expect((await help(["--help"], forced)).stdout).toContain("\u001b");
    for (const args of [
      ["--help", "--no-color"],
      ["--no-color", "--help"],
      ["say", "--help", "--no-color"],
    ]) {
      const run = await help(args, forced);
      expect(run.stdout).toContain("USAGE");
      expect(run.stdout).not.toContain("\u001b");
    }
  });

  test("validation errors are stderr-only and exit with the documented codes", async () => {
    const cases: Array<{
      name: string;
      args: string[];
      env?: Record<string, string>;
      exitCode: number;
      stderr: string[];
    }> = [
      ...[
        { args: ["--asr", "whisper", "a.wav"], source: "--asr" },
        { args: ["a.wav"], env: { KESHA_ASR: "whisper" }, source: "KESHA_ASR" },
        { args: ["serve", "--port", "0"], env: { KESHA_ASR: "whisper" }, source: "KESHA_ASR" },
      ].map(({ args, env, source }) => ({
        name: `unknown model in ${source}: ${args.join(" ")}`,
        args,
        env,
        exitCode: 2,
        stderr: [`error [E_INVALID_ARG]: ${source} "whisper" is not a speech model; use parakeet, cohere or gigaam.`],
      })),
      {
        name: "json and toon mutex",
        args: ["--json", "--toon", "a.wav"],
        exitCode: 2,
        stderr: ["error [E_INVALID_ARG]: --json and --toon are mutually exclusive"],
      },
      {
        name: "transcript and json mutex",
        args: ["--format", "transcript", "--json", "a.wav"],
        exitCode: 2,
        stderr: ["error [E_INVALID_ARG]: --format transcript is mutually exclusive"],
      },
      {
        name: "include-errors requires a structured format",
        args: ["--include-errors", "a.wav"],
        exitCode: 2,
        stderr: ["error [E_INVALID_ARG]: --include-errors requires --json"],
      },
      {
        name: "vad flags are mutually exclusive",
        args: ["--vad", "--no-vad", "a.wav"],
        exitCode: 2,
        stderr: ["error [E_INVALID_ARG]: --vad and --no-vad are mutually exclusive"],
      },
    ];

    for (const entry of cases) {
      const run = await runCli(entry.args, { env: { ...isolatedEnv(), ...entry.env } });
      expectContract(run, {
        exitCode: entry.exitCode,
        stdoutEmpty: true,
        stderrContains: entry.stderr,
      });
    }
  });

  test("an unknown option is rejected with a coded line and exit 2 before any engine spawn, on transcribe and on subcommands (S9-F3)", async () => {
    const dir = makeTempDir("kesha-cli-contract-unknown-option-");
    const mediaPath = join(dir, "meeting.ogg");
    writeFileSync(mediaPath, "fake media");
    const env = { ...isolatedEnv(dir), KESHA_ENGINE_BIN: createFailingEngine(dir) };
    const cases: Array<{ args: string[]; line: string; stderrNotContains?: string[] }> = [
      {
        args: ["--include-error", mediaPath],
        line: "error [E_INVALID_ARG]: unknown option --include-error (did you mean --include-errors?)",
      },
      {
        args: ["--json", "--timestamps", mediaPath],
        line: "error [E_INVALID_ARG]: unknown option --timestamps (timestamps were removed in 2.13.0)",
      },
      { args: ["--timestamps"], line: "error [E_INVALID_ARG]: unknown option --timestamps (timestamps were removed in 2.13.0)" },
      { args: ["say", "--timestamps", "hello"], line: "error [E_INVALID_ARG]: unknown option --timestamps (timestamps were removed in 2.13.0)" },
      { args: ["--timestamp", mediaPath], line: "error [E_INVALID_ARG]: unknown option --timestamp" },
      {
        args: ["--json", "--speakers", mediaPath],
        line: "error [E_INVALID_ARG]: unknown option --speakers (speaker labels were removed in 2.13.0)",
      },
      { args: ["--speakers"], line: "error [E_INVALID_ARG]: unknown option --speakers (speaker labels were removed in 2.13.0)" },
      {
        args: ["install", "--diarize"],
        line: "error [E_INVALID_ARG]: unknown option --diarize (speaker labels were removed in 2.13.0)",
      },
      {
        args: ["init", "--yes", "--diarize"],
        line: "error [E_INVALID_ARG]: unknown option --diarize (speaker labels were removed in 2.13.0)",
      },
      { args: [mediaPath, "--speaker", "--json"], line: "error [E_INVALID_ARG]: unknown option --speaker" },
      { args: ["--jsom", mediaPath], line: "error [E_INVALID_ARG]: unknown option --jsom (did you mean --json?)" },
      {
        args: ["--languge", "en", mediaPath],
        line: "error [E_INVALID_ARG]: unknown option --languge",
        stderrNotContains: ["en: error", "File not found"],
      },
      { args: ["--frobnicate", mediaPath], line: "error [E_INVALID_ARG]: unknown option --frobnicate" },
      {
        args: ["say", "--voic", "en-am_michael", "hello"],
        line: "error [E_INVALID_ARG]: unknown option --voic (did you mean --voice?)",
      },
      {
        args: ["record", "--frobnicate", "--out", join(dir, "x.wav")],
        line: "error [E_INVALID_ARG]: unknown option --frobnicate",
      },
    ];
    for (const entry of cases) {
      const run = await runCli(entry.args, { env });
      expectContract(run, {
        exitCode: 2,
        stdoutEmpty: true,
        stderrNotContains: ["fake engine should not have been invoked", "Transcribing", ...(entry.stderrNotContains ?? [])],
      });
      expect(run.stderr).toBe(entry.line);
    }
  });

  test("kesha completions without a shell name is a coded usage error on stderr, exit 2, and never writes a partial script to stdout (S10-1)", async () => {
    const missing = await runCli(["completions"]);
    expectContract(missing, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["error [E_INVALID_ARG]: missing shell (bash, zsh or fish)", "usage: kesha completions <bash|zsh|fish>"],
    });

    const unknown = await runCli(["completions", "powershell"]);
    expectContract(unknown, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["error [E_INVALID_ARG]: unknown shell 'powershell' (bash, zsh or fish)", "usage: kesha completions <bash|zsh|fish>"],
    });

    const zsh = await runCli(["completions", "zsh"]);
    expectContract(zsh, { exitCode: 0, stderrEmpty: true });
    expect(zsh.stdout).toBe(readFileSync(join(DEFAULT_CWD, "completions", "kesha.zsh"), "utf8").trim());
  });

  test("unknown commands and missing files do not start a configured engine", async () => {
    const dir = makeTempDir("kesha-cli-contract-engine-");
    const enginePath = createFailingEngine(dir);
    const env: Record<string, string> = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
    };

    const typo = await runCli(["instal"], { env });
    expectContract(typo, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["error [E_INVALID_ARG]: unknown command 'instal'", "Did you mean install?"],
      stderrNotContains: ["fake engine should not have been invoked"],
    });

    const missing = await runCli(["missing.wav"], { env });
    expectContract(missing, {
      exitCode: 1,
      stdoutEmpty: true,
      stderrContains: ["missing.wav: error [E_INPUT_NOT_FOUND]: File not found"],
      stderrNotContains: ["fake engine should not have been invoked"],
    });

    const transcribeTypo = await runCli(["transcrib"], { env });
    expectContract(transcribeTypo, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: [
        "error [E_INVALID_ARG]: unknown command 'transcrib'",
        "If this is an audio file, pass a path like './transcrib'.",
        "To transcribe, pass the audio path directly: kesha ./recording.ogg",
      ],
      stderrNotContains: ["fake engine should not have been invoked"],
    });
  });

  test("a directory positional is rejected before any progress output or engine spawn, exit 2 (S9-F1)", async () => {
    const dir = makeTempDir("kesha-cli-contract-engine-");
    const enginePath = createFailingEngine(dir);
    const env = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
    };
    enableDiagnosticLogs(env.KESHA_LOG_DIR);

    const target = makeTempDir("kesha-cli-contract-dir-target-");
    const run = await runCli([target], { env });
    expectContract(run, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: [
        `${target}: error [E_INVALID_ARG]: is a directory (expected an audio file)`,
        `hint: pass the audio files in it instead, e.g. kesha ${target}/*.ogg`,
      ],
      stderrNotContains: ["fake engine should not have been invoked", "Transcribing", "%"],
    });

    const { events } = readDiagnosticLog(env.KESHA_LOG_DIR);
    expect(events.map((event) => event.event)).toEqual(["command.start", "input.invalid", "command.finish"]);
    expect(events[1]).toMatchObject({ command: "transcribe", error_code: "E_INVALID_ARG" });

    const spaced = join(makeTempDir("kesha-cli-contract-dir-spaced-"), "voice notes");
    mkdirSync(spaced);
    const spacedRun = await runCli([spaced], { env });
    expect(spacedRun.stderr).toContain(`e.g. kesha '${spaced}'/*.ogg`);
    const apostrophe = join(makeTempDir("kesha-cli-contract-dir-apostrophe-"), "it's");
    mkdirSync(apostrophe);
    const apostropheRun = await runCli([apostrophe], { env });
    expect(apostropheRun.stderr).toContain(`e.g. kesha '${apostrophe.replace("'", `'\\''`)}'/*.ogg`);

    const jsonRun = await runCli(["--json", "--include-errors", target], { env });
    expect(jsonRun.exitCode).toBe(2);
    const parsed = JSON.parse(jsonRun.stdout);
    expect(parsed.errors).toEqual([{ file: target, code: "E_INVALID_ARG", message: "is a directory (expected an audio file)" }]);
  });

  test("transcribe with no engine installed exits 1 with E_ENGINE_SPAWN and the install hint", async () => {
    const dir = makeTempDir("kesha-cli-contract-no-engine-");
    const mediaPath = join(dir, "meeting.ogg");
    writeFileSync(mediaPath, "fake media");
    const env = { ...isolatedEnv(dir), KESHA_CACHE_DIR: "", KESHA_HOME: "" };
    const res = await runCli([mediaPath], { env });
    expectContract(res, {
      exitCode: 1,
      stderrContains: [
        `${mediaPath}: error [E_ENGINE_SPAWN]: No transcription backend is installed: no kesha-engine at ${join(dir, ".cache", "kesha", "engine", "bin")}`,
        "hint: bun add -g @drakulavich/kesha-voice-kit",
      ],
      stderrNotContains: ["Transcribing", "npm i"],
    });
  });

  for (const { name, command, backend, install, media } of [
    { name: "transcribe", command: [], backend: "transcription", install: "kesha install", media: true },
    {
      name: "say",
      command: ["say", "hi", "--out"],
      backend: "speech synthesis",
      install: "kesha install --tts",
      media: false,
    },
    { name: "record", command: ["record", "--out"], backend: "recording", install: "kesha install", media: false },
  ]) {
    test(`${name} names the missing engine path and the KESHA_ENGINE_BIN that chose it`, async () => {
      const dir = makeTempDir("kesha-cli-contract-engine-override-");
      const enginePath = join(dir, "absent-kesha-engine");
      const target = join(dir, media ? "meeting.ogg" : "out.wav");
      if (media) writeFileSync(target, "fake media");
      const res = await runCli([...command, target], { env: { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath } });
      expectContract(res, {
        exitCode: 1,
        stderrContains: [
          `error [E_ENGINE_SPAWN]: No ${backend} backend is installed: no kesha-engine at ${enginePath}`,
          "hint: KESHA_ENGINE_BIN points at it; fix the path or unset it and run `kesha install`",
        ],
        stderrNotContains: ["Synthesizing", "Recording"],
      });
    });

    test(`${name} names the KESHA_CACHE_DIR it found no engine under`, async () => {
      const dir = makeTempDir("kesha-cli-contract-engine-cache-");
      const target = join(dir, media ? "meeting.ogg" : "out.wav");
      if (media) writeFileSync(target, "fake media");
      const env = isolatedEnv(dir);
      const res = await runCli([...command, target], { env });
      expectContract(res, {
        exitCode: 1,
        stderrContains: [
          `error [E_ENGINE_SPAWN]: No ${backend} backend is installed: no kesha-engine at ${join(env.KESHA_CACHE_DIR, "engine", "bin")}`,
          `hint: KESHA_CACHE_DIR is set; run \`${install}\` to install there, or unset it`,
        ],
        stderrNotContains: ["Synthesizing", "Recording"],
      });
    });
  }

  test("transcribe against a protocol-3 engine exits 1 with E_ENGINE_PROTOCOL pointing at kesha install", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-stale-engine-");
    const enginePath = join(dir, "kesha-engine");
    writeFileSync(enginePath, "#!/bin/sh\necho 'error: unrecognized subcommand describe' >&2\nexit 2\n");
    chmodSync(enginePath, 0o755);
    const mediaPath = join(dir, "meeting.ogg");
    writeFileSync(mediaPath, "fake media");
    const res = await runCli([mediaPath, "--json", "--include-errors"], {
      env: { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath },
    });
    expectContract(res, {
      exitCode: 1,
      stderrContains: ["error [E_ENGINE_PROTOCOL]: ", "hint: KESHA_ENGINE_BIN points at it; point it at a working engine, or unset it and run `kesha install`"],
      stderrNotContains: ["Transcribing"],
    });
    const parsed = JSON.parse(res.stdout);
    expect(parsed.errors[0]).toMatchObject({ file: mediaPath, code: "E_ENGINE_PROTOCOL" });
  });

  test("transcribe with a flag the build lacks exits 2 with E_INVALID_ARG before any progress line (S9-F1)", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-flag-gate-");
    const enginePath = join(dir, "kesha-engine");
    writeFileSync(
      enginePath,
      `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ features: ["transcribe"] })}'\n  exit 0\nfi\nexit 2\n`,
    );
    chmodSync(enginePath, 0o755);
    const mediaPath = join(dir, "meeting.ogg");
    writeFileSync(mediaPath, "fake media");
    const res = await runCli([mediaPath, "--itn"], { env: { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath } });
    expectContract(res, {
      exitCode: 2,
      stderrContains: ["error [E_INVALID_ARG]: ", "--itn"],
      stderrNotContains: ["Transcribing"],
    });
  });

  test("a global flag before the subcommand name routes to the subcommand instead of reading it as an input file (S3-F3)", async () => {
    const dir = makeTempDir("kesha-cli-contract-hoist-");
    const outPath = join(dir, "hello.wav");
    const env = { ...isolatedEnv(dir), KESHA_ENGINE_BIN: createFailingEngine(dir) };

    const applied = await runCli(["--debug", "record", "--out", outPath, "--max-seconds", "0"], { env });
    expectContract(applied, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["error [E_INVALID_ARG]: --max-seconds must be an integer between 1 and"],
      stderrNotContains: ["File not found", "record:"],
    });

    const foreign = await runCli(["--json", "record", "--out", outPath], { env });
    expectContract(foreign, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["error [E_INVALID_ARG]: unknown option --json"],
      stderrNotContains: ["File not found", "record:"],
    });

    const valued = await runCli(["--lang", "en", "record", "--out", outPath], { env });
    expectContract(valued, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["error [E_INVALID_ARG]: put global flags after the subcommand: kesha record ..."],
      stderrNotContains: ["File not found", "fake engine should not have been invoked"],
    });
    expect(existsSync(outPath)).toBe(false);
  });

  // Exploratory S11-3 / S8-8: --quiet must silence engine progress events like every other progress line; the stub emits one before its transcript.
  function progressEmittingEngineDir(): { dir: string; media: string; env: Record<string, string> } {
    if (process.platform === "win32") throw new Error("posix-only stub");
    const enginePath = writeTranscribingEngine(
      "kesha-cli-quiet-progress-",
      ["transcribe"],
      '  printf \'%s\\n\' \'{"kind":"progress","phase":"transcribe","message":"loading the model"}\' >&2\n  printf \'%s\\n\' \'hello world\'',
    );
    const dir = dirname(enginePath);
    const media = join(dir, "meeting.ogg");
    writeFileSync(media, "fake media");
    return { dir, media, env: { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath } };
  }

  test("engine progress events reach stderr on a plain transcribe", async () => {
    if (process.platform === "win32") return;
    const { media, env } = progressEmittingEngineDir();
    const res = await runCli([media], { env });
    expectContract(res, {
      exitCode: 0,
      stdoutContains: ["hello world"],
      stderrContains: ["transcribe: loading the model"],
    });
  });

  test("--quiet silences engine progress events, transcript still returned", async () => {
    if (process.platform === "win32") return;
    const { media, env } = progressEmittingEngineDir();
    const res = await runCli(["--quiet", media], { env });
    expectContract(res, {
      exitCode: 0,
      stdoutContains: ["hello world"],
      stderrNotContains: ["transcribe: loading the model", "Transcribing"],
    });
  });

  test("kesha record without an installed engine is E_ENGINE_SPAWN naming the engine path, with an install hint, not a stack trace", async () => {
    const dir = makeTempDir("kesha-cli-contract-record-");
    const outPath = join(dir, "hello.wav");
    const run = await runCli(["record", "--out", outPath], { env: isolatedEnv(dir) });
    expectContract(run, {
      exitCode: 1,
      stdoutEmpty: true,
      stderrContains: [
        `error [E_ENGINE_SPAWN]: No recording backend is installed: no kesha-engine at ${join(dir, "cache", "engine", "bin")}`,
        "  hint: KESHA_CACHE_DIR is set; run `kesha install` to install there, or unset it",
      ],
      stderrNotContains: ["posix_spawn", "ENOENT"],
    });
    expect(run.stderr).not.toMatch(/^\s+at /m);
    expect(existsSync(outPath)).toBe(false);
  });

  test("kesha record with a present but non-executable engine surfaces E_ENGINE_SPAWN, not a stack trace", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-record-eacces-");
    const notExecutable = join(dir, "kesha-engine-not-exec");
    writeFileSync(notExecutable, "not a binary");
    chmodSync(notExecutable, 0o644);
    const outPath = join(dir, "hello.wav");
    const run = await runCli(["record", "--out", outPath], {
      env: { ...isolatedEnv(dir), KESHA_ENGINE_BIN: notExecutable },
    });
    expectContract(run, {
      exitCode: 1,
      stdoutEmpty: true,
      stderrContains: [`error [E_ENGINE_SPAWN]: failed to launch kesha-engine at ${notExecutable}`],
    });
    expect(run.stderr).not.toMatch(/^\s+at /m);
    expect(existsSync(outPath)).toBe(false);
  });

  test("kesha record --live against a build lacking record.live exits 2 with E_INVALID_ARG", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-record-flag-gate-");
    const enginePath = join(dir, "kesha-engine");
    writeFileSync(enginePath, `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ features: [] })}'\n  exit 0\nfi\nexit 2\n`);
    chmodSync(enginePath, 0o755);
    const run = await runCli(["record", "--live"], { env: { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath } });
    expectContract(run, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["error [E_INVALID_ARG]: ", "--live"],
    });
  });

  for (const [ending, body, cause] of [
    ["exits non-zero", "exit 3", "exited with code 3"],
    ["is killed by a signal", "kill -SEGV $$", "was killed by SIGSEGV"],
  ] as const) {
    test(`kesha record against a stub that ${ending} with no coded error line is E_INTERNAL with a next step and still exits 1 (#1512)`, async () => {
      if (process.platform === "win32") return;
      const dir = makeTempDir("kesha-cli-contract-record-uncoded-fail-");
      const enginePath = join(dir, "kesha-engine");
      writeFileSync(enginePath, `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ features: [] })}'\n  exit 0\nfi\n${body}\n`);
      chmodSync(enginePath, 0o755);
      const outPath = join(dir, "hello.wav");
      const run = await runCli(["record", "--out", outPath], {
        env: { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath },
      });
      expectContract(run, {
        exitCode: 1,
        stderrContains: [
          `error [E_INTERNAL]: kesha-engine record ${cause}\n  hint: re-run with KESHA_DEBUG=1, then file a bug with the \`kesha support-bundle\` archive`,
        ],
      });
    });
  }

  for (const [signal, exitCode] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const) {
    test(`${signal} mid-recording exits ${exitCode} and leaves no engine running`, async () => {
      if (process.platform === "win32") return;
      const dir = makeTempDir(`kesha-cli-contract-record-${signal.toLowerCase()}-exit-`);
      const enginePidPath = join(dir, "engine.pid");
      const enginePath = createHangingRecordEngine(dir, enginePidPath);
      const outPath = join(dir, "hello.wav");

      const proc = Bun.spawn([process.execPath, "run", "src/cli-entry.ts", "record", "--out", outPath], {
        cwd: DEFAULT_CWD,
        stdout: "pipe",
        stderr: "pipe",
        env: {
          ...process.env,
          NO_COLOR: "1",
          FORCE_COLOR: "0",
          ...isolatedEnv(dir),
          KESHA_ENGINE_BIN: enginePath,
        },
      });
      const drained = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      const enginePid = await waitForPidFile(enginePidPath);

      proc.kill(signal);

      const [[, stderr], actualExitCode] = await Promise.all([drained, proc.exited]);
      expect(actualExitCode).toBe(exitCode);
      expect(stderr).toBe("");
      expect(await waitForPidExit(enginePid)).toBe(true);
    });
  }

  test("kesha say --list-voices without an installed engine prints the install hint, not a raw ENOENT", async () => {
    const run = await runCli(["say", "--list-voices"], { env: isolatedEnv() });
    expectContract(run, {
      exitCode: 1,
      stdoutEmpty: true,
      stderrContains: ["error [E_ENGINE_SPAWN]: No speech synthesis backend is installed: no kesha-engine at "],
      stderrNotContains: ["ENOENT", "posix_spawn"],
    });
    expect(run.stderr).not.toMatch(/^\s+at /m);
  });

  test("kesha say --list-voices prints the engine's voice ids on stdout, one per line, and exits 0", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-listvoices-");
    const enginePath = join(dir, "kesha-engine-listvoices");
    writeFileSync(
      enginePath,
      `#!${process.execPath}
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ backend: "fake", features: ["tts"] }))});
  process.exit(0);
}
if (args[0] === "say" && args[1] === "--list-voices") {
  console.error(JSON.stringify({ kind: "progress", message: "Loading voices" }));
  console.log("en-am_michael\\nru-giga-m01\\n");
  process.exit(0);
}
process.exit(99);
`,
    );
    chmodSync(enginePath, 0o755);
    const run = await runCli(["say", "--list-voices"], {
      env: { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath },
      trimOutput: false,
    });
    expectContract(run, {
      exitCode: 0,
      stderrContains: ["Loading voices"],
      stderrNotContains: ["kind"],
    });
    expect(run.stdout).toBe("en-am_michael\nru-giga-m01\n");
  });

  // T1-1: routing handed the text to `detect-text-lang` as an argv element before any length check.
  test("kesha say refuses a NUL byte in the text with one coded line and never spawns the engine", async () => {
    const dir = makeTempDir("kesha-cli-contract-nul-");
    const out = join(dir, "o.wav");
    const run = await runCli(["say", "--out", out], {
      env: isolatedEnv(dir),
      stdin: "null\0byte here",
    });
    expectContract(run, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["error [E_INVALID_ARG]: text contains a NUL byte"],
      stderrNotContains: ["E_ENGINE_SPAWN", "posix_spawn", "Synthesizing"],
    });
    expect(run.stderr.split("\n")).toHaveLength(1);
    expect(run.stderr).not.toMatch(/^\s+at /m);
    expect(existsSync(out)).toBe(false);
  });

  test("kesha say refuses a 1 MB stdin text as E_TEXT_TOO_LONG, exit 5, with no engine involved", async () => {
    const dir = makeTempDir("kesha-cli-contract-toolong-");
    const chars = 1_048_576;
    const run = await runCli(["say", "--out", join(dir, "big.wav")], {
      env: isolatedEnv(dir),
      stdin: "x".repeat(chars),
    });
    expectContract(run, {
      exitCode: 5,
      stdoutEmpty: true,
      stderrContains: ["error [E_TEXT_TOO_LONG]: text exceeds 5000 chars", "  hint: split the text into requests of at most 5000 characters"],
      stderrNotContains: ["E_ENGINE_SPAWN", "Synthesizing"],
    });
    expect(run.stderr.split("\n")).toHaveLength(2);
  });

  test("kesha say stops reading a stdin pipe once the text limit is passed, without waiting for EOF", async () => {
    const dir = makeTempDir("kesha-cli-contract-openlong-");
    const run = await runCli(["say", "--out", join(dir, "big.wav")], {
      env: isolatedEnv(dir),
      stdin: { openAfter: "x".repeat(MAX_TEXT_CHARS * 4 + 4096) },
      timeoutMs: 10_000,
    });
    expectContract(run, {
      exitCode: 5,
      stdoutEmpty: true,
      stderrContains: ["error [E_TEXT_TOO_LONG]: text exceeds 5000 chars"],
      stderrNotContains: ["E_ENGINE_SPAWN", "Synthesizing"],
    });
  });

  // T1-2: `producer | kesha say "$EMPTY_VAR"` blocked until the producer closed the pipe.
  test("kesha say with an empty positional exits 2 without waiting on an open stdin pipe", async () => {
    const dir = makeTempDir("kesha-cli-contract-emptytext-");
    const out = join(dir, "e.wav");
    const run = await runCli(["say", "", "--out", out], {
      env: isolatedEnv(dir),
      stdin: "open",
      timeoutMs: 10_000,
    });
    expectContract(run, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["error [E_TEXT_EMPTY]: text is empty"],
      stderrNotContains: ["Synthesizing"],
    });
    expect(run.elapsedMs).toBeLessThan(5_000);
    expect(existsSync(out)).toBe(false);
  });

  // T1-3: `kesha say hi --out` dropped the flag and sprayed 110 KB of WAV at the terminal, exit 0.
  test("kesha say with a valueless string flag is a coded usage error, exit 2, no audio", async () => {
    const dir = makeTempDir("kesha-cli-contract-novalue-");
    const enginePath = createFailingEngine(dir);
    const env = { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath };
    for (const flag of ["out", "voice", "lang", "format", "rate", "bitrate", "sample-rate"]) {
      const run = await runCli(["say", "hi", `--${flag}`], { env });
      expectContract(run, {
        exitCode: 2,
        stdoutEmpty: true,
        stderrContains: [`error [E_INVALID_ARG]: --${flag} needs a value`],
        stderrNotContains: ["fake engine should not have been invoked", "Synthesizing"],
      });
      expect(run.stderr.split("\n")).toHaveLength(1);
    }
  });

  // T1-5: the range check lived only in the encoder, so `--bitrate 1` was E_INTERNAL exit 4 after synthesis.
  test("kesha say rejects an out-of-range --bitrate before the engine runs", async () => {
    const dir = makeTempDir("kesha-cli-contract-bitrate-");
    const enginePath = createFailingEngine(dir);
    const run = await runCli(["say", "t", "--format", "ogg-opus", "--bitrate", "1", "--out", join(dir, "z.ogg")], {
      env: { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath },
    });
    expectContract(run, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["error [E_INVALID_ARG]: --bitrate must be between 6000 and 510000 bps."],
      stderrNotContains: ["E_INTERNAL", "fake engine should not have been invoked", "Synthesizing"],
    });
    expect(run.stderr.split("\n")).toHaveLength(1);
  });

  test("kesha say refuses a device --out before the engine runs, and keeps a FIFO working (T1-15)", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-devout-");
    const enginePath = createFailingEngine(dir);
    const env = { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath };
    for (const path of ["/dev/stdout", "/dev/null"]) {
      const run = await runCli(["say", "t", "--out", path], { env });
      expectContract(run, {
        exitCode: 2,
        stdoutEmpty: true,
        stderrContains: [`error [E_INVALID_ARG]: --out ${path} is a character device`, "omit --out to write it to stdout"],
        stderrNotContains: ["fake engine should not have been invoked", "Saved", "Synthesizing"],
      });
    }

    const fifo = join(dir, "note.fifo");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    const accepted = await runCli(["say", "t", "--out", fifo], { env });
    expect(accepted.stderr).not.toContain("character device");
  });

  test("kesha install with a bare language code is the same coded usage error as an unsupported one, exit 2", async () => {
    const dir = makeTempDir("kesha-cli-contract-ttsflag-");
    const run = await runCli(["install", "--plan", "ru"], { env: isolatedEnv(dir) });
    expectContract(run, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["error [E_INVALID_ARG]: Language codes (ru) require the --tts flag"],
    });
  });

  // citty reads --no-cache as the negation of "cache" and leaves "no-cache" false, so the flag reaches the install only through rawArgs.
  test.each([
    ["install", [], "Run: kesha install"],
    ["install", ["--no-cache"], "Run: kesha install --no-cache"],
    ["install", ["--noCache"], "Run: kesha install --no-cache"],
    ["install", ["--no-cache=true"], "Run: kesha install --no-cache"],
    ["install", ["--no-cache=1"], "Run: kesha install --no-cache"],
    ["install", ["--no-cache=false"], "Run: kesha install"],
    ["install", ["--no-cache", "--no-cache=off"], "Run: kesha install"],
    ["init", ["--no-cache=true"], "Run: kesha install --no-cache"],
    ["init", ["--no-cache=0"], "Run: kesha install"],
  ])("kesha %s --plan %p names the install it describes", async (command, flag, runLine) => {
    const dir = makeTempDir("kesha-cli-contract-nocache-");
    const run = await runCli([command, "--plan", ...flag], { env: isolatedEnv(dir) });
    expect(run.exitCode).toBe(0);
    expect(run.stdout.split("\n").find((line) => line.startsWith("Run: "))).toBe(runLine);
  });

  // T2-11: the refusal was right but uncoded and exited 1, where its sibling catch exits 2.
  test("kesha install --tts with an unsupported language is a coded usage error, exit 2", async () => {
    const dir = makeTempDir("kesha-cli-contract-ttslang-");
    const run = await runCli(["install", "--plan", "--tts", "xx"], { env: isolatedEnv(dir) });
    expectContract(run, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["error [E_INVALID_ARG]: Unsupported TTS language(s): xx.", "Supported on this platform:"],
    });
  });

  test("a batch where every file failed writes nothing to stdout", async () => {
    const run = await runCli(["--json", "a.wav", "b.wav"], {
      env: isolatedEnv(),
    });

    expectContract(run, {
      exitCode: 1,
      stdoutEmpty: true,
      stderrContains: ["a.wav: error [E_INPUT_NOT_FOUND]: File not found", "b.wav: error [E_INPUT_NOT_FOUND]: File not found"],
    });
  });

  test("--toon takes the same empty-stdout path when every file failed", async () => {
    const run = await runCli(["--toon", "a.wav", "b.wav"], {
      env: isolatedEnv(),
    });

    expectContract(run, {
      exitCode: 1,
      stdoutEmpty: true,
      stderrContains: ["a.wav: error [E_INPUT_NOT_FOUND]: File not found", "b.wav: error [E_INPUT_NOT_FOUND]: File not found"],
    });
  });

  // trimOutput off: the assertion is a lone "\n" vs nothing, which trimming hides.
  test("human-readable formats leave no stray newline when every file failed", async () => {
    for (const format of [[], ["--verbose"], ["--format", "transcript"]]) {
      const run = await runCli([...format, "a.wav", "b.wav"], {
        env: isolatedEnv(),
        trimOutput: false,
      });
      expect(run.exitCode).toBe(1);
      expect(run.stdout).toBe("");
    }
  });

  test("--include-errors still reports an all-failed batch structurally", async () => {
    const run = await runCli(["--json", "--include-errors", "a.wav", "b.wav"], {
      env: isolatedEnv(),
    });

    expectContract(run, { exitCode: 1 });
    const parsed = JSON.parse(run.stdout);
    expect(parsed.results).toEqual([]);
    expect(parsed.errors).toEqual([
      { file: "a.wav", code: "E_INPUT_NOT_FOUND", message: "File not found" },
      { file: "b.wav", code: "E_INPUT_NOT_FOUND", message: "File not found" },
    ]);
  });

  test("--toon --include-errors reports an all-failed batch structurally (#839)", async () => {
    const run = await runCli(["--toon", "--include-errors", "a.wav", "b.wav"], {
      env: isolatedEnv(),
    });

    expectContract(run, { exitCode: 1 });
    const { decode: decodeToon } = await import("@toon-format/toon");
    expect(decodeToon(run.stdout)).toEqual({
      results: [],
      errors: [
        { file: "a.wav", code: "E_INPUT_NOT_FOUND", message: "File not found" },
        { file: "b.wav", code: "E_INPUT_NOT_FOUND", message: "File not found" },
      ],
    });
  });

  test("--toon --include-errors carries results and errors together on a partial failure (#839)", async () => {
    const dir = makeTempDir("kesha-cli-contract-toon-partial-");
    const enginePath = createFakeEngine(dir);
    const mediaPath = join(dir, "workshop.mp4");
    writeFileSync(mediaPath, "fake media");
    const env: Record<string, string> = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
    };

    const run = await runCli(["--toon", "--include-errors", mediaPath, "missing.wav"], { env });
    expectContract(run, {
      exitCode: 1,
      stderrContains: ["missing.wav: error [E_INPUT_NOT_FOUND]: File not found"],
      stdoutNotContains: ["Transcribing", "Transcribed"],
    });

    const { decode: decodeToon } = await import("@toon-format/toon");
    const decoded = decodeToon(run.stdout) as {
      results: Array<Record<string, unknown>>;
      errors: Array<Record<string, unknown>>;
    };
    expect(decoded.results).toHaveLength(1);
    expect(decoded.results[0]?.file).toBe(mediaPath);
    expect(decoded.errors).toEqual([{ file: "missing.wav", code: "E_INPUT_NOT_FOUND", message: "File not found" }]);
  });

  test("--toon --include-errors keeps the envelope when nothing failed (#839)", async () => {
    const dir = makeTempDir("kesha-cli-contract-toon-envelope-");
    const enginePath = createFakeEngine(dir);
    const mediaPath = join(dir, "workshop.mp4");
    writeFileSync(mediaPath, "fake media");
    const env: Record<string, string> = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
    };

    const run = await runCli(["--toon", "--include-errors", mediaPath], { env });
    expectContract(run, { exitCode: 0 });

    const { decode: decodeToon } = await import("@toon-format/toon");
    const decoded = decodeToon(run.stdout) as {
      results: Array<Record<string, unknown>>;
      errors: Array<Record<string, unknown>>;
    };
    expect(decoded.results).toHaveLength(1);
    expect(decoded.errors).toEqual([]);
  });

  test("--toon decodes to the --json data when language detection found nothing (#1366)", async () => {
    const dir = makeTempDir("kesha-cli-contract-toon-no-lang-");
    const enginePath = createFakeEngine(dir);
    const mediaPath = join(dir, "workshop.mp4");
    writeFileSync(mediaPath, "fake media");
    const env: Record<string, string> = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
      KESHA_FAKE_DETECT_LANG_ERROR: "lang-id model missing",
      KESHA_FAKE_TEXT_LANG_UNSUPPORTED: "1",
    };
    const withoutTiming = (rows: Array<Record<string, unknown>>) => rows.map(({ sttTimeMs: _, ...rest }) => rest);
    const { decode: decodeToon } = await import("@toon-format/toon");

    for (const flags of [[], ["--include-errors"]]) {
      const args = [...flags, mediaPath, "missing.wav"];
      const [jsonRun, toonRun] = await Promise.all([runCli(["--json", ...args], { env }), runCli(["--toon", ...args], { env })]);
      expectContract(jsonRun, { exitCode: 1 });
      expectContract(toonRun, { exitCode: 1 });
      const fromJson = JSON.parse(jsonRun.stdout);
      const fromToon = decodeToon(toonRun.stdout) as typeof fromJson;
      if (flags.length === 0) {
        expect(withoutTiming(fromToon)).toStrictEqual(withoutTiming(fromJson));
      } else {
        expect({ ...fromToon, results: withoutTiming(fromToon.results) }).toStrictEqual({
          ...fromJson,
          results: withoutTiming(fromJson.results),
        });
      }
    }
  });

  test("a partial failure still prints the results array for the files that succeeded", async () => {
    const dir = makeTempDir("kesha-cli-contract-partial-plain-");
    const enginePath = createFakeEngine(dir);
    const mediaPath = join(dir, "workshop.mp4");
    writeFileSync(mediaPath, "fake media");
    const env: Record<string, string> = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
    };

    const run = await runCli(["--json", mediaPath, "missing.wav"], { env });
    expectContract(run, {
      exitCode: 1,
      stderrContains: ["missing.wav: error [E_INPUT_NOT_FOUND]: File not found"],
    });

    const parsed = JSON.parse(run.stdout);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].file).toBe(mediaPath);
  });

  test("machine-readable partial failures keep parseable JSON on stdout and diagnostics on stderr", async () => {
    const dir = makeTempDir("kesha-cli-contract-partial-");
    const enginePath = createFakeEngine(dir);
    const mediaPath = join(dir, "workshop.mp4");
    writeFileSync(mediaPath, "fake media");
    const env: Record<string, string> = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
    };

    const run = await runCli(["--json", "--include-errors", mediaPath, "missing.wav"], { env });
    expectContract(run, {
      exitCode: 1,
      stderrContains: [`Transcribing ${mediaPath}`, "0%", `Transcribed ${mediaPath}`, "100%", "missing.wav: error [E_INPUT_NOT_FOUND]: File not found"],
      stdoutNotContains: ["Transcribing", "Transcribed", "missing.wav: error [E_INPUT_NOT_FOUND]: File not found"],
    });

    const parsed = JSON.parse(run.stdout);
    expect(parsed.results).toHaveLength(1);
    expect(parsed.results[0].file).toBe(mediaPath);
    expect(parsed.errors).toEqual([{ file: "missing.wav", code: "E_INPUT_NOT_FOUND", message: "File not found" }]);
  });

  test("--json --include-errors reports a failure of several lines structurally", async () => {
    const dir = makeTempDir("kesha-cli-contract-long-error-");
    const enginePath = createFakeEngine(dir);
    const mediaPath = join(dir, "workshop.mp4");
    writeFileSync(mediaPath, "fake media");
    const longError = "transcription failed\n\nCaused by:\n    no answer after 600s for 12894s audio; try splitting the file:";
    const env = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
      KESHA_FAKE_TRANSCRIBE_ERROR: longError,
    };

    const run = await runCli(["--json", "--include-errors", mediaPath], { env });

    expectContract(run, {
      exitCode: 1,
      stdoutNotContains: ["Transcribing"],
      stderrContains: [`${mediaPath}: error [E_TRANSCRIBE_FAILED]: transcription failed`, "no answer after 600s for 12894s audio"],
    });
    const parsed = JSON.parse(run.stdout);
    expect(parsed.results).toEqual([]);
    expect(parsed.errors).toEqual([
      {
        file: mediaPath,
        code: "E_TRANSCRIBE_FAILED",
        message: longError,
      },
    ]);
  });

  test("--json --include-errors preserves the engine's precise coded error (no collapse)", async () => {
    const dir = makeTempDir("kesha-cli-contract-coded-error-");
    const enginePath = createFakeEngine(dir);
    const mediaPath = join(dir, "workshop.mp4");
    writeFileSync(mediaPath, "fake media");
    const codedError = "error [E_MODEL_LOAD]: the model did not load in 30s";
    const env = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
      KESHA_FAKE_TRANSCRIBE_ERROR: codedError,
    };

    const run = await runCli(["--json", "--include-errors", mediaPath], { env });

    expectContract(run, {
      exitCode: 1,
      stdoutNotContains: ["Transcribing"],
    });
    const parsed = JSON.parse(run.stdout);
    expect(parsed.results).toEqual([]);
    expect(parsed.errors).toEqual([
      {
        file: mediaPath,
        code: "E_MODEL_LOAD",
        message: "the model did not load in 30s",
      },
    ]);
  });

  test("--json --include-errors carries a launch failure's bare message, its code in code", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-spawn-error-");
    const enginePath = join(dir, "kesha-engine");
    writeFileSync(enginePath, "not executable");
    chmodSync(enginePath, 0o644);
    const mediaPath = join(dir, "workshop.mp4");
    writeFileSync(mediaPath, "fake media");

    const run = await runCli(["--json", "--include-errors", mediaPath], {
      env: { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath },
    });

    expectContract(run, { exitCode: 1, stderrContains: [`${mediaPath}: error [E_ENGINE_SPAWN]: `, "hint: "] });
    const [record] = JSON.parse(run.stdout).errors;
    expect(record.code).toBe("E_ENGINE_SPAWN");
    expect(record.message).toStartWith(`failed to launch kesha-engine at ${enginePath}`);
    expect(record.message).not.toContain("hint:");
  });

  test("successful machine-readable output keeps progress off stdout", async () => {
    const dir = makeTempDir("kesha-cli-contract-success-");
    const enginePath = createFakeEngine(dir);
    const mediaPath = join(dir, "workshop.mp4");
    writeFileSync(mediaPath, "fake media");
    const env = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
    };

    const json = await runCli([mediaPath, "--json"], { env });
    expectContract(json, {
      exitCode: 0,
      stderrContains: [`Transcribing ${mediaPath}`, "0%", `Transcribed ${mediaPath}`, "100%"],
      stdoutNotContains: ["Transcribing", "Transcribed"],
    });
    const parsed = JSON.parse(json.stdout);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      file: mediaPath,
      text: "Привет с воркшопа",
      lang: "ru",
      textLanguage: { code: "ru", confidence: 0.98, source: "engine" },
    });
    expect(parsed[0]).not.toHaveProperty("segments");

    const transcript = await runCli([mediaPath, "--format", "transcript"], { env });
    expectContract(transcript, {
      exitCode: 0,
      stdoutContains: ["Привет с воркшопа", "[lang: ru, confidence: 0.98]"],
      stdoutNotContains: ["Transcribing", "Transcribed"],
      stderrContains: [`Transcribing ${mediaPath}`, "0%", `Transcribed ${mediaPath}`, "100%"],
    });

    const toon = await runCli([mediaPath, "--toon"], { env });
    expectContract(toon, {
      exitCode: 0,
      stdoutNotContains: ["Transcribing", "Transcribed"],
      stderrContains: [`Transcribing ${mediaPath}`, "0%", `Transcribed ${mediaPath}`, "100%"],
    });
    const { decode: decodeToon } = await import("@toon-format/toon");
    const decoded = decodeToon(toon.stdout) as Array<Record<string, unknown>>;
    expect(decoded[0]?.text).toBe("Привет с воркшопа");
    expect(decoded[0]?.lang).toBe("ru");
    expect(decoded[0]).not.toHaveProperty("segments");

    const noVadJson = await runCli([mediaPath, "--json", "--no-vad"], { env });
    expectContract(noVadJson, {
      exitCode: 0,
      stdoutNotContains: ["Transcribing", "Transcribed"],
      stderrContains: [`Transcribing ${mediaPath}`, "0%", `Transcribed ${mediaPath}`, "100%"],
    });
    expect(JSON.parse(noVadJson.stdout)[0].text).toBe("Привет без VAD");
  });

  test("diagnostic logs record successful transcribe events without content", async () => {
    const dir = makeTempDir("kesha-cli-contract-diagnostic-success-");
    const enginePath = createFakeEngine(dir);
    const mediaPath = join(dir, "recording");
    writeFileSync(mediaPath, "fake media");
    const env = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
    };
    enableDiagnosticLogs(env.KESHA_LOG_DIR);

    const run = await runCli(["--json", mediaPath], { env });
    expectContract(run, {
      exitCode: 0,
      stdoutContains: ["Привет с воркшопа"],
      stderrContains: [`Transcribing ${mediaPath}`, `Transcribed ${mediaPath}`],
    });

    const { raw: diagnosticLog, events } = readDiagnosticLog(env.KESHA_LOG_DIR);
    expect(diagnosticLog).not.toContain(mediaPath);
    expect(diagnosticLog).not.toContain("Привет");
    expect(events.map((event) => event.event)).toEqual(["command.start", "input.audio", "engine.exit", "command.finish"]);
    expect(events[1]).toMatchObject({
      command: "transcribe",
      format: null,
      sizeBucket: "lt1MB",
    });
    expect(events[2]).toMatchObject({
      command: "transcribe",
      status: "success",
      ranAudioLangId: false,
      ranTxtLangId: true,
    });
  });

  test("diagnostic logs record successful install events without content", async () => {
    const dir = makeTempDir("kesha-cli-contract-install-diagnostic-");
    const enginePath = createFakeEngine(dir);
    markFakeEngineInstalled(enginePath);
    const installArgsPath = join(dir, "install-args.json");
    const env = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
      KESHA_FAKE_INSTALL_ARGS_PATH: installArgsPath,
    };
    enableDiagnosticLogs(env.KESHA_LOG_DIR);

    const run = await runCli(["install", "--vad"], { env });
    expectContract(run, {
      exitCode: 0,
      stdoutContains: ["Backend installed successfully"],
      stdoutNotContains: [dir],
      stderrContains: ["Installing models...", "Engine binary already installed"],
    });
    expect(JSON.parse(readFileSync(installArgsPath, "utf8"))).toEqual(["--vad"]);

    const { raw: diagnosticLog, events } = readDiagnosticLog(env.KESHA_LOG_DIR);
    expect(diagnosticLog).not.toContain(dir);
    expect(diagnosticLog).not.toContain(enginePath);
    expect(events.map((event) => event.event)).toEqual(["command.start", "command.finish"]);
    expect(events[0]).toMatchObject({
      command: "install",
      backend: "auto",
      noCache: false,
      tts: false,
      vad: true,
    });
    expect(events[1]).toMatchObject({
      command: "install",
      status: "success",
    });
    expect(typeof events[1]?.durationMs).toBe("number");
  });

  test("kesha install --gigaam asks the engine for GigaAM, and on an Intel Mac refuses with exit 1", async () => {
    const dir = makeTempDir("kesha-cli-contract-install-gigaam-");
    const enginePath = createFakeEngine(dir);
    markFakeEngineInstalled(enginePath);
    const installArgsPath = join(dir, "install-args.json");
    const env = { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath, KESHA_FAKE_INSTALL_ARGS_PATH: installArgsPath };

    const run = await runCli(["install", "--gigaam"], { env });

    if (process.platform === "darwin" && process.arch !== "arm64") {
      expectContract(run, { exitCode: 1, stdoutEmpty: true, stderrContains: ["error [E_UNSUPPORTED_PLATFORM]: --gigaam on a Mac needs Apple Silicon"] });
      expect(existsSync(installArgsPath)).toBe(false);
    } else {
      expectContract(run, { exitCode: 0, stdoutContains: ["Backend installed successfully"] });
      expect(JSON.parse(readFileSync(installArgsPath, "utf8"))).toEqual(["--gigaam"]);
    }
  });

  test("kesha install --plan --gigaam lists GigaAM and the VAD model", async () => {
    const dir = makeTempDir("kesha-cli-contract-plan-gigaam-");
    const run = await runCli(["install", "--plan", "--gigaam"], { env: isolatedEnv(dir) });
    const gigaam = process.platform === "darwin" && process.arch === "arm64" ? "ASR GigaAM Multilingual v2: 786 MB" : "ASR GigaAM Multilingual v2: 804 MB";
    expectContract(run, { exitCode: 0, stdoutContains: [gigaam, "VAD Silero v5: 2.3 MB", "Run: kesha install --gigaam"] });
  });

  test("install keeps progress on stderr while --plan's deliverable stays on stdout (#945)", async () => {
    const dir = makeTempDir("kesha-cli-contract-install-stdout-purity-");
    const enginePath = createFakeEngine(dir);
    markFakeEngineInstalled(enginePath);
    const env: Record<string, string> = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
      KESHA_FAKE_INSTALL_ARGS_PATH: join(dir, "install-args.json"),
    };

    // Progress chatter ("Installing models...") is not a result; it must not ride
    // stdout, where a future `install --json` would collide with it.
    const install = await runCli(["install", "--vad"], { env });
    expectContract(install, {
      exitCode: 0,
      stderrContains: ["Installing models...", "Engine binary already installed", "consider starring the repo"],
    });
    expect(install.stdout).toBe(`Backend installed successfully (engine v${engineVersion}).`);

    const failed = await runCli(["install", "--vad"], { env: { ...env, KESHA_FAKE_INSTALL_ERROR: "boom" } });
    expectContract(failed, {
      exitCode: 42,
      stdoutEmpty: true,
      stderrContains: ["Engine binary already installed", "error [E_INTERNAL]: "],
    });

    const quietDir = makeTempDir("kesha-cli-contract-install-quiet-");
    const quietEngine = createFakeEngine(quietDir);
    markFakeEngineInstalled(quietEngine);
    const quietEnv = { ...isolatedEnv(quietDir), KESHA_ENGINE_BIN: quietEngine };
    const quiet = await runCli(["install", "--quiet", "--vad"], { env: quietEnv });
    expectContract(quiet, { exitCode: 0, stderrNotContains: ["starring", "kesha-voice-kit"] });
    expect(quiet.stdout).toBe(`Backend installed successfully (engine v${engineVersion}).`);
    const afterQuiet = await runCli(["install", "--vad"], { env: quietEnv });
    expectContract(afterQuiet, { exitCode: 0, stderrContains: ["consider starring the repo"] });

    // `--plan` *is* a deliverable and stays on stdout.
    const plan = await runCli(["install", "--plan", "--tts"], { env });
    expectContract(plan, {
      exitCode: 0,
      stdoutContains: ["Kesha install plan"],
    });
  });

  test("install --plan against an engine that never answers describe finishes, warns and reaps the engine", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-mute-engine-");
    const enginePath = join(dir, "kesha-engine");
    const pidFile = join(dir, "engine.pid");
    writeFileSync(enginePath, `#!/bin/sh\necho $$ > "${pidFile}"\nwhile :; do sleep 1; done\n`);
    chmodSync(enginePath, 0o755);
    const env = { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath };

    const plan = await runCli(["install", "--plan"], { env, timeoutMs: DEFAULT_TIMEOUT_MS + 10_000 });
    const enginePid = await waitForPidFile(pidFile);
    expectContract(plan, {
      exitCode: 0,
      stdoutContains: ["Kesha install plan"],
      stderrContains: [
        `kesha-engine at ${enginePath} did not answer \`describe\` within 15s; continuing without its capabilities — re-run \`kesha install\` to replace it`,
      ],
    });
    expect(await waitForPidExit(enginePid)).toBe(true);
  });

  test("install finishes even when gh on PATH never answers (#810)", async () => {
    const dir = makeTempDir("kesha-cli-contract-wedged-gh-");
    const enginePath = createFakeEngine(dir);
    markFakeEngineInstalled(enginePath);
    const env: Record<string, string> = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
      PATH: [createWedgedGh(dir), dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter),
    };

    // The star probe is the last thing install does, so completing at all — inside
    // the harness budget, against a `gh` that sleeps far past it — is the contract.
    const run = await runCli(["install"], { env });
    expectContract(run, {
      exitCode: 0,
      stdoutContains: ["Backend installed successfully"],
    });
  });

  /**
   * The third failure contract, whose only pin moved to the protocol-violation case above when the
   * prose-writing stub became a violation under protocol 4 (review of #1185). Its record counterpart
   * lives in `recordEngine`; this is install's.
   */
  test("a model install that exits non-zero saying nothing is E_INTERNAL with a next step and still exits 1, like record (#1186, #1512)", async () => {
    const dir = makeTempDir("kesha-cli-contract-install-silent-exit-");
    const enginePath = createFakeEngine(dir);
    markFakeEngineInstalled(enginePath);
    const env = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
      KESHA_FAKE_INSTALL_SILENT_EXIT: "3",
    };

    const run = await runCli(["install", "--vad"], { env });
    expectContract(run, {
      exitCode: 1,
      stderrContains: [
        "error [E_INTERNAL]: Failed to install models: kesha-engine install exited with code 3\n  hint: re-run with KESHA_DEBUG=1, then file a bug with the `kesha support-bundle` archive",
      ],
    });
  });

  test("forcing a backend this platform's release lacks is E_INVALID_ARG, exit 2, before any download, from install, install --plan and init --plan (#1186)", async () => {
    const hostBackend = engineTarget(process.platform, process.arch)?.backend;
    if (!hostBackend) return;
    const other = hostBackend === "coreml" ? "onnx" : "coreml";
    const dir = makeTempDir("kesha-cli-contract-install-backend-");
    // An empty KESHA_ENGINE_BIN counts as unset for the CLI and keeps a developer's own engine out of the pre-check.
    const env = { ...isolatedEnv(dir), KESHA_ENGINE_BIN: "" };

    const run = await runCli(["install", `--${other}`], { env });
    expectContract(run, {
      exitCode: 2,
      stderrContains: ["error [E_INVALID_ARG]: ", `Requested backend "${other}" is not available on this platform`],
    });
    const { events } = readDiagnosticLog(env.KESHA_LOG_DIR);
    expect(events[1]).toMatchObject({ command: "install", status: "failed", errorKind: "validation_failed" });

    // init --plan is the declared mirror of that guard (#684): the same refusal, rendered the same way.
    for (const command of ["install", "init"]) {
      const plan = await runCli([command, "--plan", `--${other}`], { env });
      expectContract(plan, {
        exitCode: 2,
        stdoutEmpty: true,
        stderrContains: ["error [E_INVALID_ARG]: ", `Requested backend "${other}" is not available on this platform`],
      });
    }
  });

  test("init without a terminal refuses with E_INVALID_ARG, exit 2, naming --yes and --plan, and downloads nothing (#1373)", async () => {
    const env = isolatedEnv();
    const run = await runCli(["init", "--tts", "--vad"], { env });
    expectContract(run, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["error [E_INVALID_ARG]: kesha init is interactive and needs a terminal", "kesha init --yes", "kesha init --plan"],
    });
    expect(existsSync(env.KESHA_CACHE_DIR)).toBe(false);
  });

  describe("kesha uninstall (#1625)", () => {
    function installedState(env: ReturnType<typeof isolatedEnv>): string[] {
      const files = [
        join(env.KESHA_CACHE_DIR, "engine", "bin", "kesha-engine"),
        join(env.KESHA_CACHE_DIR, "models", "asr", "model.onnx"),
        join(env.KESHA_LOG_DIR, "kesha.ndjson"),
        env.KESHA_STATS_DB,
      ];
      for (const f of files) {
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, "x");
      }
      return files;
    }

    test("--yes removes every planned entry and its emptied directories, exit 0, stdout empty", async () => {
      const env = isolatedEnv();
      installedState(env);
      const run = await runCli(["uninstall", "--yes"], { env });
      expectContract(run, { exitCode: 0, stdoutEmpty: true, stderrContains: ["Removed 4 entries."], stderrNotContains: ["E_UNINSTALL_PARTIAL"] });
      expect(existsSync(env.KESHA_CACHE_DIR)).toBe(false);
      expect(existsSync(env.KESHA_LOG_DIR)).toBe(false);
      expect(existsSync(env.KESHA_STATS_DB)).toBe(false);
    });

    test.skipIf(process.platform !== "darwin")(
      "the Engine's macOS cache goes with its directory, and stays with a file Kesha did not create (darwin-only location)",
      async () => {
        const env = isolatedEnv();
        const dir = join(env.HOME, "Library", "Caches", "kesha-engine");
        const compiled = join(dir, "com.apple.e5rt.e5bundlecache");
        const stage = () => {
          mkdirSync(join(compiled, "26C62"), { recursive: true });
          writeFileSync(join(compiled, "26C62", "a.e5"), "x");
        };
        stage();
        writeFileSync(join(dir, "notes.txt"), "mine");

        const refused = await runCli(["uninstall"], { env });
        const planned = refused.stderr.split("\n").filter((line) => /^ {2}(remove|keep) /.test(line));
        expect(planned).toHaveLength(2);
        for (const line of planned) expect(line).toContain(env.HOME);

        const kept = await runCli(["uninstall", "--yes"], { env });
        expectContract(kept, { exitCode: 0, stdoutEmpty: true, stderrContains: [`${join(dir, "notes.txt")} (not created by Kesha)`, "Removed 1 entry."] });
        expect(readdirSync(dir)).toEqual(["notes.txt"]);

        renameSync(join(dir, "notes.txt"), join(env.HOME, "notes.txt"));
        stage();
        expectContract(await runCli(["uninstall", "--yes"], { env }), { exitCode: 0, stdoutEmpty: true, stderrContains: ["Removed 1 entry."] });
        expect(existsSync(dir)).toBe(false);
      },
    );

    test("without a terminal and without --yes it prints the plan, refuses with exit 2 and removes nothing", async () => {
      const env = isolatedEnv();
      const files = installedState(env);
      const run = await runCli(["uninstall"], { env });
      expectContract(run, {
        exitCode: 2,
        stdoutEmpty: true,
        stderrContains: [
          "Kesha uninstall plan:",
          "error [E_INVALID_ARG]: kesha uninstall asks before removing anything and needs a terminal",
          "kesha uninstall --yes",
        ],
      });
      for (const f of files) expect(existsSync(f)).toBe(true);
    });

    test("an install holding the lock fails it with E_INSTALL_RACE, exit 1, and nothing is removed", async () => {
      const env = isolatedEnv();
      const files = installedState(env);
      // A live install's lock: the state `kesha install` holds while it downloads, which no command can leave behind on purpose.
      const lockDir = join(env.KESHA_CACHE_DIR, "engine", "bin", "kesha-engine.lock");
      mkdirSync(lockDir);
      writeFileSync(join(lockDir, "owner-test.json"), JSON.stringify({ token: "test", pid: process.pid, host: hostname(), startedAt: Date.now() }));
      const run = await runCli(["uninstall", "--yes"], { env });
      expectContract(run, { exitCode: 1, stdoutEmpty: true, stderrContains: ["error [E_INSTALL_RACE]", lockDir] });
      for (const f of files) expect(existsSync(f)).toBe(true);
    });

    test.skipIf(process.platform === "win32")(
      "an Engine directory that cannot hold a lock fails with E_INSTALL_RACE, exit 1, and nothing is removed (needs POSIX permissions)",
      async () => {
        const env = isolatedEnv();
        const files = installedState(env);
        const engineDir = join(env.HOME, "opt");
        mkdirSync(engineDir);
        writeFileSync(join(engineDir, "kesha-engine"), "x");
        chmodSync(engineDir, 0o555);
        try {
          const run = await runCli(["uninstall", "--yes"], { env: { ...env, KESHA_ENGINE_BIN: join(engineDir, "kesha-engine") } });
          expectContract(run, {
            exitCode: 1,
            stdoutEmpty: true,
            stderrContains: ["error [E_INSTALL_RACE]: cannot create the install lock", join(engineDir, "kesha-engine.lock")],
          });
        } finally {
          chmodSync(engineDir, 0o755);
        }
        for (const f of files) expect(existsSync(f)).toBe(true);
        expect(existsSync(join(engineDir, "kesha-engine"))).toBe(true);
      },
    );

    test.skipIf(process.platform === "win32")(
      "a read-only log directory is E_UNINSTALL_PARTIAL, exit 1, and the other entries are still removed (needs POSIX permissions)",
      async () => {
        const env = isolatedEnv();
        installedState(env);
        chmodSync(env.KESHA_LOG_DIR, 0o555);
        try {
          const run = await runCli(["uninstall", "--yes"], { env });
          expectContract(run, {
            exitCode: 1,
            stdoutEmpty: true,
            stderrContains: [
              `error [E_UNINSTALL_PARTIAL]: could not remove ${join(env.KESHA_LOG_DIR, "kesha.ndjson")}`,
              "make the path writable or remove it by hand",
            ],
          });
        } finally {
          chmodSync(env.KESHA_LOG_DIR, 0o755);
        }
        expect(existsSync(env.KESHA_CACHE_DIR)).toBe(false);
        expect(existsSync(env.KESHA_STATS_DB)).toBe(false);
        expect(existsSync(join(env.KESHA_LOG_DIR, "kesha.ndjson"))).toBe(true);
      },
    );
  });

  test("diagnostic logs record failed install events without content, and a coded engine failure exits with the engine's status (#1186)", async () => {
    const dir = makeTempDir("kesha-cli-contract-install-diagnostic-failure-");
    const enginePath = createFakeEngine(dir);
    markFakeEngineInstalled(enginePath);
    const env = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
      KESHA_FAKE_INSTALL_ERROR: `fake model install failed in ${dir}`,
    };

    // The stub writes prose, which protocol 4 has no room for: the CLI parses the model-install
    // spawn's stderr as events now, so an off-protocol line is the violation E_INTERNAL names (#1181).
    const run = await runCli(["install", "--vad"], { env });
    expectContract(run, {
      exitCode: 42,
      stdoutEmpty: true,
      stderrContains: ["Engine binary already installed", "error [E_INTERNAL]: ", "not a protocol event"],
    });

    const { raw: diagnosticLog, events } = readDiagnosticLog(env.KESHA_LOG_DIR);
    expect(diagnosticLog).not.toContain(dir);
    expect(diagnosticLog).not.toContain(enginePath);
    expect(diagnosticLog).not.toContain("fake model install failed");
    expect(events.map((event) => event.event)).toEqual(["command.start", "command.finish"]);
    expect(events[1]).toMatchObject({
      command: "install",
      status: "failed",
      errorKind: "install_failed",
    });
  });

  // #1301: engine 1.26.0 lets FluidAudio log a recovered download retry straight to fd 2.
  test("a non-event line from a model install that succeeds is a warning, not E_INTERNAL", async () => {
    const dir = makeTempDir("kesha-cli-contract-install-raw-line-");
    const enginePath = createFakeEngine(dir);
    markFakeEngineInstalled(enginePath);
    const rawLine = "[WARN] [FluidAudio.DownloadUtils] Download attempt 1 for parakeet failed: The network connection was lost.. Retrying in 1.0s.";
    const env = { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath, KESHA_FAKE_INSTALL_RAW_LINE: rawLine };

    const run = await runCli(["install", "--vad"], { env });
    expectContract(run, {
      exitCode: 0,
      stderrContains: [`kesha-engine install wrote a line that is not a protocol event: "${rawLine}"`],
      stderrNotContains: ["E_INTERNAL"],
    });
  });

  test("an Engine without lang-id is asked for the audio language once, whatever the length (#1864)", async () => {
    const dir = makeTempDir("kesha-cli-contract-long-audio-");
    const mediaPath = join(dir, "lecture.wav");
    writeFileSync(mediaPath, await wav(1200, "lecture").bytes());
    const marker = join(dir, "detect-lang-called");
    const env = { ...isolatedEnv(dir), KESHA_ENGINE_BIN: createFakeEngine(dir), KESHA_FAKE_DETECT_LANG_MARKER: marker };

    const run = await runCli(["--json", "--verbose", mediaPath], { env });

    expectContract(run, { exitCode: 0 });
    const [result] = JSON.parse(run.stdout);
    expect(result.audioLanguage).toEqual({ code: "ru", confidence: 0.99 });
    expect(result.textLanguage).toEqual({ code: "ru", confidence: 0.98, source: "engine" });
    expect(readFileSync(marker, "utf8")).toBe("called\n");
  });

  describe("the Engine's asr event (add-cohere-asr)", () => {
    function cohereRun(name: string, extra: Record<string, string>) {
      const dir = makeTempDir(`kesha-cli-contract-asr-${name}-`);
      const mediaPath = join(dir, "memo.ogg");
      writeFileSync(mediaPath, "fake media");
      const marker = join(dir, "detect-lang-called");
      const env = {
        ...isolatedEnv(dir),
        KESHA_ENGINE_BIN: createFakeEngine(dir),
        KESHA_FAKE_COHERE: "1",
        KESHA_FAKE_DETECT_LANG_MARKER: marker,
        KESHA_FAKE_DETECT_LANG_CODE: "ja",
        KESHA_FAKE_TEXT_LANG_CODE: "ja",
        ...extra,
      };
      return { mediaPath, marker, env };
    }

    test("the language the Engine detected is reused, and Japanese transcribed by Cohere draws no warning", async () => {
      const { mediaPath, marker, env } = cohereRun("cohere", {
        KESHA_FAKE_ASR_EVENT: '{"kind":"asr","model":"cohere","language":{"code":"ja","confidence":0.95},"cohere":"installed","reason":"audio"}',
      });
      const run = await runCli(["--json", "--verbose", mediaPath], { env });
      expectContract(run, { exitCode: 0, stderrContains: ["Speech model: cohere (audio)"], stderrNotContains: ["is not one kesha can transcribe"] });
      expect(JSON.parse(run.stdout)[0].audioLanguage).toEqual({ code: "ja", confidence: 0.95 });
      expect(JSON.parse(run.stdout)[0].asr).toEqual({ model: "cohere", reason: "audio" });
      expect(existsSync(marker)).toBe(false);
    });

    test("the diagnostic log records which speech model ran and why, without the transcript or the path", async () => {
      const logDir = makeTempDir("kesha-cli-contract-asr-log-");
      const { mediaPath, env } = cohereRun("logged", {
        KESHA_FAKE_ASR_EVENT: '{"kind":"asr","model":"cohere","language":{"code":"ja","confidence":0.95},"cohere":"installed","reason":"audio"}',
        KESHA_LOG_DIR: logDir,
      });
      expectContract(await runCli(["logs", "enable"], { env }), { exitCode: 0 });
      expectContract(await runCli(["--json", mediaPath], { env }), { exitCode: 0 });
      const lines = readFileSync(join(logDir, "kesha.ndjson"), "utf8").trim().split("\n");
      const exit = lines.map((line) => JSON.parse(line)).find((entry) => entry.event === "engine.exit");
      expect(exit).toMatchObject({ asrModel: "cohere", asrReason: "audio", lang: "ja", audioLang: "ja", audioConfidence: 0.95 });
      expect(lines.join("\n")).not.toContain("memo");
    });

    test("Japanese on Parakeet with Cohere missing names kesha install --cohere, and no detect-lang process starts", async () => {
      const { mediaPath, marker, env } = cohereRun("missing", {
        KESHA_FAKE_ASR_EVENT: '{"kind":"asr","model":"parakeet","language":{"code":"ja","confidence":0.99},"cohere":"missing"}',
      });
      for (const flags of [["--json"], []]) {
        const run = await runCli([...flags, mediaPath], { env });
        expectContract(run, {
          exitCode: 0,
          stderrContains: ['audio language "ja" is not one kesha can transcribe', "`kesha install --cohere` adds it on this Mac"],
        });
      }
      expect(existsSync(marker)).toBe(false);
    });

    test("a language the Engine refuses for --asr cohere is a usage error, exit 2", async () => {
      const { mediaPath, env } = cohereRun("refused", {
        KESHA_FAKE_TRANSCRIBE_ERROR: 'error [E_INVALID_ARG]: --asr cohere: Cohere Transcribe does not transcribe "ru"',
        KESHA_FAKE_TRANSCRIBE_EXIT: "2",
      });
      const run = await runCli(["--asr", "cohere", "--lang", "ru", mediaPath], { env });
      expectContract(run, { exitCode: 2, stderrContains: ["E_INVALID_ARG", 'does not transcribe "ru"'] });
    });

    test("an E_INVALID_ARG the Engine raises at run time keeps exit 1", async () => {
      const { mediaPath, env } = cohereRun("runtime", {
        KESHA_FAKE_TRANSCRIBE_ERROR: "error [E_INVALID_ARG]: --no-vad: audio is 30 min, past the 24-minute single-pass ceiling",
        KESHA_FAKE_TRANSCRIBE_EXIT: "1",
      });
      const run = await runCli(["--no-vad", mediaPath], { env });
      expectContract(run, { exitCode: 1, stderrContains: ["E_INVALID_ARG"] });
    });
  });

  test("a reported audio language-ID failure warns once with an install hint and the transcript still lands", async () => {
    const dir = makeTempDir("kesha-cli-contract-lang-id-failure-");
    const enginePath = createFakeEngine(dir);
    const mediaPath = join(dir, "workshop.mp4");
    writeFileSync(mediaPath, "fake media");
    const env = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
      KESHA_FAKE_DETECT_LANG_ERROR: "lang-id model not installed",
    };

    const run = await runCli(["--json", "--verbose", mediaPath], { env });

    const warning =
      "Audio language detection failed: error [E_MODEL_MISSING]: lang-id model not installed\n" +
      "  Fix: run `kesha install` to reinstall the engine and its language-ID model.";
    expectContract(run, { exitCode: 0, stderrContains: [warning] });
    expect(run.stderr.split("Audio language detection failed").length - 1).toBe(1);
    expect(JSON.parse(run.stdout)[0].audioLanguage).toBeUndefined();
  });

  test("textLanguage names the detector that produced it (#941)", async () => {
    const dir = makeTempDir("kesha-cli-contract-textlang-source-");
    const enginePath = createFakeEngine(dir);
    const mediaPath = join(dir, "workshop.mp4");
    writeFileSync(mediaPath, "fake media");
    const env = { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath };

    const fromEngine = await runCli(["--json", mediaPath], { env });
    expectContract(fromEngine, { exitCode: 0 });
    expect(JSON.parse(fromEngine.stdout)[0].textLanguage).toEqual({
      code: "ru",
      confidence: 0.98,
      source: "engine",
    });

    const fallbackDir = makeTempDir("kesha-cli-contract-textlang-fallback-");
    const fallbackMedia = join(fallbackDir, "workshop.mp4");
    writeFileSync(fallbackMedia, "fake media");
    const fromTinyld = await runCli(["--json", fallbackMedia], {
      env: {
        ...isolatedEnv(fallbackDir),
        KESHA_ENGINE_BIN: enginePath,
        KESHA_FAKE_TEXT_LANG_UNSUPPORTED: "1",
      },
    });
    expectContract(fromTinyld, { exitCode: 0 });
    // The scale gap `source` exists to disambiguate: tinyld scores this exact
    // transcript at 0.2 where the engine reports 0.98, so a consumer thresholding
    // at 0.5 would discard every correct non-macOS detection.
    expect(JSON.parse(fromTinyld.stdout)[0].textLanguage).toEqual({
      code: "ru",
      confidence: 0.2,
      source: "tinyld",
    });

    const unsureDir = makeTempDir("kesha-cli-contract-textlang-unsure-");
    const unsureMedia = join(unsureDir, "workshop.mp4");
    writeFileSync(unsureMedia, "fake media");
    const fromUnsureEngine = await runCli(["--json", unsureMedia], {
      env: {
        ...isolatedEnv(unsureDir),
        KESHA_ENGINE_BIN: enginePath,
        KESHA_FAKE_TEXT_LANG_CONFIDENCE: "0",
      },
    });
    expectContract(fromUnsureEngine, { exitCode: 0 });
    // The case that caused #941: a genuinely unsure engine still reads as the
    // engine, so 0 no longer doubles as "this came from the fallback".
    expect(JSON.parse(fromUnsureEngine.stdout)[0].textLanguage).toEqual({
      code: "ru",
      confidence: 0,
      source: "engine",
    });
  });

  test.each([
    ["an Engine that names the text's language", {}, "engine", false],
    ["an Engine without detect-text-lang", { KESHA_FAKE_TEXT_LANG_UNSUPPORTED: "1" }, "tinyld", true],
  ])("with %s, --json loads tinyld only when it needs the guess", async (_, engineEnv, source, loaded) => {
    const dir = makeTempDir("kesha-cli-contract-lazy-tinyld-");
    const mediaPath = join(dir, "workshop.mp4");
    writeFileSync(mediaPath, "fake media");
    const marker = join(dir, "tinyld-loaded");
    const preload = join(dir, "preload.ts");
    writeFileSync(
      preload,
      `process.on("exit", () => {
        if (Object.keys(require.cache).some((path) => /node_modules.tinyld/.test(path))) require("node:fs").writeFileSync(${JSON.stringify(marker)}, "");
      });`,
    );

    const run = await runCli(["--json", mediaPath], {
      env: { ...isolatedEnv(dir), ...engineEnv, KESHA_ENGINE_BIN: createFakeEngine(dir), BUN_OPTIONS: `--preload=${preload}` },
    });
    expectContract(run, { exitCode: 0 });
    expect({ source: JSON.parse(run.stdout)[0].textLanguage.source, loaded: existsSync(marker) }).toEqual({ source, loaded });
  });

  test("Ctrl+C terminates helper processes below the engine", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-sigint-");
    const helperPidPath = join(dir, "helper.pid");
    const enginePath = createSignalAwareEngine(dir, helperPidPath);
    const mediaPath = join(dir, "workshop.mp4");
    writeFileSync(mediaPath, "fake media");

    const proc = Bun.spawn([process.execPath, "run", "src/cli-entry.ts", mediaPath], {
      cwd: DEFAULT_CWD,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        ...isolatedEnv(dir),
        KESHA_ENGINE_BIN: enginePath,
      },
    });
    const stdoutPromise = new Response(proc.stdout).text();
    const stderrPromise = new Response(proc.stderr).text();
    const helperPid = await waitForPidFile(helperPidPath);

    proc.kill("SIGINT");

    const [stdout, stderr, exitCode] = await Promise.all([stdoutPromise, stderrPromise, proc.exited]);
    expect(exitCode).toBe(130);
    expect(stdout).not.toContain("fake media");
    expect(stderr).toContain(`Transcribing ${mediaPath}`);
    expect(await waitForPidExit(helperPid)).toBe(true);
  });

  test("Ctrl+C during say --list-voices terminates the engine and exits 130", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-listvoices-sigint-");
    const enginePidPath = join(dir, "engine.pid");
    const enginePath = createListVoicesHangEngine(dir, enginePidPath);

    const proc = Bun.spawn([process.execPath, "run", "src/cli-entry.ts", "say", "--list-voices"], {
      cwd: DEFAULT_CWD,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        ...isolatedEnv(dir),
        KESHA_ENGINE_BIN: enginePath,
      },
    });
    const stdoutPromise = new Response(proc.stdout).text();
    const stderrPromise = new Response(proc.stderr).text();
    const enginePid = await waitForPidFile(enginePidPath);

    proc.kill("SIGINT");

    const [, , exitCode] = await Promise.all([stdoutPromise, stderrPromise, proc.exited]);
    expect(exitCode).toBe(130);
    expect(await waitForPidExit(enginePid)).toBe(true);
  });

  // The interrupted file counts as a failure, so the signal's code has to beat the batch's
  // own exit(1) (src/cli/main.ts) for these to hold — that ordering is what they measure.
  for (const [signal, exitCode] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const) {
    test(`${signal} mid-transcription exits ${exitCode} and leaves no engine running`, async () => {
      if (process.platform === "win32") return;
      const dir = makeTempDir(`kesha-cli-contract-${signal.toLowerCase()}-exit-`);
      const enginePidPath = join(dir, "engine.pid");
      const enginePath = createHangingTranscribeEngine(dir, enginePidPath);
      const mediaPath = join(dir, "meeting.ogg");
      writeFileSync(mediaPath, "fake media");

      const proc = Bun.spawn([process.execPath, "run", "src/cli-entry.ts", mediaPath], {
        cwd: DEFAULT_CWD,
        stdout: "pipe",
        stderr: "pipe",
        env: {
          ...process.env,
          NO_COLOR: "1",
          FORCE_COLOR: "0",
          ...isolatedEnv(dir),
          KESHA_ENGINE_BIN: enginePath,
        },
      });
      const drained = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      const enginePid = await waitForPidFile(enginePidPath);

      proc.kill(signal);

      const [[, stderr], actualExitCode] = await Promise.all([drained, proc.exited]);
      expect(actualExitCode).toBe(exitCode);
      expect(stderr).toContain(`${mediaPath}: error [E_INTERRUPTED]: interrupted (${signal})`);
      expect(stderr).not.toContain("E_INTERNAL");
      expect(await waitForPidExit(enginePid)).toBe(true);
    });
  }

  test("Ctrl+C mid-batch starts no further file, reports the rest as interrupted, and exits once the engine is gone", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-batch-sigint-");
    const enginePidsPath = join(dir, "engine.pids");
    const enginePath = createPidLoggingTranscribeEngine(dir, enginePidsPath);
    const files = ["a.ogg", "b.ogg", "c.ogg"].map((name) => join(dir, name));
    for (const file of files) writeFileSync(file, "fake media");

    const proc = Bun.spawn([process.execPath, "run", "src/cli-entry.ts", "--json", "--include-errors", ...files], {
      cwd: DEFAULT_CWD,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        ...isolatedEnv(dir),
        KESHA_ENGINE_BIN: enginePath,
      },
    });
    const drained = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    const enginePid = await waitForPidFile(enginePidsPath);

    const signalledAt = performance.now();
    proc.kill("SIGINT");

    const [[stdout, stderr], exitCode] = await Promise.all([drained, proc.exited]);
    const exitedAfterMs = performance.now() - signalledAt;
    expect(exitCode).toBe(130);
    expect(await waitForPidExit(enginePid)).toBe(true);
    expect(stderr).toContain(`Transcribing ${files[0]}`);
    expect(stderr).not.toContain(`Transcribing ${files[1]}`);
    for (const file of files) expect(stderr).toContain(`${file}: error [E_INTERRUPTED]: interrupted (SIGINT)`);
    expect(readFileSync(enginePidsPath, "utf8").trim().split("\n")).toHaveLength(1);
    const envelope = JSON.parse(stdout) as { results: unknown[]; errors: { file: string; code: string }[] };
    expect(envelope.results).toEqual([]);
    expect(envelope.errors.map((e) => [e.file, e.code])).toEqual(files.map((file) => [file, "E_INTERRUPTED"]));
    // The stub dies on the first SIGINT; before the fix the CLI always sat out the full force-kill grace (1 000 ms + 50 ms).
    expect(exitedAfterMs).toBeLessThan(1_000);
  });

  test("Stats keeps no name of a file the Engine refused", async () => {
    const dir = makeTempDir("kesha-cli-contract-stats-name-");
    const audio = join(dir, "private notes.wav");
    writeFileSync(audio, "RIFF");
    const env = { ...isolatedEnv(dir), KESHA_ENGINE_BIN: createFakeEngine(dir), KESHA_FAKE_TRANSCRIBE_ERROR: `unsupported audio format: ${audio}` };
    await runCli(["stats", "enable"], { env });
    expect((await runCli([audio], { env })).exitCode).not.toBe(0);
    expectContract(await runCli(["stats", "errors"], { env }), {
      exitCode: 0,
      stdoutContains: ["unsupported audio format: <path>"],
      stdoutNotContains: ["notes.wav"],
    });
  });

  test("no engine spawns after Ctrl+C, even for a file whose transcription finished under the signal", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-no-spawn-after-sigint-");
    const enginePidsPath = join(dir, "engine.pids");
    const enginePath = createFinishOnSignalTranscribeEngine(dir, enginePidsPath);
    const mediaPath = join(dir, "meeting.ogg");
    writeFileSync(mediaPath, "fake media");

    const proc = Bun.spawn([process.execPath, "run", "src/cli-entry.ts", "--json", "--include-errors", mediaPath], {
      cwd: DEFAULT_CWD,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        ...isolatedEnv(dir),
        KESHA_ENGINE_BIN: enginePath,
      },
    });
    const drained = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    const enginePid = await waitForPidFile(enginePidsPath);

    proc.kill("SIGINT");

    const [[stdout, stderr], exitCode] = await Promise.all([drained, proc.exited]);
    expect(exitCode).toBe(130);
    expect(await waitForPidExit(enginePid)).toBe(true);
    expect(stderr).toContain(`${mediaPath}: error [E_INTERRUPTED]: interrupted (SIGINT)`);
    expect(readFileSync(enginePidsPath, "utf8").trim().split("\n")).toHaveLength(1);
    const envelope = JSON.parse(stdout) as { errors: { code: string }[] };
    expect(envelope.errors.map((e) => e.code)).toEqual(["E_INTERRUPTED"]);
  });

  test("an engine that ignores the forwarded signal is force-killed, and the report still names the signal Ctrl+C sent", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-sigkill-escalation-");
    const enginePidPath = join(dir, "engine.pid");
    const enginePath = createSignalIgnoringTranscribeEngine(dir, enginePidPath);
    const mediaPath = join(dir, "meeting.ogg");
    writeFileSync(mediaPath, "fake media");

    const proc = Bun.spawn([process.execPath, "run", "src/cli-entry.ts", mediaPath], {
      cwd: DEFAULT_CWD,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        ...isolatedEnv(dir),
        KESHA_ENGINE_BIN: enginePath,
      },
    });
    const drained = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    const enginePid = await waitForPidFile(enginePidPath);

    proc.kill("SIGINT");

    const [[, stderr], exitCode] = await Promise.all([drained, proc.exited]);
    expect(exitCode).toBe(130);
    expect(stderr).toContain(`${mediaPath}: error [E_INTERRUPTED]: interrupted (SIGINT)`);
    expect(stderr).not.toContain("137");
    expect(stderr).not.toContain("SIGKILL");
    expect(await waitForPidExit(enginePid)).toBe(true);
  });

  test("the force-kill report survives an event loop stalled across the force-kill deadline (#1305)", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-sigkill-stall-");
    const enginePidPath = join(dir, "engine.pid");
    const enginePath = createSignalIgnoringTranscribeEngine(dir, enginePidPath);
    const mediaPath = join(dir, "meeting.ogg");
    writeFileSync(mediaPath, "fake media");
    const stallPath = join(dir, "stall.ts");
    writeFileSync(stallPath, `process.once("SIGINT", () => setTimeout(() => { const end = Date.now() + 400; while (Date.now() < end); }, 900));\n`);

    const proc = Bun.spawn([process.execPath, "run", "--preload", stallPath, "src/cli-entry.ts", mediaPath], {
      cwd: DEFAULT_CWD,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        ...isolatedEnv(dir),
        KESHA_ENGINE_BIN: enginePath,
      },
    });
    const drained = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    const enginePid = await waitForPidFile(enginePidPath);

    proc.kill("SIGINT");

    const [[, stderr], exitCode] = await Promise.all([drained, proc.exited]);
    expect(exitCode).toBe(130);
    expect(stderr).toContain(`${mediaPath}: error [E_INTERRUPTED]: interrupted (SIGINT)`);
    expect(await waitForPidExit(enginePid)).toBe(true);
  });

  for (const [phase, args] of [
    ["probe", ["install"]],
    ["model-install", ["install"]],
    ["version-check", ["install"]],
  ] as const) {
    test(`Ctrl+C during ${phase} terminates the engine and exits 130 (#971)`, async () => {
      if (process.platform === "win32") return;
      const dir = makeTempDir(`kesha-cli-contract-${phase}-signal-`);
      const enginePidPath = join(dir, "engine.pid");
      const enginePath = createLifecycleEngine(dir, enginePidPath, phase);
      markFakeEngineInstalled(enginePath);

      const result = await interruptInstallAndReadExit(args, { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath }, enginePidPath);

      expect(result.exitCode).toBe(130);
      expect(result.engineStopped).toBe(true);
    });
  }

  test("Ctrl+C during the darwin Kokoro warmup terminates the engine and exits 130 (#971)", async () => {
    if (process.platform !== "darwin" || process.arch !== "arm64") return;
    const dir = makeTempDir("kesha-cli-contract-warmup-signal-");
    const enginePidPath = join(dir, "engine.pid");
    const enginePath = createLifecycleEngine(dir, enginePidPath, "warmup");
    markFakeEngineInstalled(enginePath);

    const result = await interruptInstallAndReadExit(["install", "--tts", "en"], { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath }, enginePidPath);

    expect(result.exitCode).toBe(130);
    expect(result.engineStopped).toBe(true);
    // The interrupted warmup is the user's Ctrl+C, not a failure to report, and the install must not carry on past it.
    const output = await result.output;
    expect(output).not.toContain("warmup failed");
    expect(output).not.toContain("Backend installed successfully");
  });

  test("an engine whose describe rejects the Kokoro warmup argv is not spawned for it, and install still succeeds", async () => {
    if (process.platform !== "darwin" || process.arch !== "arm64") return;
    const dir = makeTempDir("kesha-cli-contract-warmup-argv-");
    const sayMarker = join(dir, "say-called");
    const doc = describeDocument({ backend: "coreml", profile: "darwin", features: ["tts"] });
    delete doc.commands.say!.flags.out;
    const enginePath = join(dir, "kesha-engine");
    writeFileSync(
      enginePath,
      `#!/bin/sh
case "$1" in
  describe) printf '%s\\n' '${JSON.stringify(doc)}'; exit 0 ;;
  install) exit 0 ;;
  say) : > "${sayMarker}"; exit 0 ;;
esac
exit 2
`,
    );
    chmodSync(enginePath, 0o755);
    markFakeEngineInstalled(enginePath);

    const run = await runCli(["install", "--tts", "en"], {
      env: { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath },
    });

    const warning =
      "FluidAudio Kokoro warmup skipped (error [E_INVALID_ARG]: kesha-engine say does not accept --out\n" +
      "  hint: the installed kesha-engine is older than this CLI and lacks --out; run `kesha install` to fetch the engine this CLI expects); first `kesha say en-*` may still be slow.";
    expectContract(run, { exitCode: 0, stdoutContains: ["Backend installed successfully"], stderrContains: [warning] });
    expect(run.stderr.split(warning).length - 1).toBe(1);
    expect(existsSync(sayMarker)).toBe(false);
  });

  test("early transcription failure does not start audio language detection", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-sibling-cancel-");
    const langPidPath = join(dir, "lang.pid");
    const enginePath = createSiblingCancellationEngine(dir, langPidPath);
    const mediaPath = join(dir, "workshop.mp4");
    writeFileSync(mediaPath, "fake media");
    const env: Record<string, string> = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
    };

    const run = await runCli(["--json", mediaPath], { env });

    expectContract(run, {
      exitCode: 1,
      stdoutEmpty: true,
      stderrContains: ["transcribe failed quickly"],
    });
    expect(existsSync(langPidPath)).toBe(false);
  });

  // Two cold TS-transpile spawns; wide budget needed under CPU contention.
  test("diagnostic and support commands return parseable/readable contracts without leaking temp home", async () => {
    const dir = makeTempDir("kesha-cli-contract-diagnostics-");
    // Doctor sizes the binary's grandparent, which directly under tmpdir is the whole shared tmpdir (#1295).
    const binDir = join(dir, "bin");
    mkdirSync(binDir);
    const enginePath = createFakeEngine(binDir);
    const env: Record<string, string> = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
    };

    const doctor = await runCli(["doctor", "--json", "--redact"], { env, timeoutMs: 15_000 });
    expectContract(doctor, {
      exitCode: 0,
      stderrEmpty: true,
      stdoutNotContains: [dir],
    });
    const report = JSON.parse(doctor.stdout);
    expect(report.redacted).toBe(true);
    expect(report.package.name).toBe("@drakulavich/kesha-voice-kit");
    expect(report.engine.path).toBe("~/bin/kesha-engine");
    expect(report.engine.capabilities.backend).toBe("fake");
    expect(report.env.KESHA_ENGINE_BIN).toBe("~/bin/kesha-engine");
    expect(report.env.KESHA_STATS_DB).toBe("~/stats.sqlite");
    expect(report.diagnosticLogs.activePath).toBe("~/logs/kesha.ndjson");
    expect(report.diagnosticLogs.mode).toBe("retain-on-failure");

    const bundlePath = join(dir, "bundle.tar.gz");
    const bundle = await runCli(["support-bundle", "--output", bundlePath], {
      env,
      timeoutMs: 15_000,
      artifacts: [bundlePath],
    });
    // The report is prose, so it stays off stdout for a `> log` caller (Exploratory S5-F4).
    expectContract(bundle, {
      exitCode: 0,
      stdoutEmpty: true,
      stderrContains: [`Created support bundle: ${bundlePath}`, "Entries: 4", "Size:"],
    });
    expect(existsSync(bundlePath)).toBe(true);
    expect(bundle.artifacts[0]).toMatchObject({
      path: bundlePath,
      exists: true,
    });
    expect(bundle.artifacts[0]?.sizeBytes).toBeGreaterThan(0);
  }, 30_000);

  test("support-bundle --output under a file is a coded bad argument naming the path and a fix (#1345)", async () => {
    const dir = makeTempDir("kesha-cli-contract-bundle-notdir-");
    const blocker = join(dir, "file");
    writeFileSync(blocker, "a file where a directory should be");
    const bundlePath = join(blocker, "x.tar.gz");

    const bundle = await runCli(["support-bundle", "--output", bundlePath], {
      env: isolatedEnv(dir),
      timeoutMs: 15_000,
    });

    expectContract(bundle, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["error [E_INVALID_ARG]", bundlePath, `hint: remove or rename the file blocking ${blocker}`, "--output"],
    });
    expect(existsSync(bundlePath)).toBe(false);
  }, 30_000);

  test("support-bundle --output naming a directory is a coded bad argument asking for a file path (#1345)", async () => {
    const dir = makeTempDir("kesha-cli-contract-bundle-isdir-");
    const target = join(dir, "adir");
    mkdirSync(target);

    const bundle = await runCli(["support-bundle", "--output", target], { env: isolatedEnv(dir), timeoutMs: 15_000 });

    expectContract(bundle, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["error [E_INVALID_ARG]", target, "hint:", "--output"],
    });
  }, 30_000);

  test("support-bundle refuses to overwrite an existing file and leaves it intact (#1473 S5-7)", async () => {
    const dir = makeTempDir("kesha-cli-contract-bundle-exists-");
    const notes = join(dir, "notes.md");
    writeFileSync(notes, "hi\n");

    const bundle = await runCli(["support-bundle", "--output", notes], { env: isolatedEnv(dir), timeoutMs: 15_000 });

    expectContract(bundle, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: [`error [E_INVALID_ARG]: `, notes, "hint:", "--output"],
    });
    expect(readFileSync(notes, "utf8")).toBe("hi\n");
  }, 30_000);

  test("support-bundle under -q still names the archive it wrote (#1369)", async () => {
    const dir = makeTempDir("kesha-cli-contract-bundle-quiet-");
    const bundlePath = join(dir, "bundle.tar.gz");

    const bundle = await runCli(["-q", "support-bundle", "--output", bundlePath], {
      env: isolatedEnv(dir),
      timeoutMs: 15_000,
    });

    expectContract(bundle, {
      exitCode: 0,
      stdoutEmpty: true,
      stderrContains: [`Created support bundle: ${bundlePath}`],
      stderrNotContains: ["Entries:", "Size:"],
    });
    expect(existsSync(bundlePath)).toBe(true);
  }, 30_000);

  for (const { name, args, stderr } of [
    {
      name: "a positional path",
      args: ["mine.tar.gz"],
      stderr: "unexpected argument 'mine.tar.gz' (did you mean --output mine.tar.gz?)",
    },
    { name: "a bare --output", args: ["--output"], stderr: "--output needs a file path" },
    { name: "an empty --output", args: ["--output", ""], stderr: "--output needs a file path" },
    { name: "--output -", args: ["--output", "-"], stderr: "--output /dev/stdout" },
  ]) {
    test(`support-bundle with ${name} is a coded bad argument that writes nothing (#1369)`, async () => {
      const dir = makeTempDir("kesha-cli-contract-bundle-args-");
      const cwd = join(dir, "cwd");
      mkdirSync(cwd);

      const bundle = await runCli(["support-bundle", ...args], { cwd, env: isolatedEnv(dir), timeoutMs: 15_000 });

      expectContract(bundle, { exitCode: 2, stdoutEmpty: true, stderrContains: ["error [E_INVALID_ARG]: ", stderr] });
      expect(readdirSync(cwd)).toEqual([]);
    }, 30_000);
  }

  test("read-only planning and stats commands keep user data on stdout", async () => {
    const dir = makeTempDir("kesha-cli-contract-readonly-");
    const enginePath = createFailingEngine(dir);
    const env = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
    };

    // Run read-only commands concurrently — they don't mutate state and the
    // parallelism keeps this spawn-heavy test under budget on a loaded runner.
    const [plan, initPlan, status, logsStatus, logsStatusJson, logsEnableJson] = await Promise.all([
      runCli(["install", "--plan", "--tts"], { env }),
      runCli(["init", "--plan", "--tts", "--vad"], { env }),
      runCli(["stats", "status"], { env }),
      runCli(["logs", "status"], { env }),
      runCli(["logs", "status", "--json"], { env }),
      runCli(["logs", "enable", "--json"], { env }),
    ]);

    expect(plan.envDiff.overrides.KESHA_ENGINE_BIN).toBe(enginePath);
    expectContract(plan, {
      exitCode: 0,
      stdoutContains: ["Kesha install plan", "Expected Kesha-managed network for this run:", "Run: kesha install --tts en"],
      stderrNotContains: ["fake engine should not have been invoked"],
    });

    expectContract(initPlan, {
      exitCode: 0,
      stdoutContains: ["Kesha init", "Nothing downloads until you confirm", "Kesha install plan", "Run: kesha install --tts en --vad"],
      stderrNotContains: ["fake engine should not have been invoked"],
    });

    expectContract(status, {
      exitCode: 0,
      stdoutContains: [`Database: ${env.KESHA_STATS_DB}`, "Runs: 0", "Retention: 90 day(s)"],
      stderrEmpty: true,
    });

    expectContract(logsStatus, {
      exitCode: 0,
      stdoutContains: ["Kesha diagnostic logs: enabled", "Mode: retain-on-failure", `Path: ${join(env.KESHA_LOG_DIR, "kesha.ndjson")}`, "Rotated files: 0"],
      stderrEmpty: true,
    });

    expectContract(logsStatusJson, {
      exitCode: 0,
      stderrEmpty: true,
    });
    const logsStatusReport = JSON.parse(logsStatusJson.stdout);
    expect(logsStatusReport).toMatchObject({
      dir: env.KESHA_LOG_DIR,
      activePath: join(env.KESHA_LOG_DIR, "kesha.ndjson"),
      statePath: join(env.KESHA_LOG_DIR, "diagnostic-logs.json"),
      exists: false,
      activeSizeBytes: 0,
      rotatedFiles: [],
      totalSizeBytes: 0,
      mode: "retain-on-failure",
      maxBytes: 10_000_000,
      retain: 5,
    });

    expectContract(logsEnableJson, {
      exitCode: 2,
      stdoutEmpty: true,
    });

    const logsEnable = await runCli(["logs", "enable"], { env });
    expectContract(logsEnable, {
      exitCode: 0,
      stdoutContains: [`Path: ${join(env.KESHA_LOG_DIR, "kesha.ndjson")}`],
      stderrEmpty: true,
    });

    const logsMode = await runCli(["logs", "mode", "retain-on-failure"], { env });
    expectContract(logsMode, {
      exitCode: 0,
      stderrEmpty: true,
    });

    const logsReset = await runCli(["logs", "reset"], { env });
    expectContract(logsReset, {
      exitCode: 0,
      stderrEmpty: true,
    });

    const enabled = await runCli(["stats", "enable"], { env });
    expectContract(enabled, {
      exitCode: 0,
      stdoutContains: [`Database: ${env.KESHA_STATS_DB}`],
      stderrEmpty: true,
    });

    const missing = await runCli(["private-recording.wav"], { env });
    expect(missing.exitCode).toBe(1);
    const { raw: diagnosticLog, events: diagnosticEvents } = readDiagnosticLog(env.KESHA_LOG_DIR);
    expect(diagnosticLog).not.toContain("private-recording.wav");
    expect(diagnosticEvents.map((event) => event.event)).toEqual(["command.start", "input.missing", "command.finish"]);
    expect(diagnosticEvents[0]).toMatchObject({
      command: "transcribe",
      itemCount: 1,
      outputFormat: "text",
    });
    expect(diagnosticEvents[2]).toMatchObject({
      command: "transcribe",
      status: "failed",
      errorCount: 1,
    });

    const week = await runCli(["stats", "week"], { env });
    expectContract(week, {
      exitCode: 0,
      stdoutContains: ["Kesha Stats", "Runs: 1", "Bottlenecks:", "Slowest anonymous runs:"],
      stderrEmpty: true,
    });

    const errors = await runCli(["stats", "errors"], { env });
    expectContract(errors, {
      exitCode: 0,
      stdoutContains: ["E_INPUT_NOT_FOUND"],
      stdoutNotContains: ["private-recording.wav"],
      stderrEmpty: true,
    });

    const jsonExport = await runCli(["stats", "export", "--format", "json"], { env });
    expectContract(jsonExport, {
      exitCode: 0,
      stdoutContains: ['"contentFree": true', '"runs"', '"errors"'],
      stdoutNotContains: ["private-recording.wav"],
      stderrEmpty: true,
    });

    const csvExport = await runCli(["stats", "export", "--format", "csv"], { env });
    expectContract(csvExport, {
      exitCode: 0,
      stdoutContains: ["table,id,run_id", "runs,", "errors,"],
      stdoutNotContains: ["private-recording.wav"],
      stderrEmpty: true,
    });

    const retention = await runCli(["stats", "retention", "30"], { env });
    expectContract(retention, {
      exitCode: 0,
      stdoutContains: ["Kesha Stats retention set to 30 day(s)"],
      stderrEmpty: true,
    });

    const vacuum = await runCli(["stats", "vacuum"], { env });
    expectContract(vacuum, {
      exitCode: 0,
      stdoutContains: [`Database: ${env.KESHA_STATS_DB}`],
      stderrEmpty: true,
    });

    const reset = await runCli(["stats", "reset"], { env });
    expectContract(reset, {
      exitCode: 0,
      stdoutContains: ["run(s)"],
      stderrEmpty: true,
    });
    // ~20 sequential spawns; 30s needed alongside model-download e2e tests.
  }, 30000);

  test("stats export without a format exits 2 with the usage line and no payload (Exploratory S5-F2)", async () => {
    const env = isolatedEnv();
    const run = await runCli(["stats", "export"], { env });
    expectContract(run, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["usage: kesha stats export --format json|csv"],
    });
  });

  test("stats retention with a negative day count exits 2 instead of eating it as a flag (Exploratory S5-F3)", async () => {
    const env = isolatedEnv();
    const run = await runCli(["stats", "retention", "-5"], { env });
    expectContract(run, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["usage: kesha stats retention <days|off>"],
    });
  });

  test("stats retention past the earliest representable date exits 2 and keeps the saved value (#1469)", async () => {
    const env = isolatedEnv();
    expectContract(await runCli(["stats", "retention", "100000000"], { env }), { exitCode: 0 });

    const tooLarge = await runCli(["stats", "retention", "100000001"], { env });
    expectContract(tooLarge, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ["error [E_INVALID_ARG]: usage: kesha stats retention <days|off>", "100000000"],
      stderrNotContains: ["    at "],
    });

    expectContract(await runCli(["stats", "retention"], { env }), {
      exitCode: 0,
      stdoutContains: ["Kesha Stats retention: 100000000 day(s)"],
    });
  });

  test("a saved retention past the earliest representable date falls back to the default (#1469)", async () => {
    const env = { ...isolatedEnv(), KESHA_STATS_RETENTION_DAYS: "" };
    expectContract(await runCli(["stats", "enable"], { env }), { exitCode: 0 });
    const db = new Database(env.KESHA_STATS_DB);
    db.query("insert or replace into settings (key, value) values ('retention_days', '99999999999')").run();
    db.close();

    const exported = await runCli(["stats", "export", "--format", "json"], { env });
    expectContract(exported, { exitCode: 0, stderrNotContains: ["RangeError"] });
    expect(() => JSON.parse(exported.stdout)).not.toThrow();
    expectContract(await runCli(["stats", "retention"], { env }), {
      exitCode: 0,
      stdoutContains: ["Kesha Stats retention: 90 day(s)"],
    });
  });

  test("a Stats database that cannot be opened for another reason names the file without telling the user to delete it (#1469)", async () => {
    const env = isolatedEnv();
    const notADir = join(dirname(env.KESHA_STATS_DB), "a-file");
    writeFileSync(notADir, "");
    const dbPath = join(notADir, "stats.sqlite");

    expectContract(await runCli(["stats", "disable"], { env: { ...env, KESHA_STATS_DB: dbPath } }), {
      exitCode: 4,
      stdoutEmpty: true,
      stderrContains: [`error [E_INTERNAL]: cannot open the Kesha Stats database ${dbPath}`],
      stderrNotContains: ["delete", "    at "],
    });
  });

  test("a Stats database another process holds locked names the file and says to retry", async () => {
    const env = isolatedEnv();
    expectContract(await runCli(["stats", "enable"], { env }), { exitCode: 0 });
    const holder = new Database(env.KESHA_STATS_DB);
    holder.exec("begin immediate");
    try {
      expectContract(await runCli(["stats", "disable"], { env }), {
        exitCode: 4,
        stdoutEmpty: true,
        stderrContains: [
          `error [E_INTERNAL]: cannot read or write the Kesha Stats database ${env.KESHA_STATS_DB}: database is locked`,
          "hint: another kesha command is writing to it; retry when that command finishes.",
        ],
        stderrNotContains: ["    at "],
      });
    } finally {
      holder.exec("rollback");
      holder.close();
    }
  });

  test("kesha logs enable with an unwritable log folder names the settings file, never a stack trace", async () => {
    const env = isolatedEnv();
    const notADir = join(dirname(env.KESHA_LOG_DIR), "a-file");
    writeFileSync(notADir, "");
    const logDir = join(notADir, "logs");

    expectContract(await runCli(["logs", "enable"], { env: { ...env, KESHA_LOG_DIR: logDir } }), {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: [
        `error [E_INVALID_ARG]: cannot write the diagnostic log settings ${join(logDir, "diagnostic-logs.json")}: a component of it is a file, not a directory (ENOTDIR)`,
        `hint: make ${logDir} writable, or set KESHA_LOG_DIR to a folder you can write to.`,
      ],
      stderrNotContains: ["    at "],
    });
  });

  test("an unexpected failure inside a subcommand is a coded E_INTERNAL with the support-bundle hint, never a stack trace", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const env = isolatedEnv();
    mkdirSync(env.KESHA_LOG_DIR, { recursive: true });
    writeFileSync(join(env.KESHA_LOG_DIR, "kesha.ndjson"), "{}\n");
    chmodSync(env.KESHA_LOG_DIR, 0o555);
    try {
      expectContract(await runCli(["logs", "reset"], { env }), {
        exitCode: 4,
        stdoutEmpty: true,
        stderrContains: ["error [E_INTERNAL]: ", "EACCES", "hint: re-run with KESHA_DEBUG=1, then file a bug with the `kesha support-bundle` archive"],
        stderrNotContains: ["    at "],
      });
    } finally {
      chmodSync(env.KESHA_LOG_DIR, 0o755);
    }
  });

  test("a Stats database that is not SQLite gives a coded error naming the file, never a stack trace (#1469)", async () => {
    const env = isolatedEnv();
    writeFileSync(env.KESHA_STATS_DB, "this is not a sqlite database\n".repeat(200));

    for (const action of ["disable", "reset", "status"]) {
      expectContract(await runCli(["stats", action], { env }), {
        exitCode: 4,
        stdoutEmpty: true,
        stderrContains: [`error [E_INTERNAL]: cannot open the Kesha Stats database ${env.KESHA_STATS_DB}`, `delete ${env.KESHA_STATS_DB}`],
        stderrNotContains: ["    at "],
      });
    }

    const transcribe = await runCli([join(dirname(env.KESHA_STATS_DB), "missing.wav")], { env });
    expectContract(transcribe, {
      exitCode: 1,
      stderrContains: [
        `warning: failed to write Kesha Stats at ${env.KESHA_STATS_DB} (file is not a database); continuing without stats for this event; fix that, or run \`kesha stats disable\` to stop recording.`,
      ],
    });
  });

  test("--plan previews the overridden engine version and downloads nothing (#738)", async () => {
    const dir = makeTempDir("kesha-cli-contract-engine-version-");
    const enginePath = createFailingEngine(dir);
    const env: Record<string, string> = { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath };

    const [plan, invalid, initPlan] = await Promise.all([
      runCli(["install", "--plan", "--engine-version", "9.9.9-alpha.1", "--tts"], { env }),
      runCli(["install", "--plan", "--engine-version", "latest"], { env }),
      runCli(["init", "--plan"], { env }),
    ]);

    expectContract(plan, {
      exitCode: 0,
      stdoutContains: [
        "Engine release: v9.9.9-alpha.1 (overrides the pinned",
        "GitHub release v9.9.9-alpha.1",
        "Run: kesha install --engine-version 9.9.9-alpha.1 --tts en",
      ],
      stdoutNotContains: [`GitHub release v${engineVersion}`],
      stderrNotContains: ["fake engine should not have been invoked"],
    });

    expectContract(invalid, {
      exitCode: 2,
      stdoutEmpty: true,
      stderrContains: ['error [E_INVALID_ARG]: --engine-version needs an exact SemVer 2.0 version like 1.24.8 or 1.24.8-alpha.1, got "latest".'],
    });

    // `init` is the guided path; an override is an expert action and stays off it (#738).
    expectContract(initPlan, {
      exitCode: 0,
      stdoutContains: [`Engine release: v${engineVersion}`],
      stdoutNotContains: ["--engine-version"],
    });

    expect(existsSync(join(dir, "cache", "engine"))).toBe(false);
  }, 30000);

  // `kesha say | ffplay -` then quitting, or `| head -c N` for a preview, is ordinary use of
  // a filter. Bun delivers the resulting EPIPE asynchronously, so it used to escape as an
  // uncaught crash dump — absolute install paths, a Bun banner, exit 1 on a synthesis that
  // in fact succeeded (#1001).
  test("a reader that stops reading ends the run quietly, on say and on transcribe (#1001)", async () => {
    const dir = makeTempDir("kesha-cli-contract-stdout-epipe-");
    const enginePath = createFakeEngine(dir);
    markFakeEngineInstalled(enginePath);
    const mediaPath = join(dir, "clip.ogg");
    writeFileSync(mediaPath, "fake media");
    const env: Record<string, string> = {
      ...isolatedEnv(dir),
      KESHA_ENGINE_BIN: enginePath,
      KESHA_FAKE_SAY_BYTES: "262144",
    };

    const dropped = await runCliPipedTo(["say", "--voice", "en-am_michael", "тест потока"], "true", {
      env,
      sinkPath: join(dir, "dropped.bin"),
    });
    expect(dropped.stderr).toBe("");
    expect(dropped.exitCode).toBe(0);
    expect(dropped.stdoutBytes).toBe(0);

    const preview = await runCliPipedTo(["say", "--voice", "en-am_michael", "тест потока"], "head -c 1000", {
      env,
      sinkPath: join(dir, "preview.bin"),
    });
    expect(preview.stderr).toBe("");
    expect(preview.exitCode).toBe(0);
    expect(preview.stdoutBytes).toBe(1000);

    // Same write path, so the guard belongs to stdout rather than to `say` (main.ts:399-407).
    const transcript = await runCliPipedTo([mediaPath], "true", {
      env,
      sinkPath: join(dir, "transcript.txt"),
    });
    expect(transcript.stderr).not.toContain("EPIPE");
    expect(transcript.exitCode).toBe(0);
  }, 30000);

  test("say --list-voices delivers every id to a slow reader and ends quietly when the reader leaves (#1368)", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-stdout-epipe-more-");
    const enginePath = join(dir, "kesha-engine-listvoices");
    writeFileSync(
      enginePath,
      `#!${process.execPath}
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ backend: "fake", features: ["tts"] }))});
  process.exit(0);
}
if (args[0] === "say" && args[1] === "--list-voices") {
  await Bun.write(Bun.stdout, Array.from({ length: 100000 }, (_, i) => "voice-" + String(i).padStart(6, "0") + "\\n").join(""));
  process.exit(0);
}
process.exit(99);
`,
    );
    chmodSync(enginePath, 0o755);
    const env: Record<string, string> = { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath };
    const expected = Array.from({ length: 100000 }, (_, i) => `voice-${String(i).padStart(6, "0")}\n`).join("");

    const slow = await runCliPipedTo(["say", "--list-voices"], "(sleep 1; cat)", {
      env,
      sinkPath: join(dir, "slow.txt"),
    });
    expect(slow.stderr).toBe("");
    expect(slow.exitCode).toBe(0);
    expect(readFileSync(join(dir, "slow.txt"), "utf8")).toBe(expected);

    const voices = await runCliPipedTo(["say", "--list-voices"], "true", { env, sinkPath: join(dir, "voices.txt") });
    expect(voices.stderr).toBe("");
    expect(voices.exitCode).toBe(0);

    const unwritable = await runCliWithShellStdout(["say", "--list-voices"], "1</dev/null", env);
    expect(unwritable.exitCode).not.toBe(0);
    expect(unwritable.stderr).toContain("failed writing to stdout");
  }, 30000);

  test("a reader that stops reading ends support-bundle --output /dev/stdout quietly (#1368)", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-bundle-epipe-");
    const bundle = await runCliPipedTo(["support-bundle", "--output", "/dev/stdout"], "true", {
      env: isolatedEnv(dir),
      sinkPath: join(dir, "bundle.tar.gz"),
    });
    expect(bundle.stderr).toBe("");
    expect(bundle.exitCode).toBe(0);
  }, 30000);

  test("kesha record --live stops recording when its reader leaves, instead of holding the microphone (#1187)", async () => {
    if (process.platform === "win32") return;
    const dir = makeTempDir("kesha-cli-contract-record-reader-left-");
    const enginePath = join(dir, "kesha-engine");
    const finishedMarker = join(dir, "finished-naturally");
    // Ten transcript lines over three seconds; the marker means nobody stopped the engine.
    writeFileSync(
      enginePath,
      `#!/bin/sh
if [ "$1" = "describe" ]; then printf '%s\\n' '${describeJson({ features: ["record.live"] })}'; exit 0; fi
trap 'exit 143' TERM INT
i=0
while [ $i -lt 10 ]; do i=$((i+1)); echo "transcript line $i"; sleep 0.3; done
: > ${shellQuote(finishedMarker)}
exit 0
`,
    );
    chmodSync(enginePath, 0o755);
    const env: Record<string, string> = { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath };

    const run = await runCliPipedTo(["record", "--live"], "head -1", { env, sinkPath: join(dir, "first.txt") });

    expect(run.stderr).not.toContain("EPIPE");
    expect(run.exitCode).toBe(0);
    expect(readFileSync(join(dir, "first.txt"), "utf8")).toBe("transcript line 1\n");
    expect(existsSync(finishedMarker)).toBe(false);
  }, 30000);

  test("a stdout that fails for any other reason still fails loudly (#1001)", async () => {
    const dir = makeTempDir("kesha-cli-contract-stdout-ebadf-");
    const enginePath = createFakeEngine(dir);
    markFakeEngineInstalled(enginePath);
    const env: Record<string, string> = { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath };

    // fd 1 opened read-only: every write fails EBADF. Not a reader leaving, so the run has to
    // say what went wrong and exit non-zero rather than pretend the audio was delivered.
    const run = await runCliWithShellStdout(["say", "--voice", "en-am_michael", "тест потока"], "1</dev/null", env);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("error [E_INTERNAL]: failed writing to stdout: EBADF");
    expect(run.stderr).toContain("hint: free disk space or check what stdout is redirected to.");
    expect(run.stderr).not.toContain("at writeFast");
  }, 30000);

  describe("language flags", () => {
    /** Exploratory S1-3: quiet drops progress, not warnings. */
    test("--quiet keeps an Engine warning on stderr", async () => {
      const dir = makeTempDir("kesha-cli-contract-quiet-lang-warn-");
      const enginePath = createFakeEngine(dir);
      const mediaPath = join(dir, "workshop.mp4");
      writeFileSync(mediaPath, "fake media");

      const warning = '{"kind":"warn","code":"W_GENERIC","message":"Audio language detection failed: the audio is too short"}';
      const run = await runCli(["-q", mediaPath], {
        env: { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath, KESHA_FAKE_ASR_EVENT: warning },
      });
      expectContract(run, {
        exitCode: 0,
        stderrContains: ["Audio language detection failed: the audio is too short"],
        stderrNotContains: ["Transcribing", "Transcribed"],
      });
      expect(run.stdout).not.toBe("");
    });

    /**
     * Exploratory S11-2 and S11-4: without the text-lang sidecar, tinyld's top guess named `lang` at any
     * score, 0.2 included, and silence's audio prior (nn at 0.27) was published like a real detection.
     */
    test("weak text and audio guesses stay in their raw fields but do not name lang", async () => {
      const dir = makeTempDir("kesha-cli-contract-lang-floor-");
      const enginePath = createFakeEngine(dir);
      const mediaPath = join(dir, "workshop.mp4");
      writeFileSync(mediaPath, "fake media");
      const env = {
        ...isolatedEnv(dir),
        KESHA_ENGINE_BIN: enginePath,
        KESHA_FAKE_TEXT_LANG_UNSUPPORTED: "1",
        KESHA_FAKE_DETECT_LANG_CONFIDENCE: "0.267",
      };

      const run = await runCli(["--json", "--verbose", mediaPath], { env });
      expectContract(run, {
        exitCode: 0,
        stderrContains: [
          "Audio language: ru (confidence: 0.27, below the 0.5 floor, ignored for lang)",
          "Text language: ru (confidence: 0.20, below the 0.5 floor, ignored for lang)",
        ],
      });
      const [parsed] = JSON.parse(run.stdout);
      expect(parsed.audioLanguage).toEqual({ code: "ru", confidence: 0.267 });
      expect(parsed.textLanguage).toEqual({ code: "ru", confidence: 0.2, source: "tinyld" });
      expect(parsed.lang).toBe("");
    });

    /** Exploratory S11-4: confident audio is the fallback when the text guess was too weak. */
    test("confident audio names lang when tinyld could not, and without it lang is empty", async () => {
      const dir = makeTempDir("kesha-cli-contract-audio-fallback-");
      const enginePath = createFakeEngine(dir);
      const mediaPath = join(dir, "workshop.mp4");
      writeFileSync(mediaPath, "fake media");
      const env = { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath, KESHA_FAKE_TEXT_LANG_UNSUPPORTED: "1" };

      const heard = await runCli(["--json", "--verbose", mediaPath], { env });
      expectContract(heard, { exitCode: 0 });
      expect(JSON.parse(heard.stdout)[0].lang).toBe("ru");

      const run = await runCli(["--json", mediaPath], { env });
      expectContract(run, { exitCode: 0 });
      const [parsed] = JSON.parse(run.stdout);
      expect(parsed.lang).toBe("");
      expect(parsed.textLanguage).toEqual({ code: "ru", confidence: 0.2, source: "tinyld" });
    });
  });

  describe("--verbose", () => {
    /** Exploratory S1-2: `kesha --verbose a.ogg > t.txt` used to put three diagnostic lines above the transcript in the file. */
    test("diagnostics go to stderr and stdout carries the transcript alone", async () => {
      const dir = makeTempDir("kesha-cli-contract-verbose-channel-");
      const enginePath = createFakeEngine(dir);
      const mediaPath = join(dir, "workshop.mp4");
      writeFileSync(mediaPath, "fake media");

      const run = await runCli(["--verbose", mediaPath], {
        env: { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath },
      });
      expectContract(run, {
        exitCode: 0,
        stderrContains: ["Audio language: ru (confidence: 0.99)", "Text language: ru (confidence: 0.98)", "STT time: "],
        stdoutNotContains: ["language", "STT time", "---"],
      });
      expect(run.stdout.split("\n")).toHaveLength(1);
    });
  });

  describe("record under --quiet", () => {
    function recordingStub(dir: string, features: string[], body: string): string {
      const enginePath = join(dir, "kesha-engine");
      writeFileSync(
        enginePath,
        `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ features })}'\n  exit 0\nfi\nif [ "$1" = "record" ]; then\n${body}\n  exit 0\nfi\nexit 2\n`,
      );
      chmodSync(enginePath, 0o755);
      return enginePath;
    }

    /** Exploratory S3-F2: `kesha record -q --out f.wav` produced nothing on either channel, so a script had no success signal. */
    test("--out still confirms the recording on stderr", async () => {
      if (process.platform === "win32") return;
      const dir = makeTempDir("kesha-cli-contract-record-quiet-out-");
      const outPath = join(dir, "note.wav");
      const enginePath = recordingStub(
        dir,
        [],
        `  printf '%s\\n' '{"kind":"progress","message":"Listening (48000 Hz)... stop with Ctrl-C."}' >&2
  printf '%s\\n' '{"kind":"progress","message":"Recorded ${outPath} (48000 Hz, 1 channel, 95744 frames)"}' >&2`,
      );
      const run = await runCli(["record", "-q", "--out", outPath], {
        env: { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath },
      });
      expectContract(run, {
        exitCode: 0,
        stdoutEmpty: true,
        stderrContains: [`Recorded ${outPath} (48000 Hz, 1 channel, 95744 frames)`],
        stderrNotContains: ["Listening"],
      });
    });

    test("--live on silence still says no speech was detected", async () => {
      if (process.platform === "win32") return;
      const dir = makeTempDir("kesha-cli-contract-record-quiet-live-");
      const enginePath = recordingStub(
        dir,
        ["record.live"],
        `  printf '%s\\n' '{"kind":"progress","message":"Listening... 1s"}' >&2
  printf '%s\\n' '{"kind":"progress","message":"No speech detected."}' >&2`,
      );
      const run = await runCli(["record", "-q", "--live"], {
        env: { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath },
      });
      expectContract(run, {
        exitCode: 0,
        stdoutEmpty: true,
        stderrContains: ["No speech detected."],
        stderrNotContains: ["Listening"],
      });
    });
  });
});

type SweepStdout = "empty" | "json" | { exact: string };

interface SweepCase {
  name: string;
  args: (dir: string) => string[];
  env?: (dir: string) => Record<string, string>;
  exitCode: number;
  stderr?: string;
  stdout?: SweepStdout;
}

interface SweepEntry {
  errors: SweepCase[];
  progress: SweepCase[];
  unswept?: string;
}

function sweepEngineEnv(dir: string, extra: Record<string, string> = {}): Record<string, string> {
  const enginePath = createFakeEngine(dir);
  markFakeEngineInstalled(enginePath);
  return { ...isolatedEnv(dir), KESHA_ENGINE_BIN: enginePath, ...extra };
}

const FOREIGN_BACKEND = (() => {
  const host = engineTarget(process.platform, process.arch)?.backend;
  return host === undefined ? undefined : host === "coreml" ? "onnx" : "coreml";
})();

const INSTALLED = `Backend installed successfully (engine v${engineVersion}).`;

function extraArgument(args: (dir: string) => string[]): SweepCase {
  return { name: "an extra argument", args, exitCode: 2, stderr: "error [E_INVALID_ARG]: unexpected argument 'extra'" };
}

const STDOUT_PURITY_SWEEP: Record<string, SweepEntry> = {
  completions: {
    errors: [
      {
        name: "missing shell",
        args: () => ["completions"],
        exitCode: 2,
        stderr: "error [E_INVALID_ARG]: missing shell",
      },
      extraArgument(() => ["completions", "zsh", "extra"]),
    ],
    progress: [
      {
        name: "bash",
        args: () => ["completions", "bash"],
        exitCode: 0,
        stdout: { exact: readFileSync(join(DEFAULT_CWD, "completions", "kesha.bash"), "utf8").trim() },
      },
    ],
  },
  doctor: {
    errors: [extraArgument(() => ["doctor", "extra"])],
    progress: [
      {
        name: "--json without an engine",
        args: () => ["doctor", "--json"],
        env: (dir) => ({ ...isolatedEnv(dir), KESHA_ENGINE_BIN: join(dir, "absent-kesha-engine") }),
        exitCode: 0,
        stdout: "json",
      },
    ],
  },
  init: {
    errors: [
      extraArgument(() => ["init", "extra", "--plan"]),
      {
        name: "both backends",
        args: () => ["init", "--plan", "--coreml", "--onnx"],
        exitCode: 2,
        stderr: "error [E_INVALID_ARG]: Choose only one backend",
      },
      ...(FOREIGN_BACKEND === undefined
        ? []
        : [["--plan"], ["--plan", "--yes"]].map((flags) => ({
            name: `${flags.join(" ")} for a backend this platform lacks`,
            args: () => ["init", ...flags, `--${FOREIGN_BACKEND}`],
            env: (dir: string) => ({ ...isolatedEnv(dir), KESHA_ENGINE_BIN: "" }),
            exitCode: 2,
            stderr: `Requested backend "${FOREIGN_BACKEND}" is not available on this platform`,
          }))),
      {
        name: "--yes when the engine's model install fails",
        args: () => ["init", "--yes"],
        env: (dir) => sweepEngineEnv(dir, { KESHA_FAKE_FAIL_COMMAND: "install" }),
        exitCode: 1,
        stderr: "fake install failed",
      },
    ],
    progress: [
      {
        name: "--yes",
        args: () => ["init", "--yes"],
        env: (dir) => sweepEngineEnv(dir),
        exitCode: 0,
        stderr: "Installing models...",
        stdout: { exact: INSTALLED },
      },
    ],
  },
  install: {
    errors: [
      {
        name: "both backends",
        args: () => ["install", "--coreml", "--onnx"],
        exitCode: 2,
        stderr: "error [E_INVALID_ARG]: Choose only one backend",
      },
      {
        name: "an unknown TTS language",
        args: () => ["install", "--tts", "xx"],
        exitCode: 2,
        stderr: "Unsupported TTS language(s): xx",
      },
      {
        name: "the engine's model install fails",
        args: () => ["install", "--vad"],
        env: (dir) => sweepEngineEnv(dir, { KESHA_FAKE_FAIL_COMMAND: "install" }),
        exitCode: 1,
        stderr: "fake install failed",
      },
    ],
    progress: [
      {
        name: "a cached engine installing models",
        args: () => ["install", "--vad"],
        env: (dir) => sweepEngineEnv(dir),
        exitCode: 0,
        stderr: "Installing models...",
        stdout: { exact: INSTALLED },
      },
    ],
  },
  logs: {
    errors: [
      {
        name: "an unknown action",
        args: () => ["logs", "frobnicate"],
        exitCode: 2,
        stderr: "unknown logs action 'frobnicate'",
      },
      {
        name: "--json on a non-status action",
        args: () => ["logs", "enable", "--json"],
        exitCode: 2,
        stderr: "usage: kesha logs status --json",
      },
      extraArgument(() => ["logs", "path", "extra"]),
      extraArgument(() => ["logs", "mode", "on", "extra"]),
    ],
    progress: [{ name: "status --json", args: () => ["logs", "status", "--json"], exitCode: 0, stdout: "json" }],
  },
  manpage: {
    errors: [extraArgument(() => ["manpage", "extra"])],
    progress: [
      {
        name: "the page",
        args: () => ["manpage"],
        exitCode: 0,
        stdout: { exact: readFileSync(join(DEFAULT_CWD, "man", "kesha.1"), "utf8").trim() },
      },
    ],
  },
  mcp: {
    errors: [extraArgument(() => ["mcp", "extra"])],
    progress: [],
    unswept: "stdout is the JSON-RPC stream, covered by the mcp suites",
  },
  serve: {
    errors: [
      extraArgument(() => ["serve", "extra"]),
      { name: "a port that is not a number", args: () => ["serve", "--port", "http"], exitCode: 2, stderr: "error [E_INVALID_ARG]: --port must be" },
      { name: "a port above 65535", args: () => ["serve", "--port", "65536"], exitCode: 2, stderr: "error [E_INVALID_ARG]: --port must be" },
      {
        name: "a keep-alive that is not a duration",
        args: () => ["serve", "--keep-alive", "5x"],
        exitCode: 2,
        stderr: "error [E_INVALID_ARG]: --keep-alive 5x is not a duration",
      },
    ],
    progress: [],
    unswept: "it listens until stopped; its stderr lines are covered by tests/integration/serve.test.ts",
  },
  ps: {
    errors: [extraArgument(() => ["ps", "extra"])],
    progress: [{ name: "no server", args: () => ["ps"], exitCode: 0, stdout: { exact: NO_SERVER } }],
  },
  record: {
    errors: [
      { name: "no target", args: () => ["record"], exitCode: 2, stderr: "error [E_INVALID_ARG]: " },
      extraArgument((dir) => ["record", "extra", "--out", join(dir, "note.wav")]),
      {
        name: "the engine fails",
        args: (dir) => ["record", "--out", join(dir, "note.wav")],
        env: (dir) => sweepEngineEnv(dir, { KESHA_FAKE_FAIL_COMMAND: "record" }),
        exitCode: 1,
        stderr: "fake record failed",
      },
    ],
    progress: [
      {
        name: "--out",
        args: (dir) => ["record", "--out", join(dir, "note.wav")],
        env: (dir) => sweepEngineEnv(dir),
        exitCode: 0,
        stderr: "Recorded ",
        stdout: "empty",
      },
    ],
  },
  say: {
    errors: [
      { name: "no text", args: () => ["say"], exitCode: 2, stderr: "error [E_TEXT_EMPTY]: text is empty" },
      {
        name: "the engine fails",
        args: (dir) => ["say", "--voice", "en-am_michael", "--out", join(dir, "hello.wav"), "hello"],
        env: (dir) => sweepEngineEnv(dir, { KESHA_FAKE_FAIL_COMMAND: "say" }),
        exitCode: 1,
        stderr: "fake say failed",
      },
      {
        name: "two words reach the engine (#1379)",
        args: (dir) => ["say", "--voice", "en-am_michael", "--out", join(dir, "hello.wav"), "hello", "world"],
        env: (dir) => sweepEngineEnv(dir, { KESHA_FAKE_FAIL_COMMAND: "say" }),
        exitCode: 1,
        stderr: "fake say failed",
      },
    ],
    progress: [
      {
        name: "--out",
        args: (dir) => ["say", "--voice", "en-am_michael", "--out", join(dir, "hello.wav"), "hello"],
        env: (dir) => sweepEngineEnv(dir),
        exitCode: 0,
        stderr: "Synthesizing en-am_michael -> ",
        stdout: "empty",
      },
    ],
  },
  stats: {
    errors: [
      {
        name: "export without a format",
        args: () => ["stats", "export"],
        exitCode: 2,
        stderr: "usage: kesha stats export --format json|csv",
      },
      { name: "an unknown action", args: () => ["stats", "frobnicate"], exitCode: 2, stderr: "frobnicate" },
      extraArgument(() => ["stats", "status", "extra"]),
      extraArgument(() => ["stats", "retention", "30", "extra"]),
    ],
    progress: [
      {
        name: "export --format json",
        args: () => ["stats", "export", "--format", "json"],
        exitCode: 0,
        stdout: "json",
      },
    ],
  },
  status: {
    errors: [extraArgument(() => ["status", "extra"])],
    progress: [
      {
        name: "--json against a failing engine",
        args: () => ["status", "--json"],
        env: (dir) => sweepEngineEnv(dir, { KESHA_FAKE_FAIL_COMMAND: "describe" }),
        exitCode: 0,
        stdout: "json",
      },
    ],
  },
  stop: {
    errors: [extraArgument(() => ["stop", "extra"])],
    progress: [{ name: "no server", args: () => ["stop"], exitCode: 0, stdout: { exact: NO_SERVER } }],
  },
  "support-bundle": {
    errors: [
      {
        name: "an unwritable output",
        args: (dir) => ["support-bundle", "--output", join(dir, "missing", "deeper", "bundle.tar.gz")],
        env: (dir) => {
          writeFileSync(join(dir, "missing"), "a file where a directory should be");
          return isolatedEnv(dir);
        },
        exitCode: 2,
        stderr: "error [E_INVALID_ARG]",
      },
      extraArgument((dir) => ["support-bundle", "--output", join(dir, "bundle.tar.gz"), "extra"]),
    ],
    progress: [
      {
        name: "--output",
        args: (dir) => ["support-bundle", "--output", join(dir, "bundle.tar.gz")],
        exitCode: 0,
        stderr: "Created support bundle: ",
        stdout: "empty",
      },
    ],
  },
  uninstall: {
    errors: [
      {
        name: "no terminal and no --yes",
        args: () => ["uninstall"],
        env: (dir) => {
          writeFileSync(join(dir, "stats.sqlite"), "x");
          return isolatedEnv(dir);
        },
        exitCode: 2,
        stderr: "kesha uninstall --yes",
      },
      extraArgument(() => ["uninstall", "--yes", "extra"]),
    ],
    progress: [
      {
        name: "--yes",
        args: () => ["uninstall", "--yes"],
        env: (dir) => {
          writeFileSync(join(dir, "stats.sqlite"), "x");
          return isolatedEnv(dir);
        },
        exitCode: 0,
        stderr: "Removed 1 entry.",
        stdout: "empty",
      },
    ],
  },
};

async function runSweepCase(entry: SweepCase): Promise<void> {
  const dir = makeTempDir("kesha-cli-contract-stdout-sweep-");
  const env = entry.env ? entry.env(dir) : isolatedEnv(dir);
  const run = await runCli(entry.args(dir), { env, timeoutMs: DEFAULT_TIMEOUT_MS + 10_000 });
  const label = `${run.command} [${entry.name}]\nstdout=${run.stdout}\nstderr=${run.stderr}`;
  expect(run.exitCode, label).toBe(entry.exitCode);
  if (entry.stderr !== undefined) expect(run.stderr, label).toContain(entry.stderr);
  const stdout = entry.exitCode === 0 ? (entry.stdout ?? "empty") : "empty";
  if (stdout === "empty") expect(run.stdout, label).toBe("");
  else if (stdout === "json") expect(() => JSON.parse(run.stdout), label).not.toThrow();
  else expect(run.stdout, label).toBe(stdout.exact);
}

describe.concurrent("stdout purity sweep (#1282)", () => {
  test("the registry names subcommands to sweep, and every one of them has an entry", () => {
    expect(SUBCOMMAND_NAMES.length).toBeGreaterThan(0);
    expect(Object.keys(STDOUT_PURITY_SWEEP).sort()).toEqual([...SUBCOMMAND_NAMES].sort());
    const caseless = Object.entries(STDOUT_PURITY_SWEEP)
      .filter(([, entry]) => entry.errors.length + entry.progress.length === 0 && !entry.unswept)
      .map(([name]) => name);
    expect(caseless, "give each an error or progress case, or an unswept reason").toEqual([]);
  });

  for (const name of SUBCOMMAND_NAMES) {
    test(`kesha ${name}: errors leave stdout empty, progress stays on stderr`, async () => {
      const entry = STDOUT_PURITY_SWEEP[name];
      if (!entry) throw new Error(`add kesha ${name} to STDOUT_PURITY_SWEEP with its error and progress paths`);
      const unknownOption: SweepCase = {
        name: "an unknown option",
        args: () => [name, "--stdout-purity-bogus"],
        exitCode: 2,
        stderr: "error [E_INVALID_ARG]: unknown option --stdout-purity-bogus",
      };
      await Promise.all([unknownOption, ...entry.errors, ...entry.progress].map(runSweepCase));
    });
  }
});

describe.concurrent("FORCE_COLOR=0 (#1815)", () => {
  test.each(["0", "false"])("FORCE_COLOR=%s leaves stderr and status without escape codes", async (value) => {
    const env = { ...isolatedEnv(), KESHA_ENGINE_BIN: "", FORCE_COLOR: value, CI: "", NO_COLOR: "" };
    const failed = await runCli(["no-such-file.wav"], { env, stripAnsi: false });
    const status = await runCli(["status"], { env, stripAnsi: false });

    expect(failed.stderr).toContain("no-such-file.wav");
    expect(failed.stderr).not.toContain("\x1b[");
    expect(status.stdout).toContain("not installed");
    expect(status.stdout).not.toContain("\x1b[");
  });
});
