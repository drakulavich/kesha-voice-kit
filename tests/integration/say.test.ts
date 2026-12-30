import { describe, it, expect } from "bun:test";
import { spawn } from "bun";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { describeJson } from "../helpers/fake-engine";
import { tempDir } from "../helpers/temp-dir";

const CLI_PATH = new URL("../../bin/kesha.js", import.meta.url).pathname;

async function createFakeEngine(dir: string): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const enginePath = `${dir}/kesha-engine`;
  await Bun.write(
    enginePath,
    `#!/usr/bin/env bun
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ features: ["tts"] }))});
  process.exit(0);
}
if (args[0] !== "say") {
  console.error("unexpected args: " + args.join(" "));
  process.exit(2);
}
const out = args.find((a) => a.startsWith("--out="))?.slice(6);
await new Response(Bun.stdin.stream()).text();
if (args.join(" ").includes("--voice auto")) console.error(JSON.stringify({ kind: "voice", voice: "ru-giga-m01" }));
if (out !== undefined) {
  await Bun.write(out, new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0]));
} else {
  process.stdout.write(new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0]));
}
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

/** Warns on `--no-expand-abbrev` the way the real engine does, so the test sees whether the flag arrived. */
async function createAbbrevWarningEngine(dir: string): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const enginePath = `${dir}/kesha-engine`;
  await Bun.write(
    enginePath,
    `#!/usr/bin/env bun
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ features: ["tts", "tts.en_acronym_expansion"] }))});
  process.exit(0);
}
await new Response(Bun.stdin.stream()).text();
if (args.includes("--no-expand-abbrev")) {
  process.stderr.write(JSON.stringify({
    kind: "warn",
    code: "W_GENERIC",
    message: "warning: --no-expand-abbrev has no effect with FluidAudio Kokoro voices",
  }) + "\\n");
}
await Bun.write(args.find((a) => a.startsWith("--out="))!.slice(6), new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0]));
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

async function createRecordingEngine(dir: string): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const enginePath = `${dir}/kesha-engine`;
  await Bun.write(
    enginePath,
    `#!/usr/bin/env bun
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ features: ["tts"] }))});
  process.exit(0);
}
await Bun.write(${JSON.stringify(dir)} + "/spoken.txt", await new Response(Bun.stdin.stream()).text());
await Bun.write(args.find((a) => a.startsWith("--out="))!.slice(6), new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0]));
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

async function spokenText(sayArgs: (dir: string) => string[]): Promise<string> {
  const dir = tempDir("kesha-recording-engine-");
  const enginePath = await createRecordingEngine(dir);
  const proc = spawn(["bun", CLI_PATH, "say", ...sayArgs(dir)], {
    env: { ...process.env, KESHA_CACHE_DIR: dir, KESHA_ENGINE_BIN: enginePath, HOME: dir },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(await proc.exited).toBe(0);
  return readFileSync(`${dir}/spoken.txt`, "utf8");
}

/** Exits 0 without writing audio anywhere, the engine defect #1473 S3-10 describes. */
async function createMuteEngine(dir: string): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const enginePath = `${dir}/kesha-engine`;
  await Bun.write(
    enginePath,
    `#!/usr/bin/env bun
if (Bun.argv[2] === "describe") {
  console.log(${JSON.stringify(describeJson({ features: ["tts"] }))});
  process.exit(0);
}
await new Response(Bun.stdin.stream()).text();
const out = Bun.argv.find((a) => a.startsWith("--out="))?.slice(6);
if (out !== undefined && process.env.KESHA_TEST_EMPTY_OUT) await Bun.write(out, "");
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

async function createFailingEngine(dir: string): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const enginePath = `${dir}/kesha-engine-fail-on-use`;
  await Bun.write(
    enginePath,
    `#!/usr/bin/env bun
console.error("fake engine should not have been invoked: " + JSON.stringify(Bun.argv.slice(2)));
process.exit(99);
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

async function enableDiagnosticLogs(logDir: string): Promise<void> {
  mkdirSync(logDir, { recursive: true });
  await Bun.write(`${logDir}/diagnostic-logs.json`, `${JSON.stringify({ mode: "on" })}\n`);
}

function readDiagnosticLog(logDir: string): { raw: string; events: Array<Record<string, unknown>> } {
  const raw = readFileSync(`${logDir}/kesha.ndjson`, "utf8");
  return {
    raw,
    events: raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  };
}

const SAY_OUT_DIAGNOSTIC_CASES = [
  {
    name: "say --out reports stderr progress while keeping stdout empty",
    outputName: "reply.wav",
    outputFormat: ".wav",
  },
  {
    name: "keeps diagnostic finish event for extensionless --out paths",
    outputName: "reply",
    outputFormat: "auto",
  },
];

describe("kesha say (CLI)", () => {
  it("--help exits 0 and mentions --voice", async () => {
    const proc = spawn(["bun", CLI_PATH, "say", "--help"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const exit = await proc.exited;
    expect(exit).toBe(0);
    const stdout = await new Response(proc.stdout).text();
    expect(stdout).toMatch(/--voice/);
  });

  it("shows install hint when engine not installed (empty cache)", async () => {
    const dir = tempDir("kesha-empty-");
    const proc = spawn(["bun", CLI_PATH, "say", "Hello"], {
      env: { ...process.env, KESHA_CACHE_DIR: dir, HOME: dir },
      stdout: "pipe",
      stderr: "pipe",
    });
    const exit = await proc.exited;
    const stderr = await new Response(proc.stderr).text();
    // Engine not installed exits 1 from the TS wrapper; stderr should point at install.
    expect([1, 4]).toContain(exit);
    expect(stderr).toMatch(/install/);
  });

  for (const tc of SAY_OUT_DIAGNOSTIC_CASES) {
    it(tc.name, async () => {
      const dir = tempDir("kesha-fake-engine-");
      const enginePath = await createFakeEngine(dir);
      const outPath = `${dir}/${tc.outputName}`;
      const logDir = `${dir}/logs`;
      await enableDiagnosticLogs(logDir);
      const proc = spawn(["bun", CLI_PATH, "say", "--voice", "ru-giga-m01", "--out", outPath, "Привет"], {
        env: {
          ...process.env,
          KESHA_CACHE_DIR: dir,
          KESHA_ENGINE_BIN: enginePath,
          KESHA_LOG_DIR: logDir,
          HOME: dir,
        },
        stdout: "pipe",
        stderr: "pipe",
      });

      expect(await proc.exited).toBe(0);
      const stdout = await new Response(proc.stdout).text();
      const stderr = await new Response(proc.stderr).text();
      const bytes = new Uint8Array(await Bun.file(outPath).arrayBuffer());

      expect(stdout).toBe("");
      expect(stderr).toContain("Synthesizing ru-giga-m01 ->");
      expect(stderr).toContain(outPath);
      expect(stderr).toContain(`Saved ${outPath}`);
      expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("RIFF");

      const { raw: diagnosticLog, events } = readDiagnosticLog(logDir);
      expect(diagnosticLog).not.toContain("Привет");
      expect(diagnosticLog).not.toContain(outPath);
      expect(events.map((event) => event.event)).toEqual(["command.start", "command.finish"]);
      expect(events[0]).toMatchObject({
        command: "say",
        charBucket: "lt100",
        hasVoice: true,
        autoVoice: false,
        hasOut: true,
      });
      expect(events[1]).toMatchObject({
        command: "say",
        status: "success",
        outputFormat: tc.outputFormat,
        outputSizeBucket: "lt1MB",
      });
    });
  }

  it("say --out without --voice leaves the voice to the engine and logs autoVoice (#1676)", async () => {
    const dir = tempDir("kesha-fake-engine-");
    const enginePath = await createFakeEngine(dir);
    const outPath = `${dir}/reply.wav`;
    const logDir = `${dir}/logs`;
    await enableDiagnosticLogs(logDir);
    const proc = spawn(["bun", CLI_PATH, "say", "--out", outPath, "Привет"], {
      env: { ...process.env, KESHA_CACHE_DIR: dir, KESHA_ENGINE_BIN: enginePath, KESHA_LOG_DIR: logDir, HOME: dir },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(await proc.exited).toBe(0);
    expect(await new Response(proc.stderr).text()).toContain("Synthesizing the routed voice ->");
    expect(readDiagnosticLog(logDir).events[0]).toMatchObject({ command: "say", hasVoice: false, autoVoice: true });
  });

  it("--verbose --out does not duplicate timing output", async () => {
    const dir = tempDir("kesha-fake-engine-");
    const enginePath = await createFakeEngine(dir);
    const outPath = `${dir}/reply.wav`;
    const proc = spawn(["bun", CLI_PATH, "say", "--voice", "ru-giga-m01", "--out", outPath, "--verbose", "Привет"], {
      env: {
        ...process.env,
        KESHA_CACHE_DIR: dir,
        KESHA_ENGINE_BIN: enginePath,
        HOME: dir,
      },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(await proc.exited).toBe(0);
    const stderr = await new Response(proc.stderr).text();

    expect(stderr).toMatch(/Saved .*reply\.wav \(\d+ms\)/);
    expect(stderr).not.toContain("TTS time:");
  });

  it("--no-expand-abbrev reaches the engine and its ignored-flag warning reaches the user", async () => {
    const dir = tempDir("kesha-abbrev-engine-");
    const enginePath = await createAbbrevWarningEngine(dir);
    const outPath = `${dir}/reply.wav`;
    const proc = spawn(["bun", CLI_PATH, "say", "--voice", "en-am_michael", "--no-expand-abbrev", "--out", outPath, "The FBI is investigating."], {
      env: { ...process.env, KESHA_CACHE_DIR: dir, KESHA_ENGINE_BIN: enginePath, HOME: dir },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(await proc.exited).toBe(0);
    const stderr = await new Response(proc.stderr).text();
    expect(stderr).toContain("warning: --no-expand-abbrev has no effect with FluidAudio Kokoro voices");
  });

  it("rejects invalid flags before spawning the engine", async () => {
    const dir = tempDir("kesha-fail-engine-");
    const enginePath = await createFailingEngine(dir);
    const proc = spawn(["bun", CLI_PATH, "say", "--voice", "ru-giga-m01", "--rate", "fast", "Hello"], {
      env: {
        ...process.env,
        KESHA_CACHE_DIR: dir,
        KESHA_ENGINE_BIN: enginePath,
        HOME: dir,
      },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(await proc.exited).toBe(2);
    const stdout = await new Response(proc.stdout).text();
    const stderr = await new Response(proc.stderr).text();
    expect(stdout).toBe("");
    expect(stderr).toContain("--rate must be a finite number");
    expect(stderr).not.toContain("fake engine should not have been invoked");
  });

  it("speaks every unquoted word, flags before the text (#1379)", async () => {
    const spoken = await spokenText((dir) => ["--voice", "ru-giga-m01", "--out", `${dir}/r.wav`, "hello", "world"]);
    expect(spoken).toBe("hello world");
  });

  it("speaks every unquoted word, flags between and after the text (#1379)", async () => {
    const spoken = await spokenText((dir) => ["hello", "--voice", "ru-giga-m01", "world", "--rate", "1.0", "--out", `${dir}/r.wav`]);
    expect(spoken).toBe("hello world");
  });

  it("speaks a quoted positional exactly as given", async () => {
    const spoken = await spokenText((dir) => ["--voice", "ru-giga-m01", "--out", `${dir}/r.wav`, "hello   world"]);
    expect(spoken).toBe("hello   world");
  });

  it("drops emoji before synthesis and keeps © ® ™ (#1388)", async () => {
    const spoken = await spokenText((dir) => ["--voice", "ru-giga-m01", "--out", `${dir}/r.wav`, "Придёшь? 😊 👍🏽 🇷🇺 👨‍👩‍👧 ❤️ © Acme™ ® 1️⃣"]);
    expect(spoken).toBe("Придёшь?      © Acme™ ® ");
  });

  it("keeps © ® ™ in their emoji presentation too", async () => {
    const spoken = await spokenText((dir) => ["--voice", "ru-giga-m01", "--out", `${dir}/r.wav`, "©️ Acme™️ ®️"]);
    expect(spoken).toBe("© Acme™ ®");
  });

  it("refuses emoji-only text as empty text before the engine runs (#1581)", async () => {
    const dir = tempDir("kesha-recording-engine-");
    const enginePath = await createRecordingEngine(dir);
    const proc = spawn(["bun", CLI_PATH, "say", "--voice", "en-am_michael", "--out", `${dir}/r.wav`, "🎉"], {
      env: { ...process.env, KESHA_CACHE_DIR: dir, KESHA_ENGINE_BIN: enginePath, HOME: dir },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(await proc.exited).toBe(2);
    expect(await new Response(proc.stderr).text()).toContain("error [E_TEXT_EMPTY]: text has nothing to speak: emoji are not read aloud");
    expect(existsSync(`${dir}/spoken.txt`)).toBe(false);
  });

  for (const ssml of ["<speak>🎉</speak>", '<speak><break time="1s"/></speak>', "<speak><![CDATA[<a>]]></speak>"]) {
    it(`passes ${ssml} through to the engine: SSML speech is the engine's call`, async () => {
      const spoken = await spokenText((dir) => ["--voice", "en-am_michael", "--ssml", "--out", `${dir}/r.wav`, ssml]);
      expect(spoken).toBe(ssml);
    });
  }

  it("reads angle brackets in plain text as text, not tags", async () => {
    const spoken = await spokenText((dir) => ["--voice", "ru-giga-m01", "--out", `${dir}/r.wav`, "< 3 > 😊"]);
    expect(spoken).toBe("< 3 > ");
  });

  it("drops emoji inside SSML CDATA, where the CDATA is the speech", async () => {
    const spoken = await spokenText((dir) => ["--voice", "en-am_michael", "--ssml", "--out", `${dir}/r.wav`, "<speak><![CDATA[Hello 😊]]></speak>"]);
    expect(spoken).toBe("<speak><![CDATA[Hello ]]></speak>");
  });

  it("drops emoji written as SSML character references, flags spelled across two included, and keeps ©", async () => {
    const spoken = await spokenText((dir) => [
      "--voice",
      "en-am_michael",
      "--ssml",
      "--out",
      `${dir}/r.wav`,
      "<speak>Done &#x1F389; &#x1F1F7;&#x1F1FA; &#169; &#60;</speak>",
    ]);
    expect(spoken).toBe("<speak>Done   © &#60;</speak>");
  });

  it("leaves a character reference inside CDATA alone: it is literal text there", async () => {
    const spoken = await spokenText((dir) => ["--voice", "en-am_michael", "--ssml", "--out", `${dir}/r.wav`, "<speak><![CDATA[a > b &#x1F60A;]]></speak>"]);
    expect(spoken).toBe("<speak><![CDATA[a > b &#x1F60A;]]></speak>");
  });

  it("--out - writes the audio to stdout and creates no file named - (#1473 S2-6)", async () => {
    const dir = tempDir("kesha-fake-engine-");
    const enginePath = await createFakeEngine(dir);
    const proc = spawn(["bun", CLI_PATH, "say", "--voice", "ru-giga-m01", "--out", "-", "Привет"], {
      cwd: dir,
      env: { ...process.env, KESHA_CACHE_DIR: dir, KESHA_ENGINE_BIN: enginePath, HOME: dir },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(await proc.exited).toBe(0);
    const stdout = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
    const stderr = await new Response(proc.stderr).text();
    expect(new TextDecoder().decode(stdout.slice(0, 4))).toBe("RIFF");
    expect(stderr).not.toContain("Saved");
    expect(existsSync(`${dir}/-`)).toBe(false);
  });

  it("--out ./- still writes a file named -", async () => {
    const dir = tempDir("kesha-fake-engine-");
    const enginePath = await createFakeEngine(dir);
    const proc = spawn(["bun", CLI_PATH, "say", "--voice", "ru-giga-m01", "--out", "./-", "Привет"], {
      cwd: dir,
      env: { ...process.env, KESHA_CACHE_DIR: dir, KESHA_ENGINE_BIN: enginePath, HOME: dir },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(await proc.exited).toBe(0);
    expect(await new Response(proc.stdout).text()).toBe("");
    expect(new TextDecoder().decode(readFileSync(`${dir}/-`).slice(0, 4))).toBe("RIFF");
  });

  for (const tc of [
    { left: "no file", env: {} },
    { left: "an empty file", env: { KESHA_TEST_EMPTY_OUT: "1" } },
  ]) {
    it(`fails when the engine exits 0 and leaves ${tc.left} at --out (#1473 S3-10)`, async () => {
      const dir = tempDir("kesha-mute-engine-");
      const enginePath = await createMuteEngine(dir);
      const outPath = `${dir}/x.wav`;
      const proc = spawn(["bun", CLI_PATH, "say", "--voice", "ru-giga-m01", "--out", outPath, "Привет"], {
        env: { ...process.env, ...tc.env, KESHA_CACHE_DIR: dir, KESHA_ENGINE_BIN: enginePath, HOME: dir },
        stdout: "pipe",
        stderr: "pipe",
      });

      expect(await proc.exited).toBe(1);
      const stderr = await new Response(proc.stderr).text();
      expect(stderr).toContain(`error [E_INTERNAL]: kesha-engine exited 0 but wrote nothing to ${outPath}`);
      expect(stderr).toContain("kesha support-bundle");
      expect(stderr).not.toContain("Saved");
    });
  }

  it("overwrites an existing --out file of the same size with the new audio (#1579)", async () => {
    const dir = tempDir("kesha-fake-engine-");
    const enginePath = await createFakeEngine(dir);
    const outPath = `${dir}/reply.wav`;
    writeFileSync(outPath, "oldaudio");
    const proc = spawn(["bun", CLI_PATH, "say", "--voice", "ru-giga-m01", "--out", outPath, "Привет"], {
      env: { ...process.env, KESHA_CACHE_DIR: dir, KESHA_ENGINE_BIN: enginePath, HOME: dir },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(await proc.exited).toBe(0);
    expect([...readFileSync(outPath)]).toEqual([82, 73, 70, 70, 0, 0, 0, 0]);
  });

  it("fails when the engine exits 0 and leaves an existing --out file untouched (#1579)", async () => {
    const dir = tempDir("kesha-mute-engine-");
    const enginePath = await createMuteEngine(dir);
    const outPath = `${dir}/reply.wav`;
    writeFileSync(outPath, "previous reply");
    const proc = spawn(["bun", CLI_PATH, "say", "--voice", "ru-giga-m01", "--out", outPath, "Привет"], {
      env: { ...process.env, KESHA_CACHE_DIR: dir, KESHA_ENGINE_BIN: enginePath, HOME: dir },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(await proc.exited).toBe(1);
    const stderr = await new Response(proc.stderr).text();
    expect(stderr).toContain(`error [E_INTERNAL]: kesha-engine exited 0 but wrote nothing to ${outPath}`);
    expect(stderr).not.toContain("Saved");
  });

  it("fails when the engine exits 0 without writing to stdout (#1473 S3-10)", async () => {
    const dir = tempDir("kesha-mute-engine-");
    const enginePath = await createMuteEngine(dir);
    const proc = spawn(["bun", CLI_PATH, "say", "--voice", "ru-giga-m01", "Привет"], {
      env: { ...process.env, KESHA_CACHE_DIR: dir, KESHA_ENGINE_BIN: enginePath, HOME: dir },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(await proc.exited).toBe(1);
    const stderr = await new Response(proc.stderr).text();
    expect(stderr).toContain("error [E_INTERNAL]: kesha-engine exited 0 but wrote no audio to stdout");
    expect(stderr).toContain("kesha support-bundle");
  });
});
