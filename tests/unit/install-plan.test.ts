import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { renderInstallPlan } from "../../src/install-plan";
import { engineVersion } from "../../src/package-info";
import { downloadedAssetNames } from "../../src/engine-targets";
import { REPO_ROOT } from "../helpers/repo";
import { writeModelStateEngine } from "../helpers/fake-engine";
import { tempDir } from "../helpers/temp-dir";
import modelPlan from "../../model-plan.json" with { type: "json" };

const savedEnv = {
  HOME: process.env.HOME,
  KESHA_CACHE_DIR: process.env.KESHA_CACHE_DIR,
  KESHA_ENGINE_BIN: process.env.KESHA_ENGINE_BIN,
};

function restoreEnv() {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

afterEach(restoreEnv);

describe("renderInstallPlan", () => {
  test("describes install economics without mutating local state", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-test-"));
    try {
      process.env.HOME = dir;
      process.env.KESHA_CACHE_DIR = join(dir, "cache");
      process.env.KESHA_ENGINE_BIN = join(dir, "engine", "bin", "kesha-engine");

      const output = await renderInstallPlan({ ttsLangs: ["en", "ru"] });

      expect(output).toContain("Kesha install plan");
      expect(output).toMatch(/ASR Parakeet TDT (Ultra|v3 \(CoreML\)):/);
      expect(output).toContain("Audio language ID ECAPA");
      expect(output).toContain("TTS");
      expect(output).toContain("Cold-cache Kesha-managed download:");
      expect(output).toContain("Expected Kesha-managed network for this run:");
      expect(output).toContain("No files are downloaded or changed by --plan.");
      expect(output).toContain("CoreML warm-up typically takes 1-2 min");
      expect(output).toContain("Run: kesha install --tts en ru");
      if (process.platform === "darwin" && process.arch === "arm64") {
        expect(output).toContain("Warm-ups:");
        expect(output).toContain("TTS Kokoro (ANE): staged and hash-verified by `kesha install --tts`");
        // Both staged sets, named where doctor names them (#831).
        expect(output).toContain(join("fluidaudio", "kokoro-82m-coreml", "ANE"));
        expect(output).toContain(join("fluidaudio", "kokoro)"));
        expect(output).toContain("outside Kesha's pinned model cache");
        expect(output).toContain("first synthesis compiles, it does not download");
        expect(output).not.toContain("TTS Kokoro (ANE): 0 B");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("--no-cache marks components for refresh", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-refresh-test-"));
    try {
      process.env.HOME = dir;
      process.env.KESHA_CACHE_DIR = join(dir, "cache");
      process.env.KESHA_ENGINE_BIN = join(dir, "engine", "bin", "kesha-engine");

      const output = await renderInstallPlan({ noCache: true, vad: true });

      expect(output).toContain("refresh");
      expect(output).toContain("VAD Silero v5");
      expect(output).toContain("Run: kesha install --no-cache --vad");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("--cohere plans the Cohere bundle with its size", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-cohere-test-"));
    try {
      process.env.HOME = dir;
      process.env.KESHA_CACHE_DIR = join(dir, "cache");
      process.env.KESHA_ENGINE_BIN = join(dir, "engine", "bin", "kesha-engine");

      const output = await renderInstallPlan({ cohere: true });

      expect(output).toContain("  - ASR Cohere Transcribe 2.0 Nano: 530 MB (529766194 bytes, needed, model cache)");
      expect(output).toContain("Run: kesha install --cohere");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("--gigaam for an ONNX engine plans the ONNX GigaAM and the VAD model it needs, with their sizes", async () => {
    const dir = tempDir("kesha-install-plan-gigaam-test-");
    process.env.HOME = dir;
    process.env.KESHA_CACHE_DIR = join(dir, "cache");
    process.env.KESHA_ENGINE_BIN = join(dir, "engine", "bin", "kesha-engine");

    const output = await renderInstallPlan({ gigaam: true, backend: "onnx" });

    expect(output).toContain("  - ASR GigaAM Multilingual v2: 804 MB (803982687 bytes, needed, model cache)");
    expect(output).toContain("  - VAD Silero v5: 2.3 MB (2327524 bytes, needed, model cache)");
    expect(output).toContain("Run: kesha install --onnx --gigaam");
    expect(existsSync(join(dir, "cache"))).toBe(false);
  });

  test("a CoreML plan with --gigaam names the preparation and its disk cost, an ONNX one does not", async () => {
    const dir = tempDir("kesha-install-plan-gigaam-warmup-test-");
    process.env.HOME = dir;
    process.env.KESHA_CACHE_DIR = join(dir, "cache");
    process.env.KESHA_ENGINE_BIN = join(dir, "engine", "bin", "kesha-engine");
    const line = "  - GigaAM (CoreML): about 7 s and a few GB of Core ML cache";

    expect(await renderInstallPlan({ gigaam: true, backend: "coreml" })).toContain(line);
    expect(await renderInstallPlan({ gigaam: true, backend: "onnx" })).not.toContain(line);
    expect(await renderInstallPlan({ backend: "coreml" })).not.toContain(line);
  });

  test("--gigaam for a CoreML engine plans the Core ML list without the ONNX encoder", async () => {
    const dir = tempDir("kesha-install-plan-gigaam-mac-test-");
    process.env.HOME = dir;
    process.env.KESHA_CACHE_DIR = join(dir, "cache");
    process.env.KESHA_ENGINE_BIN = join(dir, "engine", "bin", "kesha-engine");

    const output = await renderInstallPlan({ gigaam: true, backend: "coreml" });

    expect(output).toContain("  - ASR GigaAM Multilingual v2: 786 MB (786403016 bytes, needed, model cache)");
    expect(output).toContain("  - VAD Silero v5: 2.3 MB (2327524 bytes, needed, model cache)");
    expect(output).not.toContain("install will reject");
    expect(existsSync(join(dir, "cache"))).toBe(false);
  });

  test("--tts plan on non-darwin includes G2P + multilingual voice packs", async () => {
    if (process.platform === "darwin" && process.arch === "arm64") {
      // darwin-arm64 uses FluidAudio Kokoro warmup path, not the ONNX manifest
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-multilang-test-"));
    try {
      process.env.HOME = dir;
      process.env.KESHA_CACHE_DIR = join(dir, "cache");
      process.env.KESHA_ENGINE_BIN = join(dir, "engine", "bin", "kesha-engine");

      const output = await renderInstallPlan({ ttsLangs: ["en", "es", "fr", "it", "pt"] });

      // G2P CharsiuG2P component present in plan
      expect(output).toContain("G2P CharsiuG2P byt5-tiny");
      expect(output).toContain("multilingual G2P for es/fr/it/pt");

      // Kokoro component covers multilingual voices
      expect(output).toContain("TTS Kokoro graph + voices");
      expect(output).toContain("voices for en, es, fr, it, pt");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("plan with --tts en omits the Russian voice", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-tts-en-test-"));
    try {
      process.env.HOME = dir;
      process.env.KESHA_CACHE_DIR = join(dir, "cache");
      process.env.KESHA_ENGINE_BIN = join(dir, "engine", "bin", "kesha-engine");

      const out = await renderInstallPlan({ ttsLangs: ["en"] });
      expect(out).toContain("Kokoro");
      expect(out).not.toContain("GigaEdge RU");
      expect(out).toContain("--tts en");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("plan with --tts ru omits Kokoro graph component", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-tts-ru-test-"));
    try {
      process.env.HOME = dir;
      process.env.KESHA_CACHE_DIR = join(dir, "cache");
      process.env.KESHA_ENGINE_BIN = join(dir, "engine", "bin", "kesha-engine");

      const out = await renderInstallPlan({ ttsLangs: ["ru"] });
      expect(out).toContain("GigaEdge RU");
      expect(out).not.toContain("Kokoro");
      expect(out).toContain("--tts ru");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("darwin sidecar cache state follows installed filenames", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-sidecar-test-"));
    try {
      process.env.HOME = dir;
      process.env.KESHA_CACHE_DIR = join(dir, "cache");
      const engineDir = join(dir, "engine", "bin");
      process.env.KESHA_ENGINE_BIN = join(engineDir, "kesha-engine");
      mkdirSync(engineDir, { recursive: true });
      // kesha-textlang is staged under its unsuffixed filename (see
      // install-plan sidecarFilename); the plan reports the asset name.
      writeFileSync(join(engineDir, "kesha-textlang"), "sidecar");

      const output = await renderInstallPlan({ noCache: true });

      if (process.platform === "darwin" && process.arch === "arm64") {
        expect(output).toContain("Sidecar kesha-textlang-darwin-arm64");
        expect(output).toContain("refresh, GitHub release");
      } else {
        expect(output).not.toContain("Sidecar kesha-textlang-darwin-arm64");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the plan's download economics", () => {
  function withCache<T>(slug: string, run: (cacheRoot: string) => Promise<T>): Promise<T> {
    const dir = mkdtempSync(join(tmpdir(), `kesha-install-plan-${slug}-`));
    process.env.HOME = dir;
    process.env.KESHA_CACHE_DIR = join(dir, "cache");
    process.env.KESHA_ENGINE_BIN = join(dir, "engine", "bin", "kesha-engine");
    return run(join(dir, "cache")).finally(() => rmSync(dir, { recursive: true, force: true }));
  }

  function seed(cacheRoot: string, relPath: string, sizeBytes: number) {
    const path = join(cacheRoot, relPath);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
    truncateSync(path, sizeBytes);
  }

  const langIdBytes = modelPlan.langId.reduce((sum, f) => sum + f.sizeBytes, 0);
  const status = (plan: string, component: string) => new RegExp(`${component}: [^(]+\\([^,]+, (\\w+),`).exec(plan)?.[1];
  const total = (plan: string, label: string) => new RegExp(`${label}: (.+)`).exec(plan)?.[1];

  // Explicit --coreml/--onnx must beat the probe, or the plan quotes 0.73 GB nobody downloads (#684).
  test("the requested backend decides which ASR component is planned", async () => {
    await withCache("backend", async () => {
      const coreml = await renderInstallPlan({ backend: "coreml" });
      expect(coreml).toContain("ASR Parakeet TDT v3 (CoreML): ~");
      expect(coreml).toContain("FluidAudio cache");
      expect(coreml).not.toMatch(/ASR Parakeet TDT Ultra: /);

      const onnx = await renderInstallPlan({ backend: "onnx" });
      expect(onnx).toMatch(/ASR Parakeet TDT Ultra: [^(]+\(\d+ bytes,/);
      expect(onnx).not.toContain("(CoreML)");
      expect(onnx).not.toContain("FluidAudio cache");
    });
  });

  test("a component is cached only once every file is present at its pinned size", async () => {
    await withCache("cached", async (cacheRoot) => {
      expect(status(await renderInstallPlan({ backend: "onnx" }), "Audio language ID ECAPA")).toBe("needed");

      for (const file of modelPlan.langId) seed(cacheRoot, file.relPath, file.sizeBytes);
      expect(status(await renderInstallPlan({ backend: "onnx" }), "Audio language ID ECAPA")).toBe("cached");

      const firstLangId = modelPlan.langId[0];
      if (!firstLangId) throw new Error("model-plan.json langId is empty — fixture invariant broken");
      seed(cacheRoot, firstLangId.relPath, 0);
      expect(status(await renderInstallPlan({ backend: "onnx" }), "Audio language ID ECAPA")).toBe("needed");

      seed(cacheRoot, firstLangId.relPath, 1000);
      expect(status(await renderInstallPlan({ backend: "onnx" }), "Audio language ID ECAPA")).toBe("needed");
    });
  });

  test("a component quotes the sum of the files it covers", async () => {
    await withCache("sizes", async () => {
      const plan = await renderInstallPlan({ backend: "onnx" });
      expect(plan).toContain(`Audio language ID ECAPA: `);
      expect(plan).toContain(`(${langIdBytes} bytes,`);
    });
  });

  test("the run total drops only for cache hits the run will actually reuse", async () => {
    await withCache("totals", async (cacheRoot) => {
      const cold = "Cold-cache Kesha-managed download";
      const run = "Expected Kesha-managed network for this run";

      const empty = await renderInstallPlan({ backend: "onnx" });
      expect(total(empty, run)).toBe(total(empty, cold));

      for (const file of modelPlan.langId) seed(cacheRoot, file.relPath, file.sizeBytes);
      const warm = await renderInstallPlan({ backend: "onnx" });
      expect(total(warm, cold)).toBe(total(empty, cold));
      expect(total(warm, run)).not.toBe(total(warm, cold));

      // --no-cache re-downloads the hit, so it counts against this run again.
      const refresh = await renderInstallPlan({ backend: "onnx", noCache: true });
      expect(total(refresh, run)).toBe(total(refresh, cold));
    });
  });

  test("an ONNX plan names the Ultra model it downloads, a CoreML plan Parakeet v3", async () => {
    await withCache("asr-name", async () => {
      expect(await renderInstallPlan({ backend: "onnx" })).toContain("- ASR Parakeet TDT Ultra:");
      expect(await renderInstallPlan({ backend: "coreml" })).toContain("- ASR Parakeet TDT v3 (CoreML):");
    });
  });

  test("a bare plan promises nothing the flags did not ask for", async () => {
    await withCache("bare", async () => {
      const plan = await renderInstallPlan({ backend: "onnx" });
      expect(plan).not.toContain("VAD Silero v5");
      expect(plan).not.toContain("TTS");
      expect(plan).not.toContain("Warm-ups:");
    });
  });

  // FluidAudio fetches its own bundle, so it cannot sit under a "Kesha-managed" total (#684).
  test("a backend-fetched bundle is quoted apart from the managed totals", async () => {
    await withCache("external", async () => {
      const coreml = await renderInstallPlan({ backend: "coreml" });
      const onnx = await renderInstallPlan({ backend: "onnx" });
      const cold = "Cold-cache Kesha-managed download";

      expect(coreml).toContain("Additionally fetched by the backend into its own cache: ~644 MB");
      expect(onnx).not.toContain("Additionally fetched by the backend");
      expect(total(coreml, cold)).not.toBe(total(onnx, cold));
    });
  });
});

describe("release asset sizes come from the injected Engine pin", () => {
  const assetLine = /\n {2}- Engine kesha-engine-[^\n]*/;

  test("a source checkout, which carries no pin, shows the Engine size as unknown and leaves it out of the totals", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-unpinned-"));
    try {
      process.env.HOME = dir;
      process.env.KESHA_CACHE_DIR = join(dir, "cache");
      process.env.KESHA_ENGINE_BIN = join(dir, "engine", "bin", "kesha-engine");
      const output = await renderInstallPlan({});
      expect(output.match(assetLine)?.[0]).toContain("size unknown (not pinned in this build, needed,");
      expect(output).toMatch(/Not counted \(size unknown\): Engine kesha-engine-/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // A published tarball, not this checkout: src/ beside a package.json carrying kesha.engine.
  test("a published CLI shows the size its pin carries, and only for the Engine it pins", () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-pinned-"));
    try {
      cpSync(join(REPO_ROOT, "src"), join(dir, "src"), { recursive: true });
      cpSync(join(REPO_ROOT, "model-plan.json"), join(dir, "model-plan.json"));
      symlinkSync(join(REPO_ROOT, "node_modules"), join(dir, "node_modules"));
      const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
      const names = downloadedAssetNames();
      const pin = {
        version: "9.9.9",
        sha256: Object.fromEntries(names.map((name) => [name, "a".repeat(64)])),
        size: Object.fromEntries(names.map((name) => [name, 12_345_678])),
      };
      writeFileSync(join(dir, "package.json"), JSON.stringify({ ...pkg, kesha: { engine: pin } }));
      const render = (engineVersion?: string) => {
        const probe = `import { renderInstallPlan } from "./src/install-plan"; process.stdout.write(await renderInstallPlan(${JSON.stringify({ engineVersion })}));`;
        const run = Bun.spawnSync(["bun", "-e", probe], {
          cwd: dir,
          env: {
            ...process.env,
            HOME: dir,
            KESHA_CACHE_DIR: join(dir, "cache"),
            KESHA_ENGINE_BIN: join(dir, "engine", "kesha-engine"),
          },
        });
        return run.stdout.toString();
      };

      const pinned = render();
      expect(pinned.match(assetLine)?.[0]).toContain("12.3 MB (12345678 bytes, needed, GitHub release v9.9.9)");
      expect(pinned).not.toContain("Not counted");
      expect(render("9.9.8").match(assetLine)?.[0]).toContain("size unknown");
    } finally {
      unlinkSync(join(dir, "node_modules"));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("install plan with --engine-version (#738)", () => {
  test("an installed pin still reads as needed when the plan names another version", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-engine-version-"));
    try {
      process.env.HOME = dir;
      process.env.KESHA_CACHE_DIR = join(dir, "cache");
      const engineDir = join(dir, "engine", "bin");
      const binPath = join(engineDir, "kesha-engine");
      process.env.KESHA_ENGINE_BIN = binPath;
      mkdirSync(engineDir, { recursive: true });
      writeFileSync(binPath, "engine");
      writeFileSync(`${binPath}.version`, `${engineVersion}\n`);

      const pinned = await renderInstallPlan({});
      expect(pinned).toContain(`Engine release: v${engineVersion}`);
      expect(pinned).not.toContain("overrides the pinned");
      expect(pinned).toMatch(/Engine kesha-engine-[^:]+: [^(]+\([^,]+, cached,/);

      const overridden = await renderInstallPlan({ engineVersion: "9.9.9-alpha.1" });
      expect(overridden).toContain(`Engine release: v9.9.9-alpha.1 (overrides the pinned v${engineVersion})`);
      expect(overridden).toContain("GitHub release v9.9.9-alpha.1");
      expect(overridden).not.toContain(`GitHub release v${engineVersion}`);
      expect(overridden).toMatch(/Engine kesha-engine-[^:]+: [^(]+\([^,]+, needed,/);
      expect(overridden).toContain("Run: kesha install --engine-version 9.9.9-alpha.1");

      if (process.platform === "darwin" && process.arch === "arm64") {
        // A cold engine fetch re-downloads every sidecar, so present files are not cached work.
        writeFileSync(join(engineDir, "kesha-textlang"), "sidecar");
        expect(await renderInstallPlan({})).toMatch(/Sidecar kesha-textlang[^:]*: [^(]+\([^,]+, cached,/);
        expect(await renderInstallPlan({ engineVersion: "9.9.9-alpha.1" })).toMatch(/Sidecar kesha-textlang[^:]*: [^(]+\([^,]+, needed,/);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("install plan carries no platform block (#216)", () => {
  test("the plan never tells a reader the platform is blocked", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-block-"));
    try {
      process.env.HOME = dir;
      process.env.KESHA_CACHE_DIR = join(dir, "cache");
      process.env.KESHA_ENGINE_BIN = join(dir, "engine", "bin", "kesha-engine");

      const output = await renderInstallPlan({ ttsLangs: ["en"] });

      expect(output).not.toMatch(/blocked/i);
      expect(output).not.toMatch(/#216/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// T2-8: the darwin arm pushed an unsized warm-up, so every `--plan --tts <lang>` promised 0 B.
describe("the darwin-arm64 plan quotes the FluidAudio ANE bytes", () => {
  const darwinArmTest = process.platform === "darwin" && process.arch === "arm64" ? test : test.skip;

  const sum = (files: { sizeBytes: number }[]) => files.reduce((n, f) => n + f.sizeBytes, 0);
  const esPack = modelPlan.aneVoices.filter((f) => f.relPath.startsWith("e"));

  function stageHome(prefix: string): { home: string; cache: string; ane: string; g2p: string } {
    const home = mkdtempSync(join(tmpdir(), prefix));
    const cache = join(home, ".cache", "kesha");
    process.env.HOME = home;
    process.env.KESHA_CACHE_DIR = cache;
    process.env.KESHA_ENGINE_BIN = join(cache, "engine", "bin", "kesha-engine");
    return {
      home,
      cache,
      ane: join(cache, "fluidaudio", "kokoro-82m-coreml", "ANE"),
      g2p: join(cache, "fluidaudio", "kokoro"),
    };
  }

  function stageFiles(dir: string, files: { relPath: string; sizeBytes: number }[]): void {
    for (const { relPath, sizeBytes } of files) {
      const path = join(dir, relPath);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "");
      truncateSync(path, sizeBytes);
    }
  }

  darwinArmTest("a cold cache is charged for the chain, the G2P set and the voice pack", async () => {
    const staged = stageHome("kesha-plan-ane-cold-");
    try {
      const output = await renderInstallPlan({ ttsLangs: ["es"] });

      expect(output).toContain(`(${sum(modelPlan.aneEn)} bytes, needed,`);
      expect(output).toContain(`(${sum(modelPlan.kokoroG2p)} bytes, needed,`);
      expect(output).toContain(`(${sum(esPack)} bytes, needed,`);
      expect(output).not.toContain("Expected Kesha-managed network for this run: 0 B");
    } finally {
      rmSync(staged.home, { recursive: true, force: true });
    }
  });

  darwinArmTest("a staged language costs nothing and its neighbour still costs its pack", async () => {
    const staged = stageHome("kesha-plan-ane-staged-");
    try {
      stageFiles(staged.ane, modelPlan.aneEn);
      stageFiles(staged.g2p, modelPlan.kokoroG2p);
      stageFiles(
        staged.ane,
        modelPlan.aneVoices.filter((f) => /^[ab]/.test(f.relPath)),
      );

      const expectedNetwork = (out: string) => /Expected Kesha-managed network for this run: (.+)/.exec(out)?.[1];
      const english = await renderInstallPlan({ ttsLangs: ["en"] });
      expect(english).toContain(`(${sum(modelPlan.aneEn)} bytes, cached,`);
      expect(english).toContain(`(${sum(modelPlan.kokoroG2p)} bytes, cached,`);
      expect(expectedNetwork(english)).toBe(expectedNetwork(await renderInstallPlan({})));

      const spanish = await renderInstallPlan({ ttsLangs: ["es"] });
      expect(spanish).toContain(`(${sum(modelPlan.aneEn)} bytes, cached,`);
      expect(spanish).toContain(`(${sum(esPack)} bytes, needed,`);
    } finally {
      rmSync(staged.home, { recursive: true, force: true });
    }
  });

  darwinArmTest("Mandarin is charged for its own bundle, not the English chain", async () => {
    const staged = stageHome("kesha-plan-ane-zh-");
    try {
      const output = await renderInstallPlan({ ttsLangs: ["zh"] });

      const bundleBytes = sum(modelPlan.aneZh) + sum(modelPlan.aneZhG2p);
      expect(output).toContain(`(${bundleBytes} bytes, needed,`);
      expect(output).not.toContain(`(${sum(modelPlan.aneEn)} bytes,`);

      const zhDir = join(staged.cache, "fluidaudio", "kokoro-82m-coreml", "ANE-zh");
      stageFiles(zhDir, [...modelPlan.aneZh, ...modelPlan.aneZhG2p]);
      expect(await renderInstallPlan({ ttsLangs: ["zh"] })).toContain(`(${bundleBytes} bytes, cached,`);
    } finally {
      rmSync(staged.home, { recursive: true, force: true });
    }
  });
});

// #1677: with an Engine that advertises `models`, the plan takes cached-or-needed from it, not from file sizes.
describe("Engine model state", () => {
  const posixTest = process.platform === "win32" ? test.skip : test;
  const status = (plan: string, component: string) => new RegExp(`${component}: [^(]+\\([^,]+, (\\w+),`).exec(plan)?.[1];

  function stage(prefix: string, langId: boolean, installedVersion = engineVersion): { dir: string; cache: string } {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    const cache = join(dir, "cache");
    const binDir = join(dir, "engine", "bin");
    process.env.HOME = dir;
    process.env.KESHA_CACHE_DIR = cache;
    const binPath = writeModelStateEngine(binDir, { asr: false, langId, vad: false });
    writeFileSync(`${binPath}.version`, `${installedVersion}\n`);
    process.env.KESHA_ENGINE_BIN = binPath;
    return { dir, cache };
  }

  function seedLangId(cache: string, size: (pinned: number) => number): void {
    for (const file of modelPlan.langId) {
      const path = join(cache, file.relPath);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "");
      truncateSync(path, size(file.sizeBytes));
    }
  }

  posixTest("a component the Engine calls installed is cached though a file's size differs from the plan", async () => {
    const { dir, cache } = stage("kesha-install-plan-engine-installed-", true);
    try {
      seedLangId(cache, (pinned) => pinned + 1);
      expect(status(await renderInstallPlan({ backend: "onnx" }), "Audio language ID ECAPA")).toBe("cached");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixTest("an Engine the install replaces does not vouch for files the new one pins (#1728)", async () => {
    const { dir, cache } = stage("kesha-install-plan-engine-replaced-", true, "1.99.0");
    try {
      seedLangId(cache, (pinned) => pinned + 1);
      expect(status(await renderInstallPlan({ backend: "onnx" }), "Audio language ID ECAPA")).toBe("needed");
      seedLangId(cache, (pinned) => pinned);
      expect(status(await renderInstallPlan({ backend: "onnx" }), "Audio language ID ECAPA")).toBe("cached");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixTest("an Engine the install replaces does not choose the planned backend (#1777)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-replaced-backend-"));
    process.env.HOME = dir;
    process.env.KESHA_CACHE_DIR = join(dir, "cache");
    const releaseIsCoreml = process.platform === "darwin" && process.arch === "arm64";
    const binPath = writeModelStateEngine(
      join(dir, "engine", "bin"),
      { asr: true, langId: true, vad: true, gigaam: true },
      releaseIsCoreml ? "onnx" : "coreml",
    );
    process.env.KESHA_ENGINE_BIN = binPath;
    const asr = async (noCache = false) => /ASR Parakeet TDT ([^:]+):/.exec(await renderInstallPlan({ noCache }))?.[1];
    try {
      const replaced = await asr();
      writeFileSync(`${binPath}.version`, `${engineVersion}\n`);
      expect({ replaced, kept: await asr(), refetched: await asr(true) }).toEqual(
        releaseIsCoreml ? { replaced: "v3 (CoreML)", kept: "Ultra", refetched: "v3 (CoreML)" } : { replaced: "Ultra", kept: "v3 (CoreML)", refetched: "Ultra" },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Root can write to a 0555 directory, so under it the Engine is not read-only.
  (process.getuid?.() === 0 ? test.skip : posixTest)("--no-cache keeps a read-only Engine, so it still chooses the planned backend", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-read-only-backend-"));
    process.env.HOME = dir;
    process.env.KESHA_CACHE_DIR = join(dir, "cache");
    const releaseIsCoreml = process.platform === "darwin" && process.arch === "arm64";
    const binPath = writeModelStateEngine(join(dir, "engine", "bin"), { asr: true, langId: true, vad: true }, releaseIsCoreml ? "onnx" : "coreml");
    writeFileSync(`${binPath}.version`, `${engineVersion}\n`);
    process.env.KESHA_ENGINE_BIN = binPath;
    try {
      chmodSync(dirname(binPath), 0o555);
      expect(/ASR Parakeet TDT ([^:]+):/.exec(await renderInstallPlan({ noCache: true }))?.[1]).toBe(releaseIsCoreml ? "Ultra" : "v3 (CoreML)");
    } finally {
      chmodSync(dirname(binPath), 0o755);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixTest("an Engine that --no-cache replaces does not vouch for the FluidAudio bundle", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-refetched-state-"));
    process.env.HOME = dir;
    process.env.KESHA_CACHE_DIR = join(dir, "cache");
    const binPath = writeModelStateEngine(join(dir, "engine", "bin"), { asr: true, langId: true, vad: true }, "coreml");
    writeFileSync(`${binPath}.version`, `${engineVersion}\n`);
    process.env.KESHA_ENGINE_BIN = binPath;
    const asr = async (noCache: boolean) =>
      /ASR Parakeet TDT v3 \(CoreML\): [^(]+\([^,]+, (\w+),/.exec(await renderInstallPlan({ backend: "coreml", noCache }))?.[1];
    try {
      expect({ kept: await asr(false), replaced: await asr(true) }).toEqual({ kept: "cached", replaced: "needed" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Review finding #1756: the ONNX Engine's `asr` says nothing about FluidAudio, so its own check decides.
  posixTest("a CoreML plan under an ONNX Engine reads a complete FluidAudio cache as cached", async () => {
    const { dir } = stage("kesha-install-plan-engine-other-backend-", true);
    try {
      const fluid = join(dir, "Library", "Application Support", "FluidAudio", "Models", "parakeet-tdt-0.6b-v3");
      mkdirSync(fluid, { recursive: true });
      for (const name of ["Preprocessor.mlmodelc", "Encoder_v2.mlmodelc", "Decoder.mlmodelc", "JointDecisionv3.mlmodelc", "parakeet_vocab.json"]) {
        writeFileSync(join(fluid, name), "");
      }
      const plan = await renderInstallPlan({ backend: "coreml" });
      expect(/ASR Parakeet TDT v3 \(CoreML\): [^(]+\([^,]+, (\w+),/.exec(plan)?.[1]).toBe("cached");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixTest("an ONNX plan under a CoreML Engine that reports GigaAM installed judges the ONNX list by its files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-gigaam-other-backend-"));
    process.env.HOME = dir;
    process.env.KESHA_CACHE_DIR = join(dir, "cache");
    const binPath = writeModelStateEngine(join(dir, "engine", "bin"), { asr: true, langId: true, vad: true, gigaam: true }, "coreml");
    writeFileSync(`${binPath}.version`, `${engineVersion}\n`);
    process.env.KESHA_ENGINE_BIN = binPath;
    try {
      expect(await renderInstallPlan({ gigaam: true, backend: "onnx" })).toContain(
        "  - ASR GigaAM Multilingual v2: 804 MB (803982687 bytes, needed, model cache)",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixTest("a plan without --gigaam lists the preparation only when both of its models are installed", async () => {
    for (const vad of [true, false]) {
      const dir = tempDir("kesha-install-plan-gigaam-installed-");
      process.env.HOME = dir;
      process.env.KESHA_CACHE_DIR = join(dir, "cache");
      const binPath = writeModelStateEngine(join(dir, "engine", "bin"), { asr: true, langId: true, vad, gigaam: true }, "coreml");
      writeFileSync(`${binPath}.version`, `${engineVersion}\n`);
      process.env.KESHA_ENGINE_BIN = binPath;

      expect((await renderInstallPlan({ backend: "coreml" })).includes("- GigaAM (CoreML):")).toBe(vad);
    }
  });

  test("the preparation is listed when GigaAM and VAD will both be there after the install", async () => {
    const { gigaamCoreml, vad } = modelPlan;
    for (const [onDisk, options, listed] of [
      [[], { gigaam: true }, true],
      [[], { vad: true }, false],
      [vad, {}, false],
      [gigaamCoreml, {}, false],
      [gigaamCoreml, { vad: true }, true],
      [[...gigaamCoreml, ...vad], {}, true],
    ] as const) {
      const dir = tempDir("kesha-install-plan-gigaam-disk-");
      process.env.HOME = dir;
      process.env.KESHA_CACHE_DIR = join(dir, "cache");
      process.env.KESHA_ENGINE_BIN = join(dir, "engine", "bin", "kesha-engine");
      for (const file of onDisk) {
        const path = join(dir, "cache", file.relPath);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, "");
        truncateSync(path, file.sizeBytes);
      }

      const plan = await renderInstallPlan({ backend: "coreml", ...options });

      expect(plan.includes("- GigaAM (CoreML):"), `${onDisk.length} files, ${JSON.stringify(options)}`).toBe(listed);
    }
  });

  // Engines before v2.10 load the 6-bit Encoder.mlmodelc, so a plan for one must judge the bundle by it.
  posixTest("a CoreML plan for an older --engine-version reads a complete 6-bit bundle as cached", async () => {
    const { dir } = stage("kesha-install-plan-older-engine-", true);
    try {
      const fluid = join(dir, "Library", "Application Support", "FluidAudio", "Models", "parakeet-tdt-0.6b-v3");
      mkdirSync(fluid, { recursive: true });
      for (const name of ["Preprocessor.mlmodelc", "Encoder.mlmodelc", "Decoder.mlmodelc", "JointDecisionv3.mlmodelc", "parakeet_vocab.json"]) {
        writeFileSync(join(fluid, name), "");
      }
      const state = async (engineVersion?: string) =>
        /ASR Parakeet TDT v3 \(CoreML\): [^(]+\([^,]+, (\w+),/.exec(await renderInstallPlan({ backend: "coreml", engineVersion }))?.[1];
      expect({ older: await state("2.7.0"), current: await state() }).toEqual({ older: "cached", current: "needed" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an ONNX plan for an engine before v2.11 counts the fp32 encoder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-fp32-"));
    process.env.HOME = dir;
    process.env.KESHA_CACHE_DIR = join(dir, "cache");
    process.env.KESHA_ENGINE_BIN = join(dir, "engine", "kesha-engine");
    try {
      const bytes = async (engineVersion: string) =>
        /ASR Parakeet TDT Ultra: [^(]+\((\d+) bytes/.exec(await renderInstallPlan({ backend: "onnx", engineVersion }))?.[1];
      expect({ before: await bytes("2.10.0"), beta: await bytes("2.11.0-beta.1"), after: await bytes("2.11.0") }).toEqual({
        before: "2549945622",
        beta: "728003112",
        after: "728003112",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a Russian plan for an engine before v2.11 counts the Vosk files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-vosk-"));
    process.env.HOME = dir;
    process.env.KESHA_CACHE_DIR = join(dir, "cache");
    process.env.KESHA_ENGINE_BIN = join(dir, "engine", "kesha-engine");
    try {
      const voice = async (engineVersion: string) =>
        /(TTS (?:Vosk|GigaEdge) RU): [^(]+\((\d+) bytes/.exec(await renderInstallPlan({ ttsLangs: ["ru"], engineVersion }))?.slice(1);
      expect({ before: await voice("2.10.0"), beta: await voice("2.11.0-beta.1"), after: await voice("2.11.0"), unparsable: await voice("nightly") }).toEqual({
        before: ["TTS Vosk RU", "936889487"],
        beta: ["TTS GigaEdge RU", "279639309"],
        after: ["TTS GigaEdge RU", "279639309"],
        unparsable: ["TTS GigaEdge RU", "279639309"],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixTest("the Engine's own answer decides whether the Russian voice is installed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-ru-state-"));
    process.env.HOME = dir;
    process.env.KESHA_CACHE_DIR = join(dir, "cache");
    const binPath = writeModelStateEngine(join(dir, "engine", "bin"), { asr: true, langId: true, vad: true, gigaedgeRu: true });
    writeFileSync(`${binPath}.version`, `${engineVersion}\n`);
    process.env.KESHA_ENGINE_BIN = binPath;
    try {
      expect(status(await renderInstallPlan({ ttsLangs: ["ru"] }), "TTS GigaEdge RU")).toBe("cached");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  posixTest("a component the Engine calls missing is a download though every file is there at its pinned size", async () => {
    const { dir, cache } = stage("kesha-install-plan-engine-missing-", false);
    try {
      seedLangId(cache, (pinned) => pinned);
      expect(status(await renderInstallPlan({ backend: "onnx" }), "Audio language ID ECAPA")).toBe("needed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
