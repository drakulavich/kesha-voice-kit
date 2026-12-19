import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { tmpdir } from "node:os";
import { formatStatusLine, activeModelMirror, assertReady, collectStatus, renderStatus, type StatusDiskUsage, type StatusReport } from "../../src/status";
import { installedVoiceIds } from "../../src/voice-inventory";
import { humanBytes } from "../../src/format";
import { starSeenPath } from "../../src/star";
import { describeJson, saveEngineEnv, stageEngineHome, writeFakeEngine, writeModelStateEngine, writeVoiceListingEngine } from "../helpers/fake-engine";
import { KeshaError, exitCodeFor } from "../../src/engine/events";
import modelPlan from "../../model-plan.json" with { type: "json" };
import { OLDER_ENGINE_FLUID_ASR_REQUIRED } from "../../src/fluid-asr-cache";
import { writeInstalledEngineVersion } from "../../src/engine-version-marker";

// Literals, not derived from model-plan.json: a dropped plan entry must go red here, since the Rust binding test skips plan-only PRs (#1132).
const GIGAEDGE_RU_RELPATHS = [
  "LICENSE.txt",
  "NOTICE",
  "config.yaml",
  "licenses/Apache-2.0.txt",
  "licenses/CC-BY-SA-3.0.txt",
  "licenses/CC-BY-SA-4.0.txt",
  "licenses/CC0-1.0.txt",
  "licenses/CMUdict-BSD.txt",
  "licenses/Hunspell-ru_RU-Lebedev.txt",
  "licenses/RUAccent-MIT.txt",
  "licenses/Silero-Stress-MIT.txt",
  "models/bert.onnx",
  "models/bert.onnx.data",
  "models/bert_vocab.txt",
  "models/decoder.onnx",
  "models/decoder.onnx.data",
  "models/flow.onnx",
  "models/flow.onnx.data",
  "models/full_text.onnx",
  "models/full_text.onnx.data",
  "models/length_regulator.onnx",
  "models/pause_predictor.onnx",
  "models/pause_predictor.onnx.data",
  "models/question_rules.json",
  "models/text_qf0.onnx",
  "models/text_qf0.onnx.data",
  "models/voice.json",
  "text/ru/abbreviations.tsv",
  "text/ru/e_to_eh.tsv",
  "text/ru/english.dict",
  "text/ru/government.tsv",
  "text/ru/homographs.data",
  "text/ru/homographs.dict",
  "text/ru/homographs.onnx",
  "text/ru/homographs.tsv",
  "text/ru/homographs2.onnx",
  "text/ru/homographs2_vocab.txt",
  "text/ru/homographs_priors.tsv",
  "text/ru/homographs_variants.tsv",
  "text/ru/homographs_vocab.txt",
  "text/ru/hyphen.tsv",
  "text/ru/morph.dict",
  "text/ru/no_pause_words.txt",
  "text/ru/nouns.tsv",
  "text/ru/readings.tsv",
  "text/ru/stress.dict",
  "text/ru/stress.onnx",
  "text/ru/stress_overrides.tsv",
  "text/ru/stress_vocab.txt",
  "text/ru/units.tsv",
  "text/ru/words.tsv",
  "text/ru/yo.dict",
  "text/ru/yo_extra.tsv",
].map((file) => `models/gigaedge-ru/${file}`);

test("model-plan.json's gigaedgeRu carries exactly the files the status gate requires", () => {
  expect(modelPlan.gigaedgeRu.map((file) => file.relPath).sort()).toEqual([...GIGAEDGE_RU_RELPATHS].sort());
});

function writeRussianVoice(cache: string): void {
  for (const relPath of GIGAEDGE_RU_RELPATHS) {
    const file = join(cache, relPath);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, relPath);
  }
}

const posixEngineTest = process.platform === "win32" ? test.skip : test;

describe("formatStatusLine", () => {
  test("formats installed component", () => {
    const line = formatStatusLine("Binary", "/path/to/bin", true);
    expect(line).toContain("Binary");
    expect(line).toContain("/path/to/bin");
    expect(line).toContain("✓");
    expect(line).not.toContain("✗");
  });

  test("formats missing component", () => {
    const line = formatStatusLine("Binary", null, false);
    expect(line).toContain("Binary");
    expect(line).toContain("✗");
    expect(line).toContain("not installed");
  });

  test("formats missing component with custom label", () => {
    const line = formatStatusLine("ffmpeg", null, false, "not found");
    expect(line).toContain("not found");
  });

  test("keeps status before long values instead of padding to a fragile column", () => {
    const longPath = `/very/long/${"nested/".repeat(20)}kesha-engine`;
    const line = formatStatusLine("Binary", longPath, true);
    expect(line.indexOf("✓")).toBeLessThan(line.indexOf("Binary"));
    expect(line).toContain(`Binary: ${longPath}`);
    expect(line).not.toMatch(/ {8,}✓/);
  });
});

describe("activeModelMirror (#121)", () => {
  const saved = process.env.KESHA_MODEL_MIRROR;

  beforeEach(() => {
    delete process.env.KESHA_MODEL_MIRROR;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.KESHA_MODEL_MIRROR;
    else process.env.KESHA_MODEL_MIRROR = saved;
  });

  test("null when unset", () => {
    expect(activeModelMirror()).toBeNull();
  });

  test("null when empty", () => {
    process.env.KESHA_MODEL_MIRROR = "";
    expect(activeModelMirror()).toBeNull();
  });

  test("null when whitespace-only", () => {
    process.env.KESHA_MODEL_MIRROR = "   ";
    expect(activeModelMirror()).toBeNull();
  });

  test("returns the URL when set", () => {
    process.env.KESHA_MODEL_MIRROR = "https://mirror.example.com/kesha";
    expect(activeModelMirror()).toBe("https://mirror.example.com/kesha");
  });

  test("strips trailing slashes to match the Rust side", () => {
    process.env.KESHA_MODEL_MIRROR = "https://mirror.example.com/kesha///";
    expect(activeModelMirror()).toBe("https://mirror.example.com/kesha");
  });
});

describe("collectStatus + renderStatus", () => {
  const restoreEnv = saveEngineEnv();

  beforeEach(restoreEnv);
  afterEach(restoreEnv);

  test("does not consume the star prompt marker slot", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-test-"));
    const binDir = join(dir, "engine", "bin");
    mkdirSync(binDir, { recursive: true });
    const binPath = join(binDir, "kesha-engine");
    writeFileSync(binPath, "not a real executable");

    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = dir;
    process.env.HOME = dir;

    const originalLog = console.log;
    const originalError = console.error;
    console.log = () => {};
    console.error = () => {};
    try {
      renderStatus(await collectStatus());
      expect(existsSync(starSeenPath(binPath))).toBe(false);
    } finally {
      console.log = originalLog;
      console.error = originalError;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("does not scan or print disk usage unless requested", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-test-"));
    const binDir = join(dir, "engine", "bin");
    mkdirSync(binDir, { recursive: true });
    const binPath = join(binDir, "kesha-engine");
    writeFileSync(binPath, "not a real executable");
    mkdirSync(join(dir, "models", "parakeet-tdt-v3"), { recursive: true });
    writeFileSync(join(dir, "models", "parakeet-tdt-v3", "model.onnx"), "model");

    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = dir;
    process.env.HOME = dir;

    const originalLog = console.log;
    const originalError = console.error;
    const lines: string[] = [];
    console.log = (msg: string) => {
      lines.push(msg);
    };
    console.error = () => {};
    try {
      renderStatus(await collectStatus());
      expect(lines.join("\n")).not.toContain("Disk usage");

      lines.length = 0;
      renderStatus(await collectStatus({ disk: true }));
      expect(lines.join("\n")).toContain("Disk usage");
    } finally {
      console.log = originalLog;
      console.error = originalError;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest("prints engine capabilities, mirror, and installed voices", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-installed-test-"));
    const cache = join(dir, ".cache", "kesha");
    const binDir = join(cache, "engine", "bin");
    mkdirSync(binDir, { recursive: true });
    const binPath = join(binDir, "kesha-engine");
    writeFileSync(
      binPath,
      `#!/bin/sh
if [ "$1" = "describe" ]; then
  printf '%s\\n' '${describeJson({ backend: "fake-coreml", features: ["transcribe.segments", "transcribe.diarize"] })}'
  exit 0
fi
exit 2
`,
    );
    chmodSync(binPath, 0o755);
    mkdirSync(join(cache, "models", "kokoro-82m", "voices"), { recursive: true });
    writeFileSync(join(cache, "models", "kokoro-82m", "voices", "am_michael.bin"), "voice");
    writeFileSync(join(cache, "models", "kokoro-82m", "voices", "README.txt"), "ignored");
    writeRussianVoice(cache);

    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    process.env.KESHA_MODEL_MIRROR = "https://mirror.example.com/kesha///";

    const originalLog = console.log;
    const originalError = console.error;
    const lines: string[] = [];
    console.log = (msg: string) => {
      lines.push(msg);
    };
    console.error = () => {};
    try {
      renderStatus(await collectStatus());
      const output = lines.join("\n");
      expect(output).toContain("Backend: fake-coreml");
      expect(output).toContain("Protocol: v4");
      expect(output).toContain("Features: transcribe.segments, transcribe.diarize");
      expect(output).toContain("Mirror: https://mirror.example.com/kesha");
      expect(output).toContain("TTS voices:");
      expect(output).toContain("en-am_michael");
      expect(output).toContain("ru-giga-m01");
      expect(output).not.toContain("README");
    } finally {
      console.log = originalLog;
      console.error = originalError;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("GigaAM in status", () => {
  const restoreEnv = saveEngineEnv();

  beforeEach(restoreEnv);
  afterEach(restoreEnv);

  posixEngineTest("is listed as installed only when the engine says so, and --disk gives its size", async () => {
    const { cache, binDir } = stageEngineHome("kesha-status-gigaam-");
    const enginePath = join(binDir, "kesha-engine");
    mkdirSync(join(cache, "models", "gigaam-multilingual-v2"), { recursive: true });
    writeFileSync(join(cache, "models", "gigaam-multilingual-v2", "gigaam_v4.onnx"), "x".repeat(44));
    const originalLog = console.log;
    const shown = async (state: "installed" | "missing") => {
      const asr = { models: [{ name: "gigaam", languages: ["ru"], state }] };
      writeFileSync(
        enginePath,
        `#!/bin/sh\n[ "$1" = "describe" ] || exit 2\nprintf '%s\\n' '${describeJson({ backend: "onnx", features: ["transcribe.gigaam"], asr })}'\n`,
      );
      chmodSync(enginePath, 0o755);
      const lines: string[] = [];
      console.log = (msg: string) => lines.push(msg);
      try {
        const report = await collectStatus({ disk: true });
        renderStatus(report);
        expect(report.disk!.components).toContainEqual({ label: "ASR (GigaAM)", sizeBytes: 44 });
      } finally {
        console.log = originalLog;
      }
      return Bun.stripANSI(lines.filter((line) => line.includes("GigaAM:")).join("\n"));
    };

    expect(await shown("installed")).toContain("✓ GigaAM: installed");
    expect(await shown("missing")).toContain("✗ GigaAM: not installed");
  });
});

describe("collectStatus --json payload (#647)", () => {
  const restoreEnv = saveEngineEnv();

  beforeEach(restoreEnv);
  afterEach(restoreEnv);

  function healthyEngine(): { dir: string; cache: string; binPath: string } {
    const staged = stageEngineHome("kesha-status-json-");
    writeFakeEngine(staged.binDir);
    return staged;
  }

  posixEngineTest("engine installed: presence, path, capabilities, voices", async () => {
    const { dir, cache, binPath } = healthyEngine();
    mkdirSync(join(cache, "models", "kokoro-82m", "voices"), { recursive: true });
    writeFileSync(join(cache, "models", "kokoro-82m", "voices", "am_michael.bin"), "voice");
    try {
      const report = await collectStatus();
      expect(report.engine.installed).toBe(true);
      expect(report.engine.path).toBe(binPath);
      expect(report.engine.capabilities).toEqual({
        protocolVersion: 4,
        backend: "fake-coreml",
        features: ["tts"],
      });
      expect(report.voices).toEqual(["en-am_michael"]);
      expect(report.hint).toBeNull();
      expect(report.disk).toBeNull();
      expect(report.cliVersion).toBeString();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("engine absent: presence false, hint carried in the payload", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-json-missing-"));
    process.env.KESHA_ENGINE_BIN = join(dir, "nope", "kesha-engine");
    process.env.KESHA_CACHE_DIR = join(dir, ".cache", "kesha");
    process.env.HOME = dir;
    try {
      const report = await collectStatus();
      expect(report.engine.installed).toBe(false);
      expect(report.engine.capabilities).toBeNull();
      expect(report.hint).toContain("kesha ins");
      expect(report.voices).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // #801: `installed: true` with `capabilities: null` used to carry no hint at all, so
  // status read clean for an engine that could not answer a single question.
  posixEngineTest("binary present but capabilities unreadable: installed, caps null, hint", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-json-broken-"));
    const cache = join(dir, ".cache", "kesha");
    const binPath = writeFakeEngine(join(cache, "engine", "bin"), null);
    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    try {
      const report = await collectStatus();
      expect(report.engine.installed).toBe(true);
      expect(report.engine.capabilities).toBeNull();
      expect(report.hint).toContain("not functional (reports no capabilities)");
      expect(report.hint).toContain("kesha install");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest("an engine that exits 0 and says nothing is not a clean bill", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-json-mute-"));
    const cache = join(dir, ".cache", "kesha");
    const binDir = join(cache, "engine", "bin");
    mkdirSync(binDir, { recursive: true });
    const binPath = join(binDir, "kesha-engine");
    writeFileSync(binPath, "#!/bin/sh\nexit 0\n");
    chmodSync(binPath, 0o755);
    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    try {
      const report = await collectStatus();
      expect(report.engine.installed).toBe(true);
      expect(report.engine.capabilities).toBeNull();
      expect(report.hint).toContain("not functional (reports no capabilities)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest("capabilities of the wrong shape are rejected, not forwarded", async () => {
    // Non-null capabilities must mean it described itself: `renderStatus` calls `features.join` (#647).
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-json-shape-"));
    const cache = join(dir, ".cache", "kesha");
    const binDir = join(cache, "engine", "bin");
    mkdirSync(binDir, { recursive: true });
    const binPath = join(binDir, "kesha-engine");
    writeFileSync(
      binPath,
      `#!/bin/sh
if [ "$1" = "describe" ]; then
  printf '%s\\n' '{"protocolVersion":"three","backend":42}'
  exit 0
fi
exit 2
`,
    );
    chmodSync(binPath, 0o755);
    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    try {
      const report = await collectStatus();
      expect(report.engine.installed).toBe(true);
      expect(report.engine.capabilities).toBeNull();
      expect(() => renderStatus(report)).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest("a stale engine is reported as a protocol mismatch, not a mute one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-protocol-"));
    const cache = join(dir, ".cache", "kesha");
    const binDir = join(cache, "engine", "bin");
    mkdirSync(binDir, { recursive: true });
    const binPath = join(binDir, "kesha-engine");
    writeFileSync(
      binPath,
      `#!/bin/sh
if [ "$1" = "describe" ]; then
  printf '%s\\n' '${describeJson({ features: [], protocolVersion: 3 })}'
  exit 0
fi
exit 2
`,
    );
    chmodSync(binPath, 0o755);
    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    try {
      const report = await collectStatus();
      expect(report.engine.installed).toBe(true);
      expect(report.engine.capabilities).toBeNull();
      expect(report.hint).toContain("E_ENGINE_PROTOCOL");
      expect(report.hint).toContain("kesha install");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("--disk with no engine reports null without walking the cache", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-json-nodisk-"));
    const cache = join(dir, ".cache", "kesha");
    mkdirSync(join(cache, "models", "parakeet-tdt-v3"), { recursive: true });
    writeFileSync(join(cache, "models", "parakeet-tdt-v3", "model.onnx"), "model");
    process.env.KESHA_ENGINE_BIN = join(dir, "nope", "kesha-engine");
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    try {
      const report = await collectStatus({ disk: true });
      expect(report.engine.installed).toBe(false);
      expect(report.disk).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest("--disk toggles the disk section", async () => {
    const { dir, cache } = healthyEngine();
    const model = "model";
    mkdirSync(join(cache, "models", "parakeet-tdt-v3"), { recursive: true });
    writeFileSync(join(cache, "models", "parakeet-tdt-v3", "model.onnx"), model);
    try {
      expect((await collectStatus()).disk).toBeNull();
      const withDisk = await collectStatus({ disk: true });
      const disk = withDisk.disk!;
      expect(disk.components.map((c) => c.label)).toEqual(["Engine", "ASR (Parakeet)"]);
      expect(disk.components.find((c) => c.label === "ASR (Parakeet)")!.sizeBytes).toBe(model.length);
      // The stub engine's own byte count is incidental; that the total sums them is not.
      expect(disk.totalBytes).toBe(disk.components.reduce((n, c) => n + c.sizeBytes, 0));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("every documented key is present, never omitted", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-json-keys-"));
    process.env.KESHA_ENGINE_BIN = join(dir, "nope", "kesha-engine");
    process.env.KESHA_CACHE_DIR = join(dir, ".cache", "kesha");
    process.env.HOME = dir;
    try {
      const report = await collectStatus();
      const roundTripped = JSON.parse(JSON.stringify(report));
      expect(Object.keys(roundTripped).sort()).toEqual(["cliVersion", "disk", "engine", "hint", "modelMirror", "paths", "runtime", "voices"]);
      expect(Object.keys(roundTripped.engine).sort()).toEqual(["capabilities", "installed", "path"]);
      expect(Object.keys(roundTripped.paths).sort()).toEqual(["cache", "logs", "mcpAudio", "stats"]);
      expect(roundTripped.paths.cache).toEqual({ path: join(dir, ".cache", "kesha"), source: "KESHA_CACHE_DIR" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("paths name the rule that decided each location, so isolation is verifiable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-paths-"));
    const saved = { KESHA_HOME: process.env.KESHA_HOME, KESHA_LOG_DIR: process.env.KESHA_LOG_DIR };
    process.env.KESHA_ENGINE_BIN = join(dir, "nope", "kesha-engine");
    process.env.KESHA_CACHE_DIR = join(dir, ".cache", "kesha");
    process.env.HOME = dir;
    process.env.KESHA_HOME = join(dir, "home");
    process.env.KESHA_LOG_DIR = join(dir, "elsewhere", "logs");
    try {
      const { paths } = await collectStatus();
      expect(paths.cache.source).toBe("KESHA_CACHE_DIR");
      expect(paths.logs).toEqual({ path: join(dir, "elsewhere", "logs"), source: "KESHA_LOG_DIR" });
      expect(paths.stats).toEqual({ path: join(dir, "home", "stats.sqlite"), source: "KESHA_HOME" });
      expect(paths.mcpAudio).toEqual({ path: join(dir, "home", "mcp-audio"), source: "KESHA_HOME" });
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("renderStatus turns a report into the states a user acts on", () => {
  function report(overrides: Partial<StatusReport> = {}): StatusReport {
    return {
      cliVersion: "9.9.9",
      engine: { installed: true, path: "/cache/engine/bin/kesha-engine", capabilities: null },
      voices: [],
      runtime: { bun: "1.9.9", platform: "testos", arch: "testarch" },
      modelMirror: null,
      paths: {
        cache: { path: "/cache", source: "default" },
        logs: { path: "/logs", source: "default" },
        stats: { path: "/stats.sqlite", source: "default" },
        mcpAudio: { path: "/tmp/kesha-mcp", source: "default" },
      },
      hint: null,
      disk: null,
      ...overrides,
    };
  }

  function render(r: StatusReport): string {
    const originalLog = console.log;
    const lines: string[] = [];
    console.log = (msg: string) => {
      lines.push(msg);
    };
    try {
      renderStatus(r);
    } finally {
      console.log = originalLog;
    }
    return lines.join("\n").replace(/\u001b\[\d+m/g, "");
  }

  test("an engine that cannot describe itself is a failed probe, not a missing one", () => {
    const output = render(report({ engine: { installed: true, path: "/bin/e", capabilities: null } }));
    expect(output).toContain("✗ Capabilities: probe failed");
    expect(output).not.toContain("Backend");
  });

  test("a described engine reports its backend, protocol and features", () => {
    const output = render(
      report({
        engine: {
          installed: true,
          path: "/bin/e",
          capabilities: { protocolVersion: 4, backend: "onnx", features: ["tts", "diarize"] },
        },
      }),
    );
    expect(output).toContain("✓ Backend: onnx");
    expect(output).toContain("✓ Protocol: v4");
    expect(output).toContain("✓ Features: tts, diarize");
    expect(output).not.toContain("probe failed");
  });

  test("nothing engine-shaped is reported when the engine is absent", () => {
    const output = render(
      report({
        engine: {
          installed: false,
          path: "/bin/e",
          capabilities: { protocolVersion: 4, backend: "onnx", features: ["tts"] },
        },
        voices: ["en-am_michael"],
        disk: diskUsage(),
      }),
    );
    expect(output).toContain("✗ Binary: not installed");
    expect(output).not.toContain("Backend");
    expect(output).not.toContain("TTS voices");
    expect(output).not.toContain("Disk usage");
  });

  test("runtime and platform are reported as present, never as not installed", () => {
    const output = render(report());
    expect(output).toContain("Runtime: Bun 1.9.9");
    expect(output).toContain("Platform: testos testarch");
    expect(output).not.toContain("Runtime: not installed");
    expect(output).not.toContain("Platform: not installed");
  });

  test("the mirror line appears only when a mirror is configured", () => {
    expect(render(report({ modelMirror: "https://mirror.example.com" }))).toContain("Mirror: https://mirror.example.com");
    expect(render(report())).not.toContain("Mirror");
  });

  test("the voices section is dropped rather than shown empty", () => {
    expect(render(report({ voices: [] }))).not.toContain("TTS voices");
    const listed = render(report({ voices: ["en-am_michael", "ru-giga-m01"] }));
    expect(listed).toContain("TTS voices:");
    expect(listed).toContain("en-am_michael");
    expect(listed).toContain("ru-giga-m01");
  });

  function diskUsage(overrides: Partial<StatusDiskUsage> = {}): StatusDiskUsage {
    return {
      cachePath: "/cache",
      components: [
        { label: "Engine", sizeBytes: 4_000 },
        { label: "TTS (Kokoro)", sizeBytes: 6_000 },
      ],
      componentTotalBytes: 10_000,
      totalBytes: 10_000,
      externalRoots: [],
      externalTotalBytes: 0,
      grandTotalBytes: 10_000,
      staleSortformerBytes: 0,
      unusedAsrEncoder: null,
      ...overrides,
    };
  }

  const fluidRoot = "/home/Library/Application Support/FluidAudio";
  const asrDir = `${fluidRoot}/Models/parakeet-tdt-0.6b-v3`;

  test("each component is listed with its own size", () => {
    const output = render(report({ disk: diskUsage() }));
    expect(output).toContain(`Engine:`);
    expect(output).toContain(humanBytes(4_000));
    expect(output).toContain(`TTS (Kokoro):`);
    expect(output).toContain(humanBytes(6_000));
  });

  test("cache bytes outside the listed components are called out, and only then", () => {
    const surplus = render(report({ disk: diskUsage({ totalBytes: 25_000 }) }));
    expect(surplus).toContain(humanBytes(25_000));
    expect(surplus).toContain(`includes ${humanBytes(15_000)} of other cache files`);

    const exact = render(report({ disk: diskUsage() }));
    expect(exact).not.toContain("other cache files");
  });

  test("a FluidAudio root outside the cache is named, sized and folded into a grand total", () => {
    const output = render(
      report({
        disk: diskUsage({
          externalRoots: [
            {
              path: fluidRoot,
              sizeBytes: 3_000_000,
              subsystems: [{ label: "ASR (Parakeet)", path: asrDir, sizeBytes: 2_000_000 }],
              otherBytes: 1_000_000,
            },
          ],
          externalTotalBytes: 3_000_000,
          grandTotalBytes: 3_010_000,
        }),
      }),
    );
    expect(output).toContain(fluidRoot);
    expect(output).toContain(humanBytes(3_000_000));
    expect(output).toContain("ASR (Parakeet)");
    expect(output).toContain(humanBytes(2_000_000));
    expect(output).toContain(humanBytes(1_000_000));
    expect(output).toContain(humanBytes(3_010_000));

    expect(render(report({ disk: diskUsage() }))).not.toContain("FluidAudio");
  });

  test("a root with nothing left to attribute says so rather than naming a subsystem", () => {
    const output = render(
      report({
        disk: diskUsage({
          externalRoots: [{ path: fluidRoot, sizeBytes: 900_000, subsystems: [], otherBytes: 900_000 }],
          externalTotalBytes: 900_000,
          grandTotalBytes: 910_000,
        }),
      }),
    );
    expect(output).toContain("not attributed to any subsystem above");
    expect(output).not.toContain("ASR (Parakeet)");
  });

  test("a cache with nothing in it prints no disk section", () => {
    expect(render(report({ disk: diskUsage({ components: [] }) }))).not.toContain("Disk usage");
  });

  test("an empty cache still reports a FluidAudio root that holds bytes", () => {
    const output = render(
      report({
        disk: diskUsage({
          components: [],
          componentTotalBytes: 0,
          totalBytes: 0,
          externalRoots: [{ path: fluidRoot, sizeBytes: 900_000, subsystems: [], otherBytes: 900_000 }],
          externalTotalBytes: 900_000,
          grandTotalBytes: 900_000,
        }),
      }),
    );
    expect(output).toContain(fluidRoot);
  });

  test("the reset hint points at kesha uninstall", () => {
    const output = render(report({ disk: diskUsage({ cachePath: "/somewhere/kesha" }) }));
    expect(output).toContain("To remove everything Kesha installed and wrote: `kesha uninstall`");
  });
});

describe("collectStatus disk accounting (#647)", () => {
  const restoreEnv = saveEngineEnv();

  beforeEach(restoreEnv);
  afterEach(restoreEnv);

  posixEngineTest("the Russian voice has its own row", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-disk-ru-"));
    const cache = join(dir, ".cache", "kesha");
    process.env.KESHA_ENGINE_BIN = writeFakeEngine(join(cache, "engine", "bin"));
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    mkdirSync(join(cache, "models", "gigaedge-ru"), { recursive: true });
    writeFileSync(join(cache, "models", "gigaedge-ru", "voice.json"), "x".repeat(48));
    try {
      const disk = (await collectStatus({ disk: true })).disk!;
      expect(disk.components.find((c) => c.label === "TTS (GigaEdge)")?.sizeBytes).toBe(48);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest("a left-over Vosk model is called unused only for an engine known not to read it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-disk-vosk-"));
    const cache = join(dir, ".cache", "kesha");
    const engine = writeFakeEngine(join(cache, "engine", "bin"));
    process.env.KESHA_ENGINE_BIN = engine;
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    mkdirSync(join(cache, "models", "vosk-ru", "bert"), { recursive: true });
    writeFileSync(join(cache, "models", "vosk-ru", "bert", "model.onnx"), "x".repeat(48));
    const voskRows = async (version: string | null) => {
      rmSync(`${engine}.version`, { force: true });
      if (version !== null) writeFileSync(`${engine}.version`, `${version}\n`);
      return (await collectStatus({ disk: true })).disk!.components.filter((c) => c.label.includes("Vosk"));
    };
    try {
      expect({ current: await voskRows("2.11.0"), older: await voskRows("2.10.0"), unknown: await voskRows(null) }).toEqual({
        current: [{ label: "TTS (Vosk), unused by this engine, safe to delete", sizeBytes: 48 }],
        older: [],
        unknown: [],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest("empty component directories are dropped and the rest are summed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-disk-sum-"));
    const cache = join(dir, ".cache", "kesha");
    const binPath = writeFakeEngine(join(cache, "engine", "bin"));
    mkdirSync(join(cache, "engine", "lib"), { recursive: true });
    writeFileSync(join(cache, "engine", "lib", "sidecar.dylib"), "x".repeat(32));
    mkdirSync(join(cache, "models", "kokoro-82m"), { recursive: true });
    writeFileSync(join(cache, "models", "kokoro-82m", "voice.bin"), "x".repeat(64));
    mkdirSync(join(cache, "models", "gigaedge-ru"), { recursive: true });

    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    try {
      const disk = (await collectStatus({ disk: true })).disk!;
      // The Engine row covers the whole engine root, not just the bin/ dir the binary sits in.
      const engineBytes = statSync(binPath).size + 32;

      expect(disk.components.map((c) => c.label)).toEqual(["Engine", "TTS (Kokoro)"]);
      expect(disk.components[0]?.sizeBytes).toBe(engineBytes);
      expect(disk.componentTotalBytes).toBe(engineBytes + 64);
      // The engine lives under the cache, so its bytes are counted once, not twice.
      expect(disk.totalBytes).toBe(engineBytes + 64);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest("an engine installed outside the cache is added to the total", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-disk-outside-"));
    const cache = join(dir, ".cache", "kesha");
    const binPath = writeFakeEngine(join(dir, "opt", "engine", "bin"));
    mkdirSync(join(cache, "models", "kokoro-82m"), { recursive: true });
    writeFileSync(join(cache, "models", "kokoro-82m", "voice.bin"), "x".repeat(64));

    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    try {
      const disk = (await collectStatus({ disk: true })).disk!;
      expect(disk.totalBytes).toBe(64 + statSync(binPath).size);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest("an overridden engine counts itself and its sidecars, never its prefix (#1313)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-disk-prefix-"));
    const cache = join(dir, ".cache", "kesha");
    const prefix = join(dir, "usr", "local");
    const binPath = writeFakeEngine(join(prefix, "bin"));
    writeFileSync(join(prefix, "bin", "say-avspeech"), "x".repeat(16));
    writeFileSync(join(prefix, "bin", "unrelated-tool"), "x".repeat(1000));
    mkdirSync(join(prefix, "share", "big"), { recursive: true });
    writeFileSync(join(prefix, "share", "big", "blob"), "x".repeat(4096));
    mkdirSync(join(cache, "models", "kokoro-82m"), { recursive: true });
    writeFileSync(join(cache, "models", "kokoro-82m", "voice.bin"), "x".repeat(64));

    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    try {
      const disk = (await collectStatus({ disk: true })).disk!;
      const engineBytes = statSync(binPath).size + 16;

      expect(disk.components.find((c) => c.label === "Engine")?.sizeBytes).toBe(engineBytes);
      expect(disk.totalBytes).toBe(64 + engineBytes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest("an overridden engine never walks a directory behind a sidecar name (#1313)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-disk-sidecar-dir-"));
    const cache = join(dir, ".cache", "kesha");
    const prefix = join(dir, "usr", "local");
    const binPath = writeFakeEngine(join(prefix, "bin"));
    mkdirSync(join(prefix, "share"), { recursive: true });
    writeFileSync(join(prefix, "share", "blob"), "x".repeat(4096));
    symlinkSync(join(prefix, "share"), join(prefix, "bin", "say-avspeech"));
    mkdirSync(join(prefix, "bin", "kesha-textlang"));
    writeFileSync(join(prefix, "bin", "kesha-textlang", "blob"), "x".repeat(2048));

    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    try {
      const disk = (await collectStatus({ disk: true })).disk!;
      expect(disk.components.find((c) => c.label === "Engine")?.sizeBytes).toBe(statSync(binPath).size);
      expect(disk.totalBytes).toBe(statSync(binPath).size);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest("an outside engine symlink into the cache is counted once (#1313)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-disk-engine-link-"));
    const cache = join(dir, ".cache", "kesha");
    const binPath = join(dir, "override", "kesha-engine");
    mkdirSync(dirname(binPath), { recursive: true });
    const cachedEngine = writeFakeEngine(join(cache, "owned-engine"));
    symlinkSync(cachedEngine, binPath);

    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    try {
      const disk = (await collectStatus({ disk: true })).disk!;
      const engineBytes = statSync(cachedEngine).size;
      expect(disk.components.find((c) => c.label === "Engine")?.sizeBytes).toBe(engineBytes);
      expect(disk.totalBytes).toBe(engineBytes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest("a sibling directory sharing the cache path prefix is counted (#790)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-disk-sibling-"));
    const cache = join(dir, ".cache", "kesha");
    // `<cache>-alt` is a string prefix match for the cache but is not inside it.
    const binPath = writeFakeEngine(join(`${cache}-alt`, "bin"));
    mkdirSync(join(cache, "models", "kokoro-82m"), { recursive: true });
    writeFileSync(join(cache, "models", "kokoro-82m", "voice.bin"), "x".repeat(64));

    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    try {
      const disk = (await collectStatus({ disk: true })).disk!;
      expect(disk.totalBytes).toBe(64 + statSync(binPath).size);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest("an engine rooted at the cache itself is counted once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-disk-atroot-"));
    const cache = join(dir, ".cache", "kesha");
    const binPath = writeFakeEngine(join(cache, "bin"));
    mkdirSync(join(cache, "models", "kokoro-82m"), { recursive: true });
    writeFileSync(join(cache, "models", "kokoro-82m", "voice.bin"), "x".repeat(64));

    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    try {
      const disk = (await collectStatus({ disk: true })).disk!;
      expect(disk.totalBytes).toBe(64 + statSync(binPath).size);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest("a trailing separator on KESHA_CACHE_DIR does not double-count", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-disk-trailing-"));
    const cache = join(dir, ".cache", "kesha");
    const binPath = writeFakeEngine(join(cache, "engine", "bin"));
    mkdirSync(join(cache, "models", "kokoro-82m"), { recursive: true });
    writeFileSync(join(cache, "models", "kokoro-82m", "voice.bin"), "x".repeat(64));

    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = `${cache}${sep}`;
    process.env.HOME = dir;
    try {
      const disk = (await collectStatus({ disk: true })).disk!;
      expect(disk.totalBytes).toBe(64 + statSync(binPath).size);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Every legacy FluidAudio root is home-relative, so `--disk` was untestable until the home
// could be injected — which is why the honest total was deferred out of #820 (#688).
describe("collectStatus FluidAudio accounting (#688)", () => {
  const restoreEnv = saveEngineEnv();

  beforeEach(restoreEnv);
  afterEach(restoreEnv);

  const ASR_FILES = ["Preprocessor.mlmodelc", "Encoder_v2.mlmodelc", "Decoder.mlmodelc", "JointDecisionv3.mlmodelc", "parakeet_vocab.json"];

  function write(path: string, bytes: number): void {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "x".repeat(bytes));
  }

  /** A cache with an engine and a Kokoro model, plus a home with no FluidAudio tree at all. */
  function stage(prefix: string, backend = "fake-coreml"): { dir: string; fluidHome: string; cache: string; binPath: string } {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    const fluidHome = mkdtempSync(join(tmpdir(), `${prefix}home-`));
    const cache = join(dir, ".cache", "kesha");
    const binDir = join(cache, "engine", "bin");
    mkdirSync(binDir, { recursive: true });
    const binPath = join(binDir, "kesha-engine");
    writeFileSync(
      binPath,
      `#!/bin/sh
if [ "$1" = "describe" ]; then
  printf '%s\\n' '${describeJson({ backend, features: [] })}'
  exit 0
fi
exit 2
`,
    );
    chmodSync(binPath, 0o755);
    write(join(cache, "models", "kokoro-82m", "voice.bin"), 64);

    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    return { dir, fluidHome, cache, binPath };
  }

  posixEngineTest("a machine split across both layouts counts each subsystem once", async () => {
    const { dir, fluidHome, cache, binPath } = stage("kesha-status-fluid-mixed-");
    const fluidRoot = join(fluidHome, "Library", "Application Support", "FluidAudio");
    for (const file of ASR_FILES) write(join(fluidRoot, "Models", "parakeet-tdt-0.6b-v3", file), 10);
    write(join(fluidRoot, "Models", "parakeet-tdt-0.6b-v3-coreml", "Encoder.mlmodelc"), 20);
    write(join(cache, "fluidaudio", "kokoro-82m-coreml", "bundle.bin"), 128);

    try {
      const disk = (await collectStatus({ disk: true, homeDir: fluidHome })).disk!;

      expect(disk.totalBytes).toBe(statSync(binPath).size + 64 + 128);
      expect(disk.externalRoots).toEqual([
        {
          path: fluidRoot,
          sizeBytes: 70,
          subsystems: [
            {
              label: "ASR (Parakeet)",
              path: join(fluidRoot, "Models", "parakeet-tdt-0.6b-v3"),
              sizeBytes: 50,
            },
            {
              label: "ASR, older Parakeet copy (not read)",
              path: join(fluidRoot, "Models", "parakeet-tdt-0.6b-v3-coreml"),
              sizeBytes: 20,
            },
          ],
          otherBytes: 0,
        },
      ]);
      expect(disk.externalTotalBytes).toBe(70);
      expect(disk.grandTotalBytes).toBe(disk.totalBytes + 70);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(fluidHome, { recursive: true, force: true });
    }
  });

  posixEngineTest("an install predating #688 puts all three legacy roots in the total", async () => {
    const { dir, fluidHome, binPath } = stage("kesha-status-fluid-legacy-");
    const support = join(fluidHome, "Library", "Application Support");
    for (const file of ASR_FILES) {
      write(join(support, "FluidAudio", "Models", "parakeet-tdt-0.6b-v3", file), 10);
    }
    write(join(fluidHome, ".cache", "fluidaudio", "Models", "kokoro-82m-coreml", "b.bin"), 100);
    write(join(fluidHome, ".cache", "fluidaudio", "Models", "kokoro", "g2p_vocab.json"), 30);
    write(join(support, "fluidaudio-rs", "SortformerCompiled", "c.mlmodelc"), 200);

    try {
      const disk = (await collectStatus({ disk: true, homeDir: fluidHome })).disk!;

      expect(disk.externalRoots.map((r) => r.sizeBytes)).toEqual([50, 130, 200]);
      expect(disk.externalRoots.flatMap((r) => r.subsystems.map((s) => s.label))).toEqual([
        "ASR (Parakeet)",
        "TTS (Kokoro ANE)",
        "TTS (Kokoro G2P)",
        "Diarization (Sortformer)",
      ]);
      expect(disk.grandTotalBytes).toBe(statSync(binPath).size + 64 + 380);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(fluidHome, { recursive: true, force: true });
    }
  });

  // Otherwise a relocated ~800 MB of ANE bundles shows up only as "other cache files" (#688).
  posixEngineTest("a CoreML engine itemises the FluidAudio bytes inside the cache", async () => {
    const { dir, fluidHome, cache } = stage("kesha-status-fluid-incache-", "coreml");
    write(join(cache, "fluidaudio", "kokoro-82m-coreml", "bundle.bin"), 128);

    try {
      const disk = (await collectStatus({ disk: true, homeDir: fluidHome })).disk!;
      expect(disk.components.find((c) => c.label === "FluidAudio (in cache)")?.sizeBytes).toBe(128);
      expect(disk.externalRoots).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(fluidHome, { recursive: true, force: true });
    }
  });

  posixEngineTest("stale Sortformer compilations are sized with the command that removes them", async () => {
    const { dir, fluidHome } = stage("kesha-status-fluid-stale-sortformer-");
    write(join(fluidHome, "Library", "Application Support", "fluidaudio-rs", "SortformerCompiled", "old.mlmodelc", "model.mil"), 234);

    const originalLog = console.log;
    const lines: string[] = [];
    console.log = (msg: string) => {
      lines.push(msg);
    };
    try {
      const report = await collectStatus({ disk: true, homeDir: fluidHome });
      expect(report.disk!.staleSortformerBytes).toBe(234);
      renderStatus(report);
      expect(lines.join("\n")).toContain("Stale Sortformer compilations: 234 B; run `kesha install --diarize` to remove them");
    } finally {
      console.log = originalLog;
      rmSync(dir, { recursive: true, force: true });
      rmSync(fluidHome, { recursive: true, force: true });
    }
  });

  /** A bundle an engine before v2.10 fetched: the 6-bit encoder, 445 B in all, and no Encoder_v2. */
  function seedOlderAsrBundle(cache: string): { bundle: string; encoder: string } {
    const bundle = join(cache, "fluidaudio", "parakeet-tdt-0.6b-v3");
    const encoder = join(bundle, "Encoder.mlmodelc");
    for (const f of OLDER_ENGINE_FLUID_ASR_REQUIRED) write(f.endsWith(".mlmodelc") ? join(bundle, f, "coremldata.bin") : join(bundle, f), 1);
    write(join(encoder, "weights", "weight.bin"), 444);
    return { bundle, encoder };
  }

  // #1749 moved CoreML ASR to Encoder_v2; an upgraded bundle keeps the 6-bit encoder beside it (#1750).
  posixEngineTest("names the 6-bit encoder an upgrade left in the live ASR bundle, with its size", async () => {
    const { dir, fluidHome, cache, binPath } = stage("kesha-status-unused-encoder-", "coreml");
    const { bundle, encoder } = seedOlderAsrBundle(cache);
    writeInstalledEngineVersion(binPath, "2.10.0");

    const originalLog = console.log;
    const lines: string[] = [];
    console.log = (msg: string) => {
      lines.push(msg);
    };
    try {
      expect((await collectStatus({ disk: true, homeDir: fluidHome })).disk!.unusedAsrEncoder).toBeNull();

      write(join(bundle, "Encoder_v2.mlmodelc", "coremldata.bin"), 1);
      const report = await collectStatus({ disk: true, homeDir: fluidHome });
      expect(report.disk!.unusedAsrEncoder).toEqual({ path: encoder, sizeBytes: 445 });
      renderStatus(report);
      expect(lines.join("\n")).toContain(`Unused 6-bit ASR encoder: 445 B; the engine loads Encoder_v2.mlmodelc, so delete ${encoder}`);

      // A downgrade to an engine before v2.10 loads the 6-bit encoder again; so may an engine with no version marker.
      writeInstalledEngineVersion(binPath, "2.9.0");
      expect((await collectStatus({ disk: true, homeDir: fluidHome })).disk!.unusedAsrEncoder).toBeNull();
      rmSync(`${binPath}.version`);
      expect((await collectStatus({ disk: true, homeDir: fluidHome })).disk!.unusedAsrEncoder).toBeNull();
      writeInstalledEngineVersion(binPath, "2.10.0");

      rmSync(encoder, { recursive: true, force: true });
      expect((await collectStatus({ disk: true, homeDir: fluidHome })).disk!.unusedAsrEncoder).toBeNull();
    } finally {
      console.log = originalLog;
      rmSync(dir, { recursive: true, force: true });
      rmSync(fluidHome, { recursive: true, force: true });
    }
  });

  posixEngineTest("an ONNX engine reports no unused ASR encoder, whatever FluidAudio left on disk", async () => {
    const { dir, fluidHome, cache, binPath } = stage("kesha-status-unused-encoder-onnx-", "onnx");
    const { bundle } = seedOlderAsrBundle(cache);
    writeInstalledEngineVersion(binPath, "2.10.0");
    write(join(bundle, "Encoder_v2.mlmodelc", "coremldata.bin"), 1);
    try {
      expect((await collectStatus({ disk: true, homeDir: fluidHome })).disk!.unusedAsrEncoder).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(fluidHome, { recursive: true, force: true });
    }
  });

  posixEngineTest("a fresh install reports no external root and no inflated total", async () => {
    const { dir, fluidHome } = stage("kesha-status-fluid-fresh-");
    try {
      const disk = (await collectStatus({ disk: true, homeDir: fluidHome })).disk!;
      expect(disk.externalRoots).toEqual([]);
      expect(disk.externalTotalBytes).toBe(0);
      expect(disk.grandTotalBytes).toBe(disk.totalBytes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(fluidHome, { recursive: true, force: true });
    }
  });
});

describe("collectStatus voice inventory", () => {
  const restoreEnv = saveEngineEnv();

  beforeEach(restoreEnv);
  afterEach(restoreEnv);

  async function voicesWithRussianFiles(present: string[]): Promise<string[]> {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-ru-partial-"));
    const cache = join(dir, ".cache", "kesha");
    process.env.KESHA_ENGINE_BIN = writeFakeEngine(join(cache, "engine", "bin"));
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    try {
      for (const relPath of present) {
        const file = join(cache, relPath);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, relPath);
      }
      return (await collectStatus()).voices;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test("advertises no Russian voices while any one of their files is missing", async () => {
    const cache = mkdtempSync(join(tmpdir(), "kesha-status-ru-missing-"));
    process.env.KESHA_ENGINE_BIN = join(cache, "no-engine");
    process.env.KESHA_CACHE_DIR = cache;
    const write = (relPath: string) => {
      mkdirSync(dirname(join(cache, relPath)), { recursive: true });
      writeFileSync(join(cache, relPath), relPath);
    };
    try {
      GIGAEDGE_RU_RELPATHS.forEach(write);
      const listedWithout: string[] = [];
      for (const missing of GIGAEDGE_RU_RELPATHS) {
        rmSync(join(cache, missing));
        if ((await installedVoiceIds()).length > 0) listedWithout.push(missing);
        write(missing);
      }
      expect(listedWithout).toEqual([]);
      expect(await installedVoiceIds()).toEqual(["ru-giga-f01", "ru-giga-m01"]);
    } finally {
      rmSync(cache, { recursive: true, force: true });
    }
  });

  posixEngineTest("advertises no Russian voices for the files of an older engine", async () => {
    const vosk = ["model.onnx", "dictionary", "config.json", "bert/model.onnx", "bert/vocab.txt"];
    expect(await voicesWithRussianFiles(vosk.map((file) => `models/vosk-ru/${file}`))).toEqual([]);
  });

  posixEngineTest("advertises both Russian voices once every file is present", async () => {
    expect(await voicesWithRussianFiles(GIGAEDGE_RU_RELPATHS)).toEqual(["ru-giga-f01", "ru-giga-m01"]);
  });

  posixEngineTest("voices are listed in sorted order across engines", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-voice-order-"));
    const cache = join(dir, ".cache", "kesha");
    const binPath = writeFakeEngine(join(cache, "engine", "bin"));
    mkdirSync(join(cache, "models", "kokoro-82m", "voices"), { recursive: true });
    for (const name of ["zf_xiaobei.bin", "am_michael.bin", "bf_emma.bin"]) {
      writeFileSync(join(cache, "models", "kokoro-82m", "voices", name), "voice");
    }
    writeRussianVoice(cache);

    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = cache;
    process.env.HOME = dir;
    try {
      expect((await collectStatus()).voices).toEqual(["en-am_michael", "en-bf_emma", "en-zf_xiaobei", "ru-giga-f01", "ru-giga-m01"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the runtime block describes the running process", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-runtime-"));
    process.env.KESHA_ENGINE_BIN = join(dir, "nope", "kesha-engine");
    process.env.KESHA_CACHE_DIR = join(dir, ".cache", "kesha");
    process.env.HOME = dir;
    try {
      expect((await collectStatus()).runtime).toEqual({
        bun: Bun.version,
        platform: process.platform,
        arch: process.arch,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest("an engine the OS refuses to run reports capabilities as null", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-unrunnable-"));
    const binDir = join(dir, ".cache", "kesha", "engine", "bin");
    mkdirSync(binDir, { recursive: true });
    const binPath = join(binDir, "kesha-engine");
    writeFileSync(binPath, "#!/bin/sh\nexit 0\n");
    chmodSync(binPath, 0o644);

    process.env.KESHA_ENGINE_BIN = binPath;
    process.env.KESHA_CACHE_DIR = join(dir, ".cache", "kesha");
    process.env.HOME = dir;
    try {
      const report = await collectStatus();
      expect(report.engine.installed).toBe(true);
      expect(JSON.parse(JSON.stringify(report)).engine).toHaveProperty("capabilities", null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("kesha status --json stdout discipline (#647)", () => {
  test("stdout is exactly one JSON object and the hint stays off stderr", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-json-cli-"));
    const proc = Bun.spawn([process.execPath, "bin/kesha.js", "status", "--json"], {
      stdout: "pipe",
      stderr: "pipe",
      cwd: `${import.meta.dir}/../..`,
      env: {
        ...process.env,
        KESHA_ENGINE_BIN: join(dir, "nope", "kesha-engine"),
        KESHA_CACHE_DIR: join(dir, ".cache", "kesha"),
        HOME: dir,
        NO_COLOR: "1",
      },
    });
    try {
      const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      expect(exitCode).toBe(0);
      const parsed = JSON.parse(stdout);
      expect(parsed.engine.installed).toBe(false);
      expect(parsed.hint).toContain("kesha ins");
      // The hint ships in the payload, so stderr must not repeat it.
      expect(stderr).not.toContain("kesha ins");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("human status output is a load-bearing contract (#647)", () => {
  // Frozen for the Raycast probe's fallback on CLIs too old for `--json` — rewording breaks Store users.
  test("the Binary line still carries the `not installed` marker", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-marker-"));
    const proc = Bun.spawn([process.execPath, "bin/kesha.js", "status"], {
      stdout: "pipe",
      stderr: "pipe",
      cwd: `${import.meta.dir}/../..`,
      env: {
        ...process.env,
        KESHA_ENGINE_BIN: join(dir, "nope", "kesha-engine"),
        KESHA_CACHE_DIR: join(dir, ".cache", "kesha"),
        HOME: dir,
        NO_COLOR: "1",
      },
    });
    try {
      const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      await proc.exited;
      const binaryLine = stdout.split("\n").find((l) => l.includes("Binary:"));
      expect(binaryLine).toContain("not installed");
      // The human path has no payload to carry the hint, so it has to reach stderr.
      expect(stderr).toContain("kesha install");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // #801: the human path is where the false clean bill was read — the mute engine printed
  // a green Binary line and nothing on stderr at all.
  posixEngineTest(
    "a mute engine reaches stderr with the repair command",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "kesha-status-mute-"));
      const binDir = join(dir, ".cache", "kesha", "engine", "bin");
      mkdirSync(binDir, { recursive: true });
      const binPath = join(binDir, "kesha-engine");
      writeFileSync(binPath, "#!/bin/sh\nexit 0\n");
      chmodSync(binPath, 0o755);
      const proc = Bun.spawn([process.execPath, "bin/kesha.js", "status"], {
        stdout: "pipe",
        stderr: "pipe",
        cwd: `${import.meta.dir}/../..`,
        env: {
          ...process.env,
          KESHA_ENGINE_BIN: binPath,
          KESHA_CACHE_DIR: join(dir, ".cache", "kesha"),
          HOME: dir,
          NO_COLOR: "1",
        },
      });
      try {
        const [, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
        await proc.exited;
        expect(stderr).toContain("not functional (reports no capabilities)");
        expect(stderr).toContain("kesha install");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    15_000,
  );
});

// T2-6: the cache scan sees neither the ANE packs nor AVSpeech, so status advertised 6 of 214.
describe("collectStatus reports what the engine can speak with", () => {
  const restoreEnv = saveEngineEnv();

  beforeEach(restoreEnv);
  afterEach(restoreEnv);

  const ENGINE_VOICES = ["en-am_michael", "es-em_alex", "macos-com.apple.voice.compact.ru-RU.Milena", "ru-giga-m01"];

  posixEngineTest("an installed engine's --list-voices union is the inventory", async () => {
    const home = stageEngineHome("kesha-status-engine-voices-");
    writeVoiceListingEngine(home.binDir, ENGINE_VOICES);
    mkdirSync(join(home.cache, "models", "kokoro-82m", "voices"), { recursive: true });
    writeFileSync(join(home.cache, "models", "kokoro-82m", "voices", "am_michael.bin"), "voice");

    expect((await collectStatus()).voices).toEqual(ENGINE_VOICES);
  });

  posixEngineTest("an engine that cannot answer falls back to the cache scan", async () => {
    const home = stageEngineHome("kesha-status-voices-fallback-");
    writeFakeEngine(home.binDir);
    mkdirSync(join(home.cache, "models", "kokoro-82m", "voices"), { recursive: true });
    writeFileSync(join(home.cache, "models", "kokoro-82m", "voices", "am_michael.bin"), "voice");

    expect((await collectStatus()).voices).toEqual(["en-am_michael"]);
  });
});

// #1473 S5-11: a script checks readiness by exit code, so a missing engine or ASR model must fail.
describe("kesha status --check", () => {
  async function runCheck(home: string) {
    const env: Record<string, string | undefined> = { ...process.env, KESHA_HOME: home, HOME: home, NO_COLOR: "1" };
    delete env.KESHA_CACHE_DIR;
    delete env.KESHA_ENGINE_BIN;
    const proc = Bun.spawn([process.execPath, "bin/kesha.js", "status", "--check"], {
      stdout: "pipe",
      stderr: "pipe",
      cwd: `${import.meta.dir}/../..`,
      env,
    });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { stdout, stderr, exitCode };
  }

  function writeOnnxEngine(home: string): void {
    const binDir = join(home, "cache", "engine", "bin");
    mkdirSync(binDir, { recursive: true });
    const binPath = join(binDir, "kesha-engine");
    writeFileSync(
      binPath,
      `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ backend: "onnx", features: [] })}'\n  exit 0\nfi\nexit 2\n`,
    );
    chmodSync(binPath, 0o755);
  }

  // What an engine without the `models` feature loads: the fp32 encoder of v2.10 and earlier.
  const ASR_SIZES: Record<string, number> = {
    "encoder-model.onnx": 41770866,
    "encoder-model.onnx.data": 2435420160,
    "decoder_joint-model.onnx": 72520893,
    "nemo128.onnx": 139764,
    "vocab.txt": 93939,
  };

  // Sparse files: the pinned sizes without writing 2.5 GB.
  function writeAsrFiles(home: string, sizes: Record<string, number>): void {
    for (const [name, size] of Object.entries(sizes)) {
      const file = join(home, "cache", "models", "parakeet-tdt-v3", name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "");
      truncateSync(file, size);
    }
  }

  test("an empty KESHA_HOME exits 1 with E_MODEL_MISSING, the engine path and the install command", async () => {
    const home = mkdtempSync(join(tmpdir(), "kesha-status-check-empty-"));
    try {
      const { stdout, stderr, exitCode } = await runCheck(home);
      expect({ exitCode, stdout }).toEqual({ exitCode: 1, stdout: "" });
      expect(stderr).toContain("error [E_MODEL_MISSING]");
      expect(stderr).toContain(join(home, "cache", "engine", "bin", "kesha-engine"));
      expect(stderr).toContain("kesha install");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  posixEngineTest("an engine that never answers describe fails as E_ENGINE_PROTOCOL with exit 1, not an interrupt (#1580)", async () => {
    const restoreEnv = saveEngineEnv();
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-check-hang-"));
    try {
      const binPath = join(dir, "kesha-engine");
      writeFileSync(binPath, "#!/bin/sh\nexec sleep 30\n");
      chmodSync(binPath, 0o755);
      process.env.KESHA_ENGINE_BIN = binPath;
      const err = await assertReady(300).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(KeshaError);
      const { code, message } = err as KeshaError;
      expect({ code, exit: exitCodeFor(err) }).toEqual({ code: "E_ENGINE_PROTOCOL", exit: 1 });
      expect(message).toContain(`${binPath} did not answer \`describe\` within 0.3s`);
    } finally {
      restoreEnv();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest("an engine KESHA_ENGINE_BIN points at that answers describe with garbage names the variable in its hint (#1581)", async () => {
    const restoreEnv = saveEngineEnv();
    const dir = mkdtempSync(join(tmpdir(), "kesha-status-check-garbage-"));
    try {
      const binPath = join(dir, "kesha-engine");
      writeFileSync(binPath, "#!/bin/sh\necho garbage\n");
      chmodSync(binPath, 0o755);
      process.env.KESHA_ENGINE_BIN = binPath;
      const err = await assertReady().then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(KeshaError);
      const { code, hint } = err as KeshaError;
      expect({ code, hint }).toEqual({
        code: "E_ENGINE_PROTOCOL",
        hint: "KESHA_ENGINE_BIN points at it; point it at a working engine, or unset it and run `kesha install`",
      });
    } finally {
      restoreEnv();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixEngineTest(
    "an engine without the ASR model exits 1 naming the model directory",
    async () => {
      const home = mkdtempSync(join(tmpdir(), "kesha-status-check-noasr-"));
      try {
        writeOnnxEngine(home);
        const { stdout, stderr, exitCode } = await runCheck(home);
        expect({ exitCode, stdout }).toEqual({ exitCode: 1, stdout: "" });
        expect(stderr).toContain("error [E_MODEL_MISSING]");
        expect(stderr).toContain(join(home, "cache", "models", "parakeet-tdt-v3"));
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
    15_000,
  );

  posixEngineTest(
    "an ASR file of the wrong size exits 1 naming that file",
    async () => {
      const home = mkdtempSync(join(tmpdir(), "kesha-status-check-badasr-"));
      try {
        writeOnnxEngine(home);
        writeAsrFiles(home, { ...ASR_SIZES, "vocab.txt": 0 });
        const { stdout, stderr, exitCode } = await runCheck(home);
        expect({ exitCode, stdout }).toEqual({ exitCode: 1, stdout: "" });
        expect(stderr).toContain("error [E_MODEL_MISSING]");
        expect(stderr).toContain(join(home, "cache", "models", "parakeet-tdt-v3", "vocab.txt"));
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
    15_000,
  );

  posixEngineTest(
    "an engine that cannot be launched fails with E_ENGINE_SPAWN even when the ASR files are there",
    async () => {
      const home = mkdtempSync(join(tmpdir(), "kesha-status-check-noexec-"));
      try {
        writeOnnxEngine(home);
        const binPath = join(home, "cache", "engine", "bin", "kesha-engine");
        chmodSync(binPath, 0o644);
        writeAsrFiles(home, ASR_SIZES);
        const { stdout, stderr, exitCode } = await runCheck(home);
        expect({ exitCode, stdout }).toEqual({ exitCode: 1, stdout: "" });
        expect(stderr).toContain("error [E_ENGINE_SPAWN]");
        expect(stderr).toContain(binPath);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
    15_000,
  );

  // #1677: the Engine decides, so a file list the CLI keeps cannot say ready while the Engine would download.
  describe("Engine model state", () => {
    const FLUID_ASR_FILES = ["Preprocessor.mlmodelc", "Encoder_v2.mlmodelc", "Decoder.mlmodelc", "JointDecisionv3.mlmodelc", "parakeet_vocab.json"];

    function writeFluidAsrBundle(home: string): void {
      const dir = join(home, "Library", "Application Support", "FluidAudio", "Models", "parakeet-tdt-0.6b-v3");
      mkdirSync(dir, { recursive: true });
      for (const name of FLUID_ASR_FILES) writeFileSync(join(dir, name), "");
    }

    posixEngineTest(
      "an Engine that reports ASR missing fails the check though every file the CLI list names exists",
      async () => {
        const home = mkdtempSync(join(tmpdir(), "kesha-status-check-engine-missing-"));
        try {
          writeModelStateEngine(join(home, "cache", "engine", "bin"), { asr: false, langId: true }, "coreml");
          writeFluidAsrBundle(home);
          const { stdout, stderr, exitCode } = await runCheck(home);
          expect({ exitCode, stdout }).toEqual({ exitCode: 1, stdout: "" });
          expect(stderr).toContain("error [E_MODEL_MISSING]: ASR model not installed");
          expect(stderr).toContain("kesha install");
        } finally {
          rmSync(home, { recursive: true, force: true });
        }
      },
      15_000,
    );

    posixEngineTest(
      "a CoreML engine without the models feature (before v2.9) passes the check on the 6-bit Encoder.mlmodelc it loads",
      async () => {
        const home = mkdtempSync(join(tmpdir(), "kesha-status-check-older-coreml-"));
        try {
          const binDir = join(home, "cache", "engine", "bin");
          mkdirSync(binDir, { recursive: true });
          writeFileSync(
            join(binDir, "kesha-engine"),
            `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ backend: "coreml", features: [] })}'\n  exit 0\nfi\nexit 2\n`,
          );
          chmodSync(join(binDir, "kesha-engine"), 0o755);
          const dir = join(home, "Library", "Application Support", "FluidAudio", "Models", "parakeet-tdt-0.6b-v3");
          mkdirSync(dir, { recursive: true });
          for (const name of FLUID_ASR_FILES.map((f) => (f === "Encoder_v2.mlmodelc" ? "Encoder.mlmodelc" : f))) writeFileSync(join(dir, name), "");
          const { stdout, stderr, exitCode } = await runCheck(home);
          expect({ exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        } finally {
          rmSync(home, { recursive: true, force: true });
        }
      },
      15_000,
    );

    posixEngineTest(
      "a CoreML engine without the models feature fails the check on a bundle holding only Encoder_v2.mlmodelc",
      async () => {
        const home = mkdtempSync(join(tmpdir(), "kesha-status-check-older-coreml-v2-"));
        try {
          const binDir = join(home, "cache", "engine", "bin");
          mkdirSync(binDir, { recursive: true });
          writeFileSync(
            join(binDir, "kesha-engine"),
            `#!/bin/sh\nif [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ backend: "coreml", features: [] })}'\n  exit 0\nfi\nexit 2\n`,
          );
          chmodSync(join(binDir, "kesha-engine"), 0o755);
          writeFluidAsrBundle(home);
          const { stdout, stderr, exitCode } = await runCheck(home);
          expect({ exitCode, stdout }).toEqual({ exitCode: 1, stdout: "" });
          expect(stderr).toContain("error [E_MODEL_MISSING]: ASR model not installed");
        } finally {
          rmSync(home, { recursive: true, force: true });
        }
      },
      15_000,
    );

    posixEngineTest("an Engine that never answers models --json fails as E_ENGINE_PROTOCOL with exit 1, not an interrupt", async () => {
      const restoreEnv = saveEngineEnv();
      const dir = mkdtempSync(join(tmpdir(), "kesha-status-check-models-hang-"));
      try {
        const binPath = writeModelStateEngine(dir, "hang");
        process.env.KESHA_ENGINE_BIN = binPath;
        const err = await assertReady(2000).then(
          () => null,
          (e: unknown) => e,
        );
        expect(err).toBeInstanceOf(KeshaError);
        const { code, message } = err as KeshaError;
        expect({ code, exit: exitCodeFor(err) }).toEqual({ code: "E_ENGINE_PROTOCOL", exit: 1 });
        expect(message).toContain(`${binPath} did not answer \`models --json\` within 2s`);
      } finally {
        restoreEnv();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    posixEngineTest(
      "an Engine that reports ASR installed passes the check though no ASR file is on disk",
      async () => {
        const home = mkdtempSync(join(tmpdir(), "kesha-status-check-engine-ready-"));
        try {
          writeModelStateEngine(join(home, "cache", "engine", "bin"), { asr: true, langId: false }, "coreml");
          const { stdout, stderr, exitCode } = await runCheck(home);
          expect({ exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        } finally {
          rmSync(home, { recursive: true, force: true });
        }
      },
      15_000,
    );
  });

  posixEngineTest(
    "an installed engine and ASR model exit 0 with nothing on stdout",
    async () => {
      const home = mkdtempSync(join(tmpdir(), "kesha-status-check-ready-"));
      try {
        writeOnnxEngine(home);
        writeAsrFiles(home, ASR_SIZES);
        const { stdout, stderr, exitCode } = await runCheck(home);
        expect({ exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
    15_000,
  );
});
