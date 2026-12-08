import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { KOKORO_ANE_EN_REQUIRED, KOKORO_G2P_REQUIRED, kokoroAneComponents, kokoroTtsLanguages } from "../../src/kokoro-ane";
import { collectDoctorReport } from "../../src/doctor";
import { renderInstallPlan } from "../../src/install-plan";
import { rustModelsSource } from "../helpers/rust-models-source";

const DARWIN = { platform: "darwin", arch: "arm64" } as const;

function write(path: string, bytes = 4): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "x".repeat(bytes));
}

function withHome(run: (home: string, cacheRoot: string) => void): void {
  const home = mkdtempSync(join(tmpdir(), "kesha-kokoro-ane-"));
  try {
    run(home, join(home, ".cache", "kesha"));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function componentsIn(home: string, cacheRoot: string) {
  return kokoroAneComponents({ ...DARWIN, homeDir: home, cacheRoot });
}

function byLabel(home: string, cacheRoot: string) {
  return Object.fromEntries(componentsIn(home, cacheRoot).map((c) => [c.label, c]));
}

function stage(dir: string, required: readonly string[]): void {
  for (const entry of required) write(join(dir, entry));
}

const freshAne = (cacheRoot: string) => join(cacheRoot, "fluidaudio", "kokoro-82m-coreml", "ANE");
const legacyAne = (home: string) => join(home, ".cache", "fluidaudio", "Models", "kokoro-82m-coreml", "ANE");
const freshG2p = (cacheRoot: string) => join(cacheRoot, "fluidaudio", "kokoro");
const legacyG2p = (home: string) => join(home, ".cache", "fluidaudio", "Models", "kokoro");
const aneZh = (cacheRoot: string) => join(cacheRoot, "fluidaudio", "kokoro-82m-coreml", "ANE-zh");

describe("kokoroAneComponents", () => {
  test("a machine that never installed TTS reports both sets absent", () => {
    withHome((home, cacheRoot) => {
      const components = componentsIn(home, cacheRoot);
      expect(components.map((c) => c.label)).toEqual(["TTS (Kokoro ANE)", "TTS (Kokoro G2P)"]);
      expect(components.every((c) => !c.exists)).toBe(true);
      expect(components[0]!.missing).toEqual(KOKORO_ANE_EN_REQUIRED);
      expect(components[1]!.missing).toEqual(KOKORO_G2P_REQUIRED);
    });
  });

  test("a complete staging reports no missing entries", () => {
    withHome((home, cacheRoot) => {
      stage(freshAne(cacheRoot), KOKORO_ANE_EN_REQUIRED);
      stage(freshG2p(cacheRoot), KOKORO_G2P_REQUIRED);

      for (const component of componentsIn(home, cacheRoot)) {
        expect(component.exists).toBe(true);
        expect(component.missing).toEqual([]);
        expect(component.sizeBytes).toBeGreaterThan(0);
      }
    });
  });

  // An interrupted `kesha install --tts` leaves a directory that exists and cannot
  // synthesize; naming the gap is what makes the row actionable (#831).
  test("a partial staging names exactly what is absent", () => {
    withHome((home, cacheRoot) => {
      stage(freshAne(cacheRoot), KOKORO_ANE_EN_REQUIRED.slice(1));
      stage(freshG2p(cacheRoot), KOKORO_G2P_REQUIRED);

      const ane = byLabel(home, cacheRoot)["TTS (Kokoro ANE)"]!;
      expect(ane.exists).toBe(true);
      expect(ane.missing).toEqual([KOKORO_ANE_EN_REQUIRED[0]!]);
    });
  });

  // #688/#820: an install predating the relocation keeps its bundle, and doctor must
  // report the copy the engine actually reads rather than an empty cache path.
  test("assets left in the legacy FluidAudio tree are reported where they are", () => {
    withHome((home, cacheRoot) => {
      stage(legacyAne(home), KOKORO_ANE_EN_REQUIRED);

      const ane = byLabel(home, cacheRoot)["TTS (Kokoro ANE)"]!;
      expect(ane.path).toBe(legacyAne(home));
      expect(ane.missing).toEqual([]);
    });
  });

  test("the G2P set sits beside the ANE bundle, fresh or legacy", () => {
    withHome((home, cacheRoot) => {
      expect(byLabel(home, cacheRoot)["TTS (Kokoro G2P)"]!.path).toBe(freshG2p(cacheRoot));
      stage(legacyAne(home), KOKORO_ANE_EN_REQUIRED);
      expect(byLabel(home, cacheRoot)["TTS (Kokoro G2P)"]!.path).toBe(legacyG2p(home));
    });
  });

  test("no ANE story on a platform whose engine has no FluidAudio", () => {
    withHome((home, cacheRoot) => {
      expect(kokoroAneComponents({ platform: "linux", arch: "x64", homeDir: home, cacheRoot })).toEqual([]);
    });
  });
});

// Retargeting one surface and not the other is what #828 declined to do: an install
// preview that contradicts doctor is worse than a consistent stale story (#831).
describe("doctor and `install --plan` tell the same Kokoro ANE story", () => {
  const darwinArmTest = process.platform === "darwin" && process.arch === "arm64" ? test : test.skip;

  darwinArmTest("both name the directories the shared resolver names", async () => {
    const home = mkdtempSync(join(tmpdir(), "kesha-kokoro-ane-agreement-"));
    const saved = { ...process.env };
    try {
      process.env.HOME = home;
      process.env.KESHA_CACHE_DIR = join(home, ".cache", "kesha");
      process.env.KESHA_ENGINE_BIN = join(home, "engine", "bin", "kesha-engine");
      process.env.KESHA_STATS_DB = join(home, "stats.sqlite");

      const paths = kokoroAneComponents().map((c) => c.path);
      expect(paths).toHaveLength(2);

      const report = await collectDoctorReport({ redact: false });
      const plan = await renderInstallPlan({ ttsLangs: ["en"] });
      for (const path of paths) {
        expect(report.optionalComponents.map((c) => c.path)).toContain(path);
        expect(plan).toContain(path);
      }
    } finally {
      for (const key of ["HOME", "KESHA_CACHE_DIR", "KESHA_ENGINE_BIN", "KESHA_STATS_DB"]) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// The staged set is written out in both languages; nothing else fails when only one side
// is edited, and a divergence makes doctor call an unusable install healthy (#831).
describe("Rust/TS Kokoro ANE manifest agreement", () => {
  const rust = rustModelsSource();

  /** Top-level entries of a `models/manifest.rs` `ModelFile` manifest, the granularity doctor probes. */
  function stagedTopLevel(constName: string): string[] {
    const start = rust.indexOf(`const ${constName}: &[ModelFile] = &[`);
    expect(start).toBeGreaterThan(-1);
    const block = rust.slice(start, rust.indexOf("\n];", start));
    const paths = [...block.matchAll(/"([A-Za-z0-9_][A-Za-z0-9_./-]*)"/g)].map((m) => m[1]!).filter((p) => !/^[0-9a-f]{64}$/.test(p));
    return [...new Set(paths.map((p) => p.split("/")[0]!))].sort();
  }

  test("the English ANE chain matches models/manifest.rs::ANE_EN_FILES", () => {
    expect(stagedTopLevel("ANE_EN_FILES")).toEqual([...KOKORO_ANE_EN_REQUIRED].sort());
  });

  test("the shared G2P set matches models/manifest.rs::KOKORO_G2P_FILES", () => {
    expect(stagedTopLevel("KOKORO_G2P_FILES")).toEqual([...KOKORO_G2P_REQUIRED].sort());
  });

  // Both groups are staged by the same call; a rename there would strand the probe.
  test("both groups are still what `kesha install --tts` stages", () => {
    expect(rust).toContain("stage_into(&fluidaudio_ane_kokoro_dir()?, ANE_EN_FILES, no_cache)?;");
    expect(rust).toContain("stage_into(&fluidaudio_kokoro_g2p_dir()?, KOKORO_G2P_FILES, no_cache)?;");
    expect(rust).toContain(`fluidaudio_kokoro_cache_dir()?.join("ANE")`);
  });

  test("Rust puts the G2P set beside the Kokoro bundle, as kokoroG2pDir does", () => {
    const start = rust.indexOf("pub fn fluidaudio_kokoro_g2p_dir()");
    expect(start).toBeGreaterThan(-1);
    const body = rust.slice(start, rust.indexOf("\n}", start));
    expect(body).toContain("fluidaudio_kokoro_location()?.dir");
    expect(body).toContain(`.with_file_name("kokoro")`);
  });
});

// T2-7: `missing: []` read as whole while seven languages could not synthesize at all.
describe("staged Kokoro languages", () => {
  test("an English-only staging names en as staged and the rest as missing", () => {
    withHome((home, cacheRoot) => {
      stage(freshAne(cacheRoot), KOKORO_ANE_EN_REQUIRED);
      write(join(freshAne(cacheRoot), "am_michael.bin"));
      stage(freshG2p(cacheRoot), KOKORO_G2P_REQUIRED);

      const ane = byLabel(home, cacheRoot)["TTS (Kokoro ANE)"]!;
      expect(ane.missing).toEqual([]);
      expect(ane.languagesStaged).toEqual(["en"]);
      expect(kokoroTtsLanguages({ ...DARWIN, homeDir: home, cacheRoot })).toEqual({
        staged: ["en"],
        missing: ["es", "fr", "hi", "it", "ja", "pt", "zh"],
      });
    });
  });

  test("a language pack staged beside the chain is reported as that language", () => {
    withHome((home, cacheRoot) => {
      stage(freshAne(cacheRoot), KOKORO_ANE_EN_REQUIRED);
      write(join(freshAne(cacheRoot), "em_alex.bin"));
      write(join(freshAne(cacheRoot), "jm_kumo.bin"));

      expect(kokoroTtsLanguages({ ...DARWIN, homeDir: home, cacheRoot }).staged).toEqual(["en", "es", "ja"]);
    });
  });

  // Mandarin packs live in the ANE-zh sibling, so a scan of the English bundle alone misses them.
  test("Mandarin is staged from its own bundle's voices directory", () => {
    withHome((home, cacheRoot) => {
      write(join(aneZh(cacheRoot), "voices", "zm_050.bin"));

      const languages = kokoroTtsLanguages({ ...DARWIN, homeDir: home, cacheRoot });
      expect(languages.staged).toEqual(["zh"]);
      expect(languages.missing).not.toContain("zh");
    });
  });

  test("a machine with no TTS install has every Kokoro language missing", () => {
    withHome((home, cacheRoot) => {
      expect(kokoroTtsLanguages({ ...DARWIN, homeDir: home, cacheRoot })).toEqual({
        staged: [],
        missing: ["en", "es", "fr", "hi", "it", "ja", "pt", "zh"],
      });
    });
  });

  test("no Kokoro language story on a platform whose engine has no FluidAudio", () => {
    withHome((home, cacheRoot) => {
      expect(kokoroTtsLanguages({ platform: "linux", arch: "x64", homeDir: home, cacheRoot })).toEqual({
        staged: [],
        missing: [],
      });
    });
  });
});

// #1677: with the Engine's model state, a set is incomplete when the Engine says so, whatever the CLI's list finds on disk.
describe("Engine model state", () => {
  test("a set the Engine reports missing is named by its label though every listed entry is staged", () => {
    withHome((home, cacheRoot) => {
      stage(freshAne(cacheRoot), KOKORO_ANE_EN_REQUIRED);
      mkdirSync(freshG2p(cacheRoot), { recursive: true });

      const components = kokoroAneComponents({ ...DARWIN, homeDir: home, cacheRoot }, { aneEn: false, kokoroG2p: true });
      const missing = Object.fromEntries(components.map((c) => [c.label, c.missing]));
      expect(missing).toEqual({ "TTS (Kokoro ANE)": ["Kokoro ANE chain"], "TTS (Kokoro G2P)": [] });
    });
  });
});

// #1677 review finding #1758: an Engine whose build has no ANE names no ANE key, so the file check still decides.
describe("Engine model state without the ANE keys", () => {
  test("an ANE dir without KokoroAlbert.mlmodelc is incomplete under an ONNX-shaped answer", () => {
    withHome((home, cacheRoot) => {
      stage(
        freshAne(cacheRoot),
        KOKORO_ANE_EN_REQUIRED.filter((e) => e !== "KokoroAlbert.mlmodelc"),
      );
      stage(freshG2p(cacheRoot), KOKORO_G2P_REQUIRED);

      const components = kokoroAneComponents({ ...DARWIN, homeDir: home, cacheRoot }, { asr: true, langId: true, vad: true });
      const missing = Object.fromEntries(components.map((c) => [c.label, c.missing]));
      expect(missing).toEqual({ "TTS (Kokoro ANE)": ["KokoroAlbert.mlmodelc"], "TTS (Kokoro G2P)": [] });
    });
  });
});
