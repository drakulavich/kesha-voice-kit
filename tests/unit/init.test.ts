import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describeJson } from "../helpers/fake-engine";
import { writeExecutable } from "../helpers/executable";
import { tempDir } from "../helpers/temp-dir";
import { downloadedAssetNames, isDarwinArm64 } from "../../src/engine-targets";
import { engineVersion } from "../../src/package-info";
import { initCommand, initInstallArgs, promptInitSelection, renderInitOverview, resolveInitSelection, type InitCommandArgs } from "../../src/cli";

function initArgs(overrides: Partial<InitCommandArgs> = {}): InitCommandArgs {
  return {
    coreml: false,
    onnx: false,
    "no-cache": false,
    noCache: false,
    no_cache: false,
    tts: false,
    vad: false,
    plan: false,
    yes: false,
    ...overrides,
  };
}

describe("init onboarding", () => {
  test("defaults to base install only", () => {
    const selection = resolveInitSelection(initArgs(), undefined);
    expect(selection).toEqual({
      noCache: false,
      backend: undefined,
      ttsLangs: [],
      vad: false,
    });
    expect(initInstallArgs(selection)).toEqual(["kesha", "install"]);
  });

  test("preselected feature flags map to install flags", () => {
    const selection = resolveInitSelection(initArgs({ "no-cache": true, tts: true, vad: true }), "coreml");
    expect(initInstallArgs(selection)).toEqual(["kesha", "install", "--no-cache", "--coreml", "--tts", "en", "--vad"]);
  });

  test("multiple tts languages emit positional codes after --tts", () => {
    expect(
      initInstallArgs({
        noCache: false,
        backend: undefined,
        ttsLangs: ["en", "ru"],
        vad: false,
      }),
    ).toEqual(["kesha", "install", "--tts", "en", "ru"]);
  });

  test("off Apple Silicon the interactive setup asks about TTS, VAD and GigaAM, and nothing else", async () => {
    const prompts: string[] = [];
    const ttsPreselects: string[][] = [];
    const selection = await promptInitSelection(
      initArgs(),
      async (message, initialValue) => {
        prompts.push(message);
        return initialValue;
      },
      undefined,
      false,
      async (preselect) => {
        ttsPreselects.push(preselect);
        return [];
      },
      false,
    );

    expect(initInstallArgs(selection)).toEqual(["kesha", "install"]);
    expect(prompts).toEqual([
      "Install VAD for long or silence-heavy audio?",
      "Install GigaAM for speech in Russian and 11 more languages? (~804MB, ~786MB on a Mac; installs VAD as well)",
    ]);
    expect(ttsPreselects).toEqual([["en"]]);
  });

  test.each([
    [true, ["kesha", "install", "--cohere"]],
    [false, ["kesha", "install"]],
  ])("on Apple Silicon the setup also asks about Cohere, No by default, and answering %p decides the install", async (answer, args) => {
    const initialValues: boolean[] = [];
    const selection = await promptInitSelection(
      initArgs(),
      async (message, initialValue) => {
        if (message !== "Install Cohere for speech in Arabic, Chinese, Japanese, Korean and Vietnamese? (~530MB)") return initialValue;
        initialValues.push(initialValue);
        return answer;
      },
      undefined,
      false,
      async () => [],
      true,
    );

    expect(initialValues).toEqual([false]);
    expect(initInstallArgs(selection)).toEqual(args);
  });

  test("without being told, the setup asks about Cohere only on an Apple Silicon Mac", async () => {
    const prompts: string[] = [];
    const ask = async (message: string) => {
      prompts.push(message);
      return false;
    };
    await promptInitSelection(initArgs(), ask, undefined, false, async () => []);
    expect(prompts.some((message) => message.includes("Cohere"))).toBe(isDarwinArm64());
  });

  test("interactive TTS multiselect result flows into the selection", async () => {
    const savedError = console.error;
    console.error = () => {};
    try {
      const selection = await promptInitSelection(
        initArgs({ tts: true }),
        async (_message, initialValue) => initialValue,
        undefined,
        false,
        async () => ["en", "ru"],
      );
      expect(selection.ttsLangs).toEqual(["en", "ru"]);
      expect(initInstallArgs(selection)).toEqual(["kesha", "install", "--tts", "en", "ru"]);
    } finally {
      console.error = savedError;
    }
  });

  test("preselect flags arrive as the confirm prompt's initial value", async () => {
    const initialValues: boolean[] = [];
    const selection = await promptInitSelection(
      initArgs({ vad: true }),
      async (_message, initialValue) => {
        initialValues.push(initialValue);
        return initialValue;
      },
      undefined,
      false,
      async () => [],
      false,
    );

    expect(initialValues).toEqual([true, false]);
    expect(selection.vad).toBe(true);
  });

  test("init drives every prompt through @clack/prompts", async () => {
    // #677: a node:readline interface sharing stdin with clack deadlocks after clack closes.
    const source = await Bun.file(new URL("../../src/cli/init.ts", import.meta.url)).text();
    const imported = [...source.matchAll(/^import .*?from "(.+?)";$/gm)].map((m) => m[1] ?? "");

    expect(imported).toContain("@clack/prompts");
    expect(imported.filter((m) => m.startsWith("node:readline"))).toEqual([]);
  });

  test("overview explains base install and optional features", () => {
    const overview = renderInitOverview();
    expect(overview).toContain("The base install downloads the engine");
    expect(overview).toContain("Text-to-speech");
    expect(overview).toContain("VAD");
    expect(overview).toContain("GigaAM");
    expect(overview).toContain("Nothing downloads until you confirm");
  });

  test("the overview names Cohere only where it can be installed", () => {
    expect(renderInitOverview(true)).toContain("  - Cohere: transcribes speech in Arabic, Chinese, Japanese, Korean and Vietnamese (~530MB).\n");
    expect(renderInitOverview(false)).not.toContain("Cohere");
    expect(renderInitOverview().includes("Cohere")).toBe(isDarwinArm64());
  });
});

describe("init cancelled at a prompt (Exploratory S4-F1)", () => {
  /** Runs one real clack prompt in its own process, so the exit code Ctrl-C produces is the one a shell sees. */
  async function cancelAtPrompt(which: "confirm" | "tts", { dir = tempDir("kesha-init-cancel-"), engineBin = join(dir, "no-engine"), pins = {} } = {}) {
    const script = join(dir, "prompt.ts");
    writeFileSync(
      script,
      `import { promptConfirm, promptTtsLangs } from ${JSON.stringify(join(import.meta.dir, "../../src/cli/init.ts"))};\n` +
        `import { engineChecksums } from ${JSON.stringify(join(import.meta.dir, "../../src/engine-install.ts"))};\n` +
        `Object.assign(engineChecksums, ${JSON.stringify(pins)});\n` +
        `const answer = ${which === "tts" ? "await promptTtsLangs([])" : 'await promptConfirm("Install VAD?", true)'};\n` +
        `console.log("answered " + JSON.stringify(answer));\n`,
    );
    const proc = Bun.spawn([process.execPath, script], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, HOME: dir, KESHA_HOME: dir, KESHA_CACHE_DIR: join(dir, "cache"), KESHA_LOG_DIR: join(dir, "logs"), KESHA_ENGINE_BIN: engineBin },
    });
    void proc.stdin.write("\x03");
    void proc.stdin.flush();
    const [exitCode, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { exitCode, output: stdout + stderr };
  }

  for (const which of ["confirm", "tts"] as const) {
    test(`Ctrl-C at the ${which} prompt exits 130 after "Init cancelled.", so \`kesha init && …\` stops`, async () => {
      const { exitCode, output } = await cancelAtPrompt(which);
      expect(output).toContain("Init cancelled.");
      expect(output).not.toContain("answered");
      expect(exitCode).toBe(130);
    }, 20_000);
  }

  const PINNED = { pins: { version: engineVersion, sha256: Object.fromEntries(downloadedAssetNames().map((name) => [name, "a".repeat(64)])) } };
  const PICKERS: [name: string, pins: object, ownBuild: boolean, asked: boolean][] = [
    ["does not run an altered Engine of the pinned version, and offers the platform's languages", PINNED, false, false],
    ["offers the languages of the Engine KESHA_ENGINE_BIN names", PINNED, true, true],
    ["offers the languages of the installed Engine in a source checkout, which pins none", {}, false, true],
  ];

  for (const [name, pins, ownBuild, asked] of PICKERS) {
    // The default path ends in .exe on Windows, where the recording script is no program.
    test.skipIf(process.platform === "win32")(
      `the language picker ${name} (#2022)`,
      async () => {
        const dir = tempDir("kesha-init-picker-");
        const binPath = join(dir, "cache", "engine", "bin", "kesha-engine");
        const runs = join(dir, "runs");
        const tts = { languages: [{ code: "es", engines: ["kokoro"] }] };
        mkdirSync(dirname(binPath), { recursive: true });
        writeFileSync(runs, "");
        writeExecutable(binPath, `#!/bin/sh\necho "$*" >> '${runs}'\nprintf '%s\\n' '${describeJson({ backend: "onnx", features: ["tts"], tts })}'\n`);
        writeFileSync(`${binPath}.version`, `${engineVersion}\n`);

        const { output } = await cancelAtPrompt("tts", { dir, engineBin: ownBuild ? binPath : "", pins });

        expect(readFileSync(runs, "utf8")).toBe(asked ? "describe\n" : "");
        expect(output).toContain("Spanish (Kokoro)");
        expect(output.includes("Russian (GigaEdge)")).toBe(!asked);
      },
      20_000,
    );
  }
});

describe("init with a terminal on stdin but stdout piped (#1373)", () => {
  test("refuses with E_INVALID_ARG, exit 2, prints nothing on stdout and downloads nothing", async () => {
    const cacheDir = join(tempDir("kesha-init-no-tty-"), "cache");
    const saved = {
      stdinIsTTY: process.stdin.isTTY,
      stdoutIsTTY: process.stdout.isTTY,
      exit: process.exit,
      exitCode: process.exitCode,
      stderrWrite: process.stderr.write,
      consoleLog: console.log,
      cacheDir: process.env.KESHA_CACHE_DIR,
    };
    let stderr = "";
    let stdout = "";
    let exitCode: number | string | undefined;
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });
    process.stderr.write = (chunk: unknown) => {
      stderr += String(chunk);
      return true;
    };
    console.log = (...parts: unknown[]) => {
      stdout += `${parts.join(" ")}\n`;
    };
    process.exit = (code?: number) => {
      throw new Error(`process.exit(${code})`);
    };
    process.env.KESHA_CACHE_DIR = cacheDir;
    process.exitCode = 0;
    try {
      await initCommand.run?.({ args: initArgs(), rawArgs: [] } as never);
      exitCode = process.exitCode;
    } finally {
      Object.defineProperty(process.stdin, "isTTY", { value: saved.stdinIsTTY, configurable: true });
      Object.defineProperty(process.stdout, "isTTY", { value: saved.stdoutIsTTY, configurable: true });
      process.stderr.write = saved.stderrWrite;
      console.log = saved.consoleLog;
      process.exit = saved.exit;
      process.exitCode = saved.exitCode ?? 0;
      if (saved.cacheDir === undefined) delete process.env.KESHA_CACHE_DIR;
      else process.env.KESHA_CACHE_DIR = saved.cacheDir;
    }

    expect(exitCode).toBe(2);
    expect(stderr).toContain("error [E_INVALID_ARG]: kesha init is interactive and needs a terminal");
    expect(stdout).toBe("");
    expect(existsSync(cacheDir)).toBe(false);
  });
});
