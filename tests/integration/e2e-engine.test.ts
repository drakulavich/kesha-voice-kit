import { describe, test, expect } from "bun:test";
import { join, resolve } from "node:path";
import { engineGate } from "../helpers/model-gate";
import { getEngineBinPath } from "../../src/engine";
import { parseDescribe } from "../../src/engine/describe";
import { describeDocument, withoutRemovedFlags } from "../helpers/fake-engine";

const CWD = `${import.meta.dir}/../..`;
const FIXTURE_RU = "tests/fixtures/benchmark/09-ptitsy-kak-dinozavry.ogg";
const FIXTURE_EN = "tests/fixtures/benchmark-en/01-check-email.ogg";

// Presence is not usability: the #796 stub existed, ran, and failed all 19 of these (#801).
const engineGateResult = await engineGate();
const engineInstalled = engineGateResult.installed;
if (engineGateResult.requiredFailure) {
  test("this lane must ship a functional engine (#741)", () => {
    throw new Error(engineGateResult.requiredFailure!);
  });
}

async function runCli(args: string[]): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const proc = Bun.spawn([process.execPath, "run", "src/cli-entry.ts", ...args], {
    env: process.env,
    stdout: "pipe",
    stderr: "pipe",
    cwd: CWD,
  });

  const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);

  return { stdout: stdout.trim(), stderr: stderr.trim(), exitCode };
}

test.skipIf(!engineInstalled)("a CLI run from this suite keeps its log and Stats DB in the harness home (#1582)", async () => {
  const { stdout, exitCode } = await runCli(["status", "--json"]);
  expect(exitCode).toBe(0);
  const { paths } = JSON.parse(stdout);
  expect({ logs: paths.logs.path, stats: paths.stats.path }).toEqual({
    logs: join(resolve(process.env.KESHA_HOME!), "logs"),
    stats: join(resolve(process.env.KESHA_HOME!), "stats.sqlite"),
  });
});

async function runEngine(
  args: string[],
  opts: {
    timeoutMs?: number;
    timeoutMessage?: string;
  } = {},
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const binPath = getEngineBinPath();
  const proc = Bun.spawn([binPath, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  });
  let timedOut = false;
  const timeout =
    opts.timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          timedOut = true;
          Bun.spawnSync(["/usr/bin/pkill", "-TERM", "-P", String(proc.pid)]);
          proc.kill();
        }, opts.timeoutMs);

  const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (timeout !== undefined) clearTimeout(timeout);

  return {
    stdout: stdout.trim(),
    stderr: timedOut ? (opts.timeoutMessage ?? "engine command timed out") : stderr.trim(),
    exitCode,
  };
}

describe.skipIf(!engineInstalled)("e2e-engine", () => {
  test("engine describe returns valid JSON", async () => {
    const { stdout, exitCode } = await runEngine(["describe"]);
    expect(exitCode).toBe(0);
    const caps = JSON.parse(stdout);
    expect(caps.protocolVersion).toBe(4);
    expect(typeof caps.commands).toBe("object");
    // Exactly one backend is compiled in; "some string" would accept a build that named none.
    expect(["coreml", "onnx"]).toContain(caps.backend);
    expect(caps.features).toContain("transcribe");
    expect(caps.features).toContain("detect-lang");
  });

  // The only live anchor for the TS mirror of gate_rows(): the unit pins are pacts nightly re-records only from a published release.
  test("describe is the fake engine's template for its own backend, profile and features", async () => {
    const { stdout, exitCode } = await runEngine(["describe"]);
    expect(exitCode).toBe(0);
    const live = parseDescribe(JSON.parse(stdout));
    expect(live).not.toBeNull();
    expect(describeDocument({ backend: live!.backend, profile: live!.profile, features: live!.features, tts: live!.tts, asr: live!.asr })).toEqual(
      withoutRemovedFlags(live!),
    );
  });

  test("engine transcribes Russian audio", async () => {
    const { stdout, exitCode } = await runEngine(["transcribe", FIXTURE_RU]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("динозавры");
  }, 60_000);

  test("--itn keeps the words of an English transcript (#710)", async () => {
    const plain = await runEngine(["transcribe", FIXTURE_EN]);
    const itn = await runEngine(["transcribe", FIXTURE_EN, "--itn"]);
    expect(plain.exitCode).toBe(0);
    expect(itn.exitCode).toBe(0);
    expect(plain.stdout.toLowerCase()).toContain("email");
    expect(itn.stdout.toLowerCase()).toContain("email");
  }, 120_000);

  test("--itn leaves Russian transcripts unchanged (#710)", async () => {
    const plain = await runEngine(["transcribe", FIXTURE_RU]);
    const itn = await runEngine(["transcribe", FIXTURE_RU, "--itn"]);
    expect(plain.exitCode).toBe(0);
    expect(itn.exitCode).toBe(0);
    expect(itn.stdout).toBe(plain.stdout);
  }, 120_000);

  test("engine detect-lang identifies Russian", async () => {
    const { stdout, exitCode } = await runEngine(["detect-lang", FIXTURE_RU]);
    expect(exitCode).toBe(0);
    const result = JSON.parse(stdout);
    expect(result.code).toBe("ru");
    expect(result.confidence).toBeGreaterThan(0);
  }, 60_000);

  // NLLanguageRecognizer cold-start can exceed Bun's 5s default on CI.
  test("engine detect-text-lang identifies Russian text", async () => {
    const { stdout, exitCode } = await runEngine(["detect-text-lang", "Привет мир как дела"]);
    expect(exitCode).toBe(0);
    const result = JSON.parse(stdout);
    expect(result.code).toBe("ru");
    expect(result.confidence).toBeGreaterThan(0.5);
  }, 60_000);

  test("engine detect-text-lang identifies English text", async () => {
    const { stdout, exitCode } = await runEngine(["detect-text-lang", "Hello world how are you doing today"]);
    expect(exitCode).toBe(0);
    const result = JSON.parse(stdout);
    expect(result.code).toBe("en");
  }, 60_000);
});

describe.skipIf(!engineInstalled)("e2e-transcribe", () => {
  test("kesha transcribes Russian audio to stdout", async () => {
    const { stdout, exitCode } = await runCli([FIXTURE_RU]);
    expect(exitCode).toBe(0);
    expect(stdout.length).toBeGreaterThan(10);
  }, 60_000);

  test("kesha --json returns valid JSON with lang field", async () => {
    const { stdout, exitCode } = await runCli(["--json", FIXTURE_RU]);
    expect(exitCode).toBe(0);
    const parsed = JSON.parse(stdout);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed[0].text).toContain("динозавры");
    expect(parsed[0].lang).toBe("ru");
    expect(parsed[0].textLanguage.code).toBe("ru");
    expect(parsed[0].textLanguage.confidence).toBeGreaterThan(0.5);
    expect(parsed[0].textLanguage.confidence).toBeLessThanOrEqual(1);
  }, 60_000);

  test("kesha --verbose shows language info on stderr and leaves stdout to the transcript", async () => {
    const { stdout, stderr, exitCode } = await runCli(["--verbose", FIXTURE_RU]);
    expect(exitCode).toBe(0);
    expect(stderr).toContain("Text language:");
    expect(stdout).not.toContain("Text language:");
  }, 60_000);

  test("kesha --lang en warns on Russian audio", async () => {
    const { stdout, stderr, exitCode } = await runCli(["--lang", "en", FIXTURE_RU]);
    expect(exitCode).toBe(0);
    expect(stderr).toContain("expected language");
    // The warning must not suppress the transcript, which a length check never showed.
    expect(stdout).toContain("динозавры");
  }, 60_000);

  test("kesha transcribes English audio", async () => {
    const { stdout, exitCode } = await runCli([FIXTURE_EN]);
    expect(exitCode).toBe(0);
    expect(stdout.toLowerCase()).toContain("email");
  }, 60_000);

  test("kesha transcribes multiple files", async () => {
    const { stdout, exitCode } = await runCli([FIXTURE_RU, FIXTURE_EN]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("===");
  }, 120_000);

  test("--format transcript appends a lang+confidence footer", async () => {
    const { stdout, exitCode } = await runCli(["--format", "transcript", FIXTURE_RU]);
    expect(exitCode).toBe(0);
    expect(stdout).toMatch(/\[lang: [a-z]{2}, confidence: \d+\.\d+\]/);
  }, 60_000);

  test("partial failure: one valid + one missing → exit 1 with a single result", async () => {
    const { stdout, exitCode } = await runCli(["--json", FIXTURE_RU, "nonexistent.wav"]);
    expect(exitCode).toBe(1);
    const parsed = JSON.parse(stdout);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].file).toBe(FIXTURE_RU);
    expect(parsed[0].text).toContain("динозавры");
  }, 60_000);

  test("--toon output decodes to the same shape as --json (#138)", async () => {
    const { decode: decodeToon } = await import("@toon-format/toon");
    const [jsonRun, toonRun] = await Promise.all([runCli(["--json", FIXTURE_RU]), runCli(["--toon", FIXTURE_RU])]);
    expect(jsonRun.exitCode).toBe(0);
    expect(toonRun.exitCode).toBe(0);
    const fromJson = JSON.parse(jsonRun.stdout);
    const fromToon = decodeToon(toonRun.stdout);
    // Deterministic fixture → decoded arrays must match exactly; sttTimeMs varies so strip it.
    const stripTiming = (arr: unknown[]) =>
      arr.map((r) => {
        const { sttTimeMs: _, ...rest } = r as Record<string, unknown>;
        return rest;
      });
    expect(stripTiming(fromToon as unknown[])).toEqual(stripTiming(fromJson));
  }, 120_000);
});

describe.skipIf(!engineInstalled)("e2e-lang-detection", () => {
  test("--json audioLanguage is present for Russian audio", async () => {
    const { stdout, exitCode } = await runCli(["--json", FIXTURE_RU]);
    expect(exitCode).toBe(0);
    const parsed = JSON.parse(stdout);
    // Guarding the body on `if (audioLanguage)` made the named contract a silent pass.
    expect(parsed[0].audioLanguage.code).toBe("ru");
    expect(parsed[0].audioLanguage.confidence).toBeGreaterThan(0);
    expect(parsed[0].audioLanguage.confidence).toBeLessThanOrEqual(1);
  }, 60_000);

  test("--verbose shows audio language when detected", async () => {
    const { stderr, exitCode } = await runCli(["--verbose", FIXTURE_RU]);
    expect(exitCode).toBe(0);
    expect(stderr).toContain("Audio language:");
  }, 60_000);
});
