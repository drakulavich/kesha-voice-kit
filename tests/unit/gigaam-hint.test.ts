import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { SIDECARS } from "../../src/engine-install";
import { isDarwinArm64 } from "../../src/engine-targets";
import { engineVersion } from "../../src/package-info";
import { describeJson } from "../helpers/fake-engine";
import { runInPty } from "../helpers/pty";
import { REPO_ROOT } from "../helpers/repo";
import { tempDir } from "../helpers/temp-dir";
import { writeExecutable } from "../helpers/executable";

const HINT =
  "If you only speak GigaAM's languages (Russian and 11 more), set KESHA_ASR=gigaam to skip language detection; " +
  "speech in other languages then comes out unreliable.";
const KESHA = [process.execPath, "--preload", join(REPO_ROOT, "tests/helpers/no-network.ts"), join(REPO_ROOT, "bin/kesha.js")];

/** A home with a cached Engine of the pinned version that logs its `install` calls, and a signed-out `gh`, so the star prompt prints. */
function stageHome(installExit = 0, coreml = isDarwinArm64()) {
  const home = tempDir("kesha-gigaam-hint-");
  const bin = join(home, "bin");
  const engine = join(bin, "kesha-engine");
  const installs = join(home, "installs.log");
  mkdirSync(bin);
  const executables: Record<string, string> = {
    "kesha-engine":
      `case "$1" in\n` +
      `  describe) printf '%s\\n' '${describeJson({ backend: coreml ? "coreml" : "onnx", features: ["tts", "models", ...(coreml ? ["transcribe.cohere"] : [])] })}' ;;\n` +
      `  models) printf '%s\\n' '{"components":{}}' ;;\n` +
      `  install) echo "$*" >> "${installs}"; exit ${installExit} ;;\n` +
      `esac`,
    gh: "exit 1",
  };
  for (const spec of SIDECARS) executables[spec.fileBasename] = "exit 0";
  for (const [name, body] of Object.entries(executables)) {
    writeExecutable(join(bin, name), `#!/bin/sh\n${body}\n`);
  }
  writeFileSync(`${engine}.version`, `${engineVersion}\n`);
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: home,
    KESHA_HOME: home,
    KESHA_CACHE_DIR: join(home, "cache"),
    KESHA_ENGINE_BIN: engine,
    KESHA_ASR: undefined,
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    NO_COLOR: "1",
  };
  return { env, coreml, installs: () => (existsSync(installs) ? readFileSync(installs, "utf8").trim().split("\n") : []) };
}

function install(home: ReturnType<typeof stageHome>, args: string[]) {
  const proc = Bun.spawnSync([...KESHA, "install", ...args], { cwd: REPO_ROOT, env: home.env, stdout: "pipe", stderr: "pipe" });
  return { exitCode: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

describe("kesha install says how to skip language detection (#1848)", () => {
  test("--gigaam ends stderr with the line, after the star prompt", () => {
    const home = stageHome();
    const run = install(home, ["--gigaam"]);
    expect(run.exitCode).toBe(0);
    expect(home.installs()).toEqual(["install --gigaam"]);
    expect(run.stderr).toContain("consider starring the repo");
    expect(run.stderr.trimEnd().split("\n").at(-1)).toBe(HINT);
    expect(run.stdout).not.toContain("KESHA_ASR");
  });

  for (const args of [[], ["--vad"], ["--gigaam", "--plan"], ["--gigaam", "--quiet"]]) {
    test(`\`${["kesha install", ...args].join(" ")}\` does not name KESHA_ASR`, () => {
      const run = install(stageHome(), args);
      expect(run.exitCode).toBe(0);
      expect(run.stdout + run.stderr).not.toContain("KESHA_ASR");
    });
  }

  test("a GigaAM install that fails prints only its error", () => {
    const home = stageHome(1);
    const run = install(home, ["--gigaam"]);
    expect(run.exitCode).not.toBe(0);
    expect(home.installs()).toEqual(["install --gigaam"]);
    expect(run.stdout + run.stderr).not.toContain("KESHA_ASR");
  });
});

describe("kesha init offers GigaAM (#1848)", () => {
  const QUESTION = "Install GigaAM for speech in Russian and 11 more languages? (~804MB, ~786MB on a Mac; installs VAD as well)";

  /** Keeps the voice picker as it opens, answers No to VAD, GigaAM with `gigaam` and, where it is asked, Cohere with `cohere`. */
  async function init(home: ReturnType<typeof stageHome>, gigaam: string, cohere = "\r"): Promise<string> {
    const run = runInPty([...KESHA, "init"], home.env);
    await run.waitFor("Select TTS languages");
    run.write("\r");
    await run.waitFor("Install VAD for long");
    run.write("n");
    await run.waitFor(QUESTION);
    run.write(gigaam);
    if (home.coreml) {
      await run.waitFor("Install Cohere for speech");
      run.write(cohere);
    }
    await run.waitFor("` now?");
    run.write("y");
    expect(await run.exited()).toBe(0);
    return run.output();
  }

  test("Yes installs it and prints the line before the closing commands", async () => {
    const home = stageHome();
    const output = await init(home, "y");
    expect(output).toContain("  - GigaAM: ");
    expect(output).toContain("Run: kesha install --tts en --gigaam");
    expect(home.installs()).toEqual(["install --tts en --gigaam"]);
    expect(output.split(HINT)).toHaveLength(2);
    expect(output.indexOf(HINT)).toBeLessThan(output.indexOf("Kesha is ready. Try:"));
  }, 60_000);

  test("Enter keeps the default, No, and nothing names KESHA_ASR", async () => {
    const home = stageHome();
    const output = await init(home, "\r");
    expect(home.installs()).toEqual(["install --tts en"]);
    expect(output).toContain("Kesha is ready. Try:");
    expect(output).not.toContain("KESHA_ASR");
  }, 60_000);

  test("an ONNX engine, which on a Mac is the Nix build, is never offered Cohere", async () => {
    const home = stageHome(0, false);
    expect(await init(home, "n")).not.toContain("Cohere");
    expect(home.installs()).toEqual(["install --tts en"]);
  }, 60_000);

  test("with no engine yet, the overview names Cohere only on an Apple Silicon Mac", () => {
    const home = stageHome();
    const env = { ...home.env, KESHA_ENGINE_BIN: undefined };
    const run = Bun.spawnSync([...KESHA, "init", "--plan"], { cwd: REPO_ROOT, env, stdout: "pipe", stderr: "pipe" });
    expect(run.exitCode).toBe(0);
    expect((run.stdout.toString() + run.stderr.toString()).includes("  - Cohere: ")).toBe(isDarwinArm64());
  });

  test.skipIf(!isDarwinArm64())(
    "Yes to Cohere, which only an Apple Silicon Mac is asked about, installs it",
    async () => {
      const home = stageHome();
      const output = await init(home, "n", "y");
      expect(output).toContain("Run: kesha install --tts en --cohere");
      expect(home.installs()).toEqual(["install --tts en --cohere"]);
    },
    60_000,
  );
});
