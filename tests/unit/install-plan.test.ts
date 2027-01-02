import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { renderInstallPlan } from "../../src/install-plan";
import { engineVersion } from "../../src/package-info";
import { downloadedAssetNames, isDarwinArm64 } from "../../src/engine-targets";
import { REPO_ROOT } from "../helpers/repo";
import { writeFakeEngine, writeModelStateEngine } from "../helpers/fake-engine";
import { removeTempDir, tempDir } from "../helpers/temp-dir";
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

/** A published tarball, not this checkout: src/ beside a package.json carrying kesha.engine. */
function stagePublishedCli(dir: string, pin: { version: string; sha256: string; size: number }): void {
  cpSync(join(REPO_ROOT, "src"), join(dir, "src"), { recursive: true });
  cpSync(join(REPO_ROOT, "model-plan.json"), join(dir, "model-plan.json"));
  symlinkSync(join(REPO_ROOT, "node_modules"), join(dir, "node_modules"));
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
  const perAsset = <T>(value: T) => Object.fromEntries(downloadedAssetNames().map((name) => [name, value]));
  const engine = { version: pin.version, sha256: perAsset(pin.sha256), size: perAsset(pin.size) };
  writeFileSync(join(dir, "package.json"), JSON.stringify({ ...pkg, kesha: { engine } }));
}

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
      removeTempDir(dir);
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
      removeTempDir(dir);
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
      removeTempDir(dir);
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
    expect(output).toContain("long-audio preprocessing; --gigaam installs it to cut speech at pauses");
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
      removeTempDir(dir);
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
      removeTempDir(dir);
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
      removeTempDir(dir);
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
      removeTempDir(dir);
    }
  });
});

describe("the plan's download economics", () => {
  function withCache<T>(slug: string, run: (cacheRoot: string) => Promise<T>): Promise<T> {
    const dir = mkdtempSync(join(tmpdir(), `kesha-install-plan-${slug}-`));
    process.env.HOME = dir;
    process.env.KESHA_CACHE_DIR = join(dir, "cache");
    process.env.KESHA_ENGINE_BIN = join(dir, "engine", "bin", "kesha-engine");
    return run(join(dir, "cache")).finally(() => removeTempDir(dir));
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

      seed(cacheRoot, "models/lang-id-ecapa", 1);
      expect(status(await renderInstallPlan({ backend: "onnx" }), "Audio language ID ECAPA")).toBe("needed");
      unlinkSync(join(cacheRoot, "models/lang-id-ecapa"));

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

  test("a component with one missing file counts that file, not the whole component (#2000)", async () => {
    await withCache("missing-file", async (cacheRoot) => {
      for (const file of [...modelPlan.asr, ...modelPlan.langId]) seed(cacheRoot, file.relPath, file.sizeBytes);
      unlinkSync(join(cacheRoot, "models/lang-id-ecapa/config.json"));

      const plan = await renderInstallPlan({ backend: "onnx" });
      expect(plan).toContain("  - Audio language ID ECAPA: 86.1 MB (86088506 bytes, needed, model cache)\n    this run downloads 174 B of it\n");
      expect(total(plan, "Expected Kesha-managed network for this run")).toBe("174 B");

      seed(cacheRoot, "models/lang-id-ecapa/labels.json", 645);
      expect(total(await renderInstallPlan({ backend: "onnx" }), "Expected Kesha-managed network for this run")).toBe("820 B");

      const refresh = await renderInstallPlan({ backend: "onnx", noCache: true });
      expect(refresh).not.toContain("this run downloads");
      expect(total(refresh, "Expected Kesha-managed network for this run")).toBe("814 MB");
    });
  });

  test("an installed model the command does not name is listed only for the files the install replaces (#2011)", async () => {
    await withCache("replaced-model", async (cacheRoot) => {
      for (const file of [...modelPlan.asr, ...modelPlan.langId]) seed(cacheRoot, file.relPath, file.sizeBytes);
      const before = await renderInstallPlan({ backend: "onnx" });
      // The encoder is missing: the install brings installed files up to date and fetches no absent one.
      const installed = modelPlan.gigaam.filter((file) => !file.relPath.includes("encoder"));
      expect(installed).toHaveLength(4);
      for (const file of installed) seed(cacheRoot, file.relPath, file.sizeBytes);
      expect(await renderInstallPlan({ backend: "onnx" })).toBe(before);

      seed(cacheRoot, "models/gigaam-multilingual-v2/multilingual_v2_rnnt_e2e_vocab.txt", 5);
      seed(cacheRoot, "models/gigaam-multilingual-v2/gigaam_v4.onnx", 44360);
      const line =
        "  - ASR GigaAM Multilingual v2: 84.8 KB (84760 bytes, needed, model cache)\n    installed earlier; the install replaces its files that changed\n";
      const plan = await renderInstallPlan({ backend: "onnx" });
      expect(plan).toContain(line);
      expect(total(plan, "Expected Kesha-managed network for this run")).toBe("84.8 KB");
      expect(await renderInstallPlan({ backend: "onnx", noCache: true })).toContain(line);

      expect((await renderInstallPlan({ backend: "onnx", gigaam: true })).match(/ASR GigaAM/g)).toHaveLength(1);
      seed(cacheRoot, "models/gigaam-multilingual-v2/multilingual_v2_rnnt_encoder.int8.onnx", 5);
      const encoder = await renderInstallPlan({ backend: "onnx" });
      expect(encoder).toContain("(796208433 bytes, needed, model cache)\n    installed earlier; ");
      expect(total(encoder, "Cold-cache Kesha-managed download")).toBe("814 MB");
      // A Core ML engine shares the two small files but reads another encoder.
      expect(await renderInstallPlan({ backend: "coreml" })).toContain(line);
      expect(await renderInstallPlan({ backend: "onnx", engineVersion: "0.0.1" })).not.toContain("ASR GigaAM");
    });
  });

  test("changed files of Cohere, VAD and the Russian voice are listed too, Cohere only for a Core ML engine (#2011)", async () => {
    await withCache("replaced-others", async (cacheRoot) => {
      seed(cacheRoot, "models/cohere-transcribe-2.0-nano/vocab.json", 5);
      for (const files of [modelPlan.vad, modelPlan.gigaedgeRu]) seed(cacheRoot, files[0]!.relPath, 5);

      const coreml = await renderInstallPlan({ backend: "coreml" });
      expect(coreml).toContain("  - ASR Cohere Transcribe 2.0 Nano: 322 KB (322131 bytes, needed, model cache)\n");
      const onnx = await renderInstallPlan({ backend: "onnx" });
      expect(onnx).not.toContain("Cohere");
      for (const plan of [coreml, onnx]) {
        expect(plan).toContain(`(${modelPlan.vad[0]!.sizeBytes} bytes, needed, model cache)\n    installed earlier; `);
        expect(plan).toContain(`(${modelPlan.gigaedgeRu[0]!.sizeBytes} bytes, needed, model cache)\n    installed earlier; `);
      }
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
      removeTempDir(dir);
    }
  });

  test("a published CLI shows the size its pin carries, and only for the Engine it pins", () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-pinned-"));
    try {
      stagePublishedCli(dir, { version: "9.9.9", sha256: "a".repeat(64), size: 12_345_678 });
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
      removeTempDir(dir);
    }
  });
});

describe("the plan checks the installed Engine of the pinned version before it runs it (#2022)", () => {
  const PUBLISHED = "the published engine";
  const sha256 = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const engineLine = /- Engine kesha-engine-[^:]+: [^(]+\([^,]+, (\w+),/;
  const total = (plan: string, label: string) => new RegExp(`${label}: (.+)`).exec(plan)?.[1];

  /** A published CLI that pins PUBLISHED at 5 GB, over an installed Engine of that version with other bytes, which records each run. */
  function stage() {
    const dir = tempDir("kesha-plan-hash-first-");
    const cli = join(dir, "cli");
    const home = join(dir, "home");
    const engineDir = join(home, "cache", "engine", "bin");
    const runs = join(dir, "runs");
    mkdirSync(cli);
    stagePublishedCli(cli, { version: "9.9.9", sha256: sha256(PUBLISHED), size: 5_000_000_000 });
    const script = writeModelStateEngine(engineDir, { langId: true });
    writeFileSync(script, readFileSync(script, "utf8").replace("#!/bin/sh\n", `#!/bin/sh\necho "$*" >> '${runs}'\n`));
    // On Windows the installed Engine is the launcher beside the script, a hard link every test shares: never write to it.
    const binPath = process.platform === "win32" ? `${script}.exe` : script;
    writeFileSync(`${binPath}.version`, "9.9.9\n");
    writeFileSync(join(engineDir, "kesha-textlang"), "sidecar");
    writeFileSync(runs, "");

    async function plan(...args: string[]) {
      const entry = `import { runCommand } from "citty"; import { installCommand } from "./src/cli/install.ts"; await runCommand(installCommand, { rawArgs: ${JSON.stringify(["--plan", ...args])} });`;
      const { KESHA_ENGINE_BIN: _, ...inherited } = process.env;
      const proc = Bun.spawn([process.execPath, "-e", entry], {
        cwd: cli,
        env: {
          ...inherited,
          HOME: home,
          KESHA_HOME: home,
          KESHA_CACHE_DIR: join(home, "cache"),
          KESHA_LOG_DIR: join(home, "logs"),
          BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      return { stdout, stderr, exitCode, runs: readFileSync(runs, "utf8") };
    }

    const files = () =>
      readdirSync(home, { recursive: true, encoding: "utf8" })
        .sort()
        .map((name) => `${name} ${statSync(join(home, name)).mtimeMs}`);
    return { binPath, plan, files };
  }

  test("an altered Engine is a download, never runs and stays as it was", async () => {
    const { plan, files } = stage();
    const before = files();

    const { stdout, stderr, exitCode, runs } = await plan();

    expect(runs).toBe("");
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
    expect(engineLine.exec(stdout)?.[1]).toBe("needed");
    if (isDarwinArm64()) expect(stdout).toMatch(/Sidecar kesha-textlang[^:]*: [^(]+\([^,]+, needed,/);
    // No model is installed either, so the run downloads everything the plan lists.
    expect(total(stdout, "Expected Kesha-managed network for this run")).toBe(total(stdout, "Cold-cache Kesha-managed download"));
    expect(files()).toEqual(before);
  }, 30_000);

  test("an altered Engine does not run when the plan is for another release either", async () => {
    const { plan } = stage();

    const { exitCode, runs } = await plan("--engine-version", "8.8.8");

    expect({ exitCode, runs }).toEqual({ exitCode: 0, runs: "" });
  }, 30_000);

  // Windows ignores the mode, and root reads through it.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "an Engine that cannot be read is a download, not a failed plan",
    async () => {
      const { binPath, plan } = stage();
      chmodSync(binPath, 0o111);

      const { stdout, exitCode } = await plan();

      expect(exitCode).toBe(0);
      expect(engineLine.exec(stdout)?.[1]).toBe("needed");
    },
    30_000,
  );

  test("an Engine that macOS signing changed after its check answers for its models", async () => {
    const { binPath, plan } = stage();
    writeFileSync(`${binPath}.signed-sha256`, `${sha256(PUBLISHED)} ${sha256(readFileSync(binPath))}\n`);

    const { stdout, runs } = await plan();

    expect(runs).toContain("describe\nmodels --json\n");
    expect(engineLine.exec(stdout)?.[1]).toBe("cached");
    expect(stdout).toMatch(/Audio language ID ECAPA: [^(]+\([^,]+, cached,/);
  }, 30_000);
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
      removeTempDir(dir);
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
      removeTempDir(dir);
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
      removeTempDir(staged.home);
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

      const both = await renderInstallPlan({ ttsLangs: ["en", "es"], backend: "onnx" });
      expect(both).toContain("  - TTS Kokoro ANE voice packs: 11.0 MB (10967040 bytes, needed, FluidAudio bundle)");
      expect(both).toContain("    this run downloads 522 KB of it\n");

      unlinkSync(join(staged.ane, "KokoroVocoder.mlmodelc/model.mil"));
      unlinkSync(join(staged.g2p, "G2PEncoder.mlmodelc/model.mil"));
      const purged = await renderInstallPlan({ ttsLangs: ["en"] });
      expect(purged).toContain("(132161156 bytes, needed, FluidAudio bundle)\n    this run downloads 49.2 MB of it\n");
      expect(purged).toContain("(12015574 bytes, needed, FluidAudio bundle)\n    this run downloads 20.4 KB of it\n");

      stageFiles(staged.ane, [
        { relPath: "em_alex.bin", sizeBytes: 5 },
        { relPath: "KokoroVocoder.mlmodelc/metadata.json", sizeBytes: 5 },
      ]);
      const replaced = "  - TTS Kokoro ANE voice packs: 522 KB (522240 bytes, needed, FluidAudio bundle)\n    installed earlier; ";
      expect(await renderInstallPlan({ ttsLangs: ["en"] })).toContain(replaced);
      // The install deletes the Vocoder bundle, which has no `model.mil`, and fetches it only for `--tts`.
      const bare = await renderInstallPlan({});
      expect(bare).toContain(replaced);
      expect(bare).not.toContain("TTS Kokoro ANE chain");

      const mandarin = join(dirname(staged.ane), "ANE-zh");
      stageFiles(mandarin, [...modelPlan.aneZh, ...modelPlan.aneZhG2p]);
      stageFiles(mandarin, [{ relPath: "KokoroAlbert.mlmodelc/metadata.json", sizeBytes: 5 }]);
      expect(await renderInstallPlan({ ttsLangs: ["en"] })).toContain(
        "  - TTS Kokoro ANE Mandarin bundle: 2.5 KB (2480 bytes, needed, FluidAudio bundle)\n    installed earlier; ",
      );
    } finally {
      removeTempDir(staged.home);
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

      unlinkSync(join(zhDir, "g2pw/g2pw.mlmodelc/model.mil"));
      expect(await renderInstallPlan({ ttsLangs: ["zh"] })).toContain("    this run downloads 160 MB of it\n");
    } finally {
      removeTempDir(staged.home);
    }
  });
});

// #1677: with an Engine that advertises `models`, the plan takes cached-or-needed from it, not from file sizes.
describe("Engine model state", () => {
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

  async function planVad(): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    const env: Record<string, string | undefined> = { ...process.env, NO_COLOR: "1" };
    const proc = Bun.spawn([process.execPath, "bin/kesha.js", "install", "--plan", "--vad"], { stdout: "pipe", stderr: "pipe", cwd: REPO_ROOT, env });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { stdout, stderr, exitCode };
  }

  test("an Engine whose models command fails leaves the plan to the files on disk, with a warning (#2026)", async () => {
    const { dir, cache } = stage("kesha-install-plan-engine-models-fail-", false);
    try {
      const otherBackend = isDarwinArm64() ? "onnx" : "coreml";
      writeModelStateEngine(join(dir, "engine", "bin"), null, otherBackend);
      seedLangId(cache, (pinned) => pinned);

      const { stdout, stderr, exitCode } = await planVad();

      expect(stderr).toContain(
        "`kesha-engine models --json` failed (E_CACHE_CORRUPT): models dir unreadable; model state below comes from the CLI's own file checks",
      );
      expect({ exitCode, langId: status(stdout, "Audio language ID ECAPA"), vad: status(stdout, "VAD Silero v5") }).toEqual({
        exitCode: 0,
        langId: "cached",
        vad: "needed",
      });
      expect(/ASR Parakeet TDT ([^:]+):/.exec(stdout)?.[1]).toBe(isDarwinArm64() ? "Ultra" : "v3 (CoreML)");
    } finally {
      removeTempDir(dir);
    }
  });

  test("an Engine that fails to describe itself is not asked for its models, and the plan has no warning", async () => {
    const { dir } = stage("kesha-install-plan-engine-describe-fail-", true);
    try {
      const runs = join(dir, "runs");
      const script = writeFakeEngine(join(dir, "engine", "bin"), null);
      writeFileSync(script, readFileSync(script, "utf8").replace("#!/bin/sh\n", `#!/bin/sh\necho "$*" >> '${runs}'\n`));

      const { stdout, stderr, exitCode } = await planVad();

      expect(new Set(readFileSync(runs, "utf8").trim().split("\n"))).toEqual(new Set(["describe"]));
      expect({ exitCode, stderr, vad: status(stdout, "VAD Silero v5") }).toEqual({ exitCode: 0, stderr: "", vad: "needed" });
    } finally {
      removeTempDir(dir);
    }
  });

  test("a component the Engine calls installed is cached though a file's size differs from the plan", async () => {
    const { dir, cache } = stage("kesha-install-plan-engine-installed-", true);
    try {
      seedLangId(cache, (pinned) => pinned + 1);
      expect(status(await renderInstallPlan({ backend: "onnx" }), "Audio language ID ECAPA")).toBe("cached");
    } finally {
      removeTempDir(dir);
    }
  });

  // The Nix flake builds its Engine for an Apple Silicon Mac with the `portable` profile (#2018).
  test.skipIf(!isDarwinArm64())("the plan names the voice files of the kept Engine's build, not those of the Mac", async () => {
    const { dir, cache } = stage("kesha-install-plan-engine-onnx-voices-", true);
    try {
      const graph = join(cache, modelPlan.kokoroGraph.relPath);
      mkdirSync(dirname(graph), { recursive: true });
      writeFileSync(graph, "stale");

      const asked = await renderInstallPlan({ ttsLangs: ["en", "es"] });
      const unasked = await renderInstallPlan();

      expect(asked).toContain("  - TTS Kokoro graph + voices: ");
      expect(asked).toContain("  - G2P CharsiuG2P byt5-tiny: ");
      expect(asked).not.toMatch(/ANE|FluidAudio/);
      expect(unasked).toMatch(/- TTS Kokoro graph \+ voices: [^\n]+\n {4}installed earlier; the install replaces its files that changed/);

      writeFileSync(`${process.env.KESHA_ENGINE_BIN}.version`, "2.15.0\n");
      const replaced = await renderInstallPlan({ ttsLangs: ["en", "es"] });
      writeModelStateEngine(join(dir, "engine", "bin"), { langId: true }, "coreml");
      writeFileSync(`${process.env.KESHA_ENGINE_BIN}.version`, `${engineVersion}\n`);
      const keptCoreml = await renderInstallPlan({ ttsLangs: ["en", "es"] });
      for (const release of [replaced, keptCoreml]) {
        expect(release).toContain("  - TTS Kokoro ANE chain: ");
        expect(release).not.toContain("TTS Kokoro graph + voices");
      }
    } finally {
      removeTempDir(dir);
    }
  });

  test("an Engine the install replaces does not vouch for files the new one pins (#1728)", async () => {
    const { dir, cache } = stage("kesha-install-plan-engine-replaced-", true, "1.99.0");
    try {
      seedLangId(cache, (pinned) => pinned + 1);
      expect(status(await renderInstallPlan({ backend: "onnx" }), "Audio language ID ECAPA")).toBe("needed");
      seedLangId(cache, (pinned) => pinned);
      expect(status(await renderInstallPlan({ backend: "onnx" }), "Audio language ID ECAPA")).toBe("cached");
    } finally {
      removeTempDir(dir);
    }
  });

  test("an Engine the install replaces does not choose the planned backend (#1777)", async () => {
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
      removeTempDir(dir);
    }
  });

  // Root can write to a 0555 directory, and Windows ignores the mode, so there the Engine is not read-only.
  (process.platform === "win32" || process.getuid?.() === 0 ? test.skip : test)(
    "--no-cache keeps a read-only Engine, so it still chooses the planned backend",
    async () => {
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
        removeTempDir(dir);
      }
    },
  );

  test("an Engine that --no-cache replaces does not vouch for the FluidAudio bundle", async () => {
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
      removeTempDir(dir);
    }
  });

  // Review finding #1756: the ONNX Engine's `asr` says nothing about FluidAudio, so its own check decides.
  test("a CoreML plan under an ONNX Engine reads a complete FluidAudio cache as cached", async () => {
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
      removeTempDir(dir);
    }
  });

  test("an ONNX plan under a CoreML Engine that reports GigaAM installed judges the ONNX list by its files", async () => {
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
      removeTempDir(dir);
    }
  });

  test("an ONNX plan before any Engine exists counts every file of the speech, language ID and Russian voice models", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-sizes-"));
    process.env.HOME = dir;
    process.env.KESHA_CACHE_DIR = join(dir, "cache");
    process.env.KESHA_ENGINE_BIN = join(dir, "engine", "kesha-engine");
    try {
      const plan = await renderInstallPlan({ backend: "onnx", ttsLangs: ["ru"] });
      const bytes = (name: string) => new RegExp(`${name}: [^(]+\\((\\d+) bytes, needed`).exec(plan)?.[1];
      expect([bytes("ASR Parakeet TDT Ultra"), bytes("Audio language ID ECAPA"), bytes("TTS GigaEdge RU")]).toEqual(["727958289", "86088506", "279639309"]);
    } finally {
      removeTempDir(dir);
    }
  });

  test("the Engine's own answer decides whether the Russian voice is installed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-install-plan-ru-state-"));
    process.env.HOME = dir;
    process.env.KESHA_CACHE_DIR = join(dir, "cache");
    const binPath = writeModelStateEngine(join(dir, "engine", "bin"), { asr: true, langId: true, vad: true, gigaedgeRu: true });
    writeFileSync(`${binPath}.version`, `${engineVersion}\n`);
    process.env.KESHA_ENGINE_BIN = binPath;
    try {
      expect(status(await renderInstallPlan({ ttsLangs: ["ru"] }), "TTS GigaEdge RU")).toBe("cached");
    } finally {
      removeTempDir(dir);
    }
  });

  const network = (plan: string) => /Expected Kesha-managed network for this run: (.+)/.exec(plan)?.[1];

  test("a file of another size counts though the Engine calls its component installed: the install checks the hash", async () => {
    const { dir, cache } = stage("kesha-install-plan-engine-wrong-size-", true);
    try {
      seedLangId(cache, (pinned) => (pinned === 174 ? 173 : pinned));
      const plan = await renderInstallPlan({ backend: "coreml" });
      expect({ status: status(plan, "Audio language ID ECAPA"), network: network(plan) }).toEqual({ status: "cached", network: "174 B" });
      expect(plan).toContain("(86088506 bytes, cached, model cache)\n    this run downloads 174 B of it\n");
    } finally {
      removeTempDir(dir);
    }
  });

  test("a kept Engine of another version answers for its own files, which this CLI's sizes do not describe", async () => {
    const { dir, cache } = stage("kesha-install-plan-engine-other-pins-", true, "2.15.0");
    try {
      seedLangId(cache, (pinned) => pinned + 1);
      expect(network(await renderInstallPlan({ backend: "coreml", engineVersion: "2.15.0" }))).toBe("0 B");
      writeModelStateEngine(join(dir, "engine", "bin"), { asr: false, langId: false, vad: false });
      expect(network(await renderInstallPlan({ backend: "coreml", engineVersion: "2.15.0" }))).toBe("86.1 MB");
    } finally {
      removeTempDir(dir);
    }
  });

  test("a component the Engine calls missing counts in full when every file is there: it looks elsewhere", async () => {
    const { dir, cache } = stage("kesha-install-plan-engine-elsewhere-", false);
    try {
      seedLangId(cache, (pinned) => pinned);
      expect(network(await renderInstallPlan({ backend: "coreml" }))).toBe("86.1 MB");
    } finally {
      removeTempDir(dir);
    }
  });

  test("a component the Engine calls missing is a download though every file is there at its pinned size", async () => {
    const { dir, cache } = stage("kesha-install-plan-engine-missing-", false);
    try {
      seedLangId(cache, (pinned) => pinned);
      expect(status(await renderInstallPlan({ backend: "onnx" }), "Audio language ID ECAPA")).toBe("needed");
    } finally {
      removeTempDir(dir);
    }
  });
});
