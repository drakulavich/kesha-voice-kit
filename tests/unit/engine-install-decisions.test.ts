import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { assertNotRealCacheUnderTest, getEngineBinaryName, installEngine, removeUnusedAsrEncoder, SIDECARS, warmDarwinKokoro } from "../../src/engine-install";
import { OLDER_ENGINE_FLUID_ASR_REQUIRED } from "../../src/fluid-asr-cache";
import { log } from "../../src/log";
import { stubbornShell, waitForPidExit, waitForPidFile } from "../helpers/process";
import { isDarwinArm64 } from "../../src/engine-targets";
import { exitCodeFor, KeshaError } from "../../src/engine/events";
import { engineVersion } from "../../src/package-info";
import { describeJson, expectServedBody, isolateEngineCache } from "../helpers/fake-engine";
import { readRepoFile } from "../helpers/repo";

/** The thrown KeshaError, so a test can assert on code and hint rather than on prose. */
async function failure(run: () => Promise<unknown>): Promise<KeshaError> {
  try {
    await run();
  } catch (err) {
    if (err instanceof KeshaError) return err;
    throw err;
  }
  throw new Error("expected a KeshaError");
}

const DIARIZE_CAPS = describeJson({ backend: "coreml", features: ["tts", "transcribe.diarize"] });
const DIARIZE_NO_TTS_CAPS = describeJson({ backend: "coreml", features: ["transcribe.diarize"] });
const PLAIN_CAPS = describeJson({ backend: "onnx", features: ["tts"] });

interface EngineStub {
  caps?: string | null;
  installExit?: number;
  sayExit?: number;
}

/** POSIX single-quote escape, so a quote in the JSON or the path cannot end the sh literal. */
function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * A shell stub answering the three things `installEngine` asks of a real engine:
 * `describe`, `install`, and `say` (the Kokoro warmup). Each invocation appends
 * its argv to `argvLog` and the cache dir it was handed to `envLog`, so a test can state
 * both what the engine was asked to do and which cache it would have acted on.
 *
 * Both log paths are baked into the script rather than read from the environment, so the
 * stub never depends on the env-forwarding it is used to verify (#876).
 */
function engineScript({ caps = PLAIN_CAPS, installExit = 0, sayExit = 0 }: EngineStub = {}): string {
  const capsCase = caps ? `  describe) printf '%s\\n' ${shQuote(caps)}; exit 0 ;;\n` : `  describe) exit 2 ;;\n`;
  return (
    `#!/bin/sh\n` +
    `echo "$*" >> ${shQuote(argvLog)}\n` +
    `echo "$1 KESHA_CACHE_DIR=\${KESHA_CACHE_DIR:-UNSET}" >> ${shQuote(envLog)}\n` +
    `case "$1" in\n` +
    capsCase +
    `  install) exit ${installExit} ;;\n` +
    `  say) exit ${sayExit} ;;\n` +
    `esac\n` +
    `exit 0\n`
  );
}

const savedFetch = globalThis.fetch;
const tempDirs: string[] = [];
let releaseCacheIsolation: () => void = () => {};
let argvLog = "";
let envLog = "";

const posixTest = process.platform === "win32" ? test.skip : test;
/** The host the diarize cases describe; the fake engines they stage are CoreML builds whatever the runner is. */
const DARWIN_ARM64 = ["darwin", "arm64", "24.0.0"] as const;
/** The Kokoro warmup and the sidecars only ever run on darwin-arm64. */
const darwinArmTest = isDarwinArm64() ? test : test.skip;

beforeEach(() => {
  releaseCacheIsolation = isolateEngineCache();
  const dir = mkdtempSync(join(tmpdir(), "kesha-argv-log-"));
  tempDirs.push(dir);
  argvLog = join(dir, "argv.log");
  envLog = join(dir, "env.log");
});

afterEach(() => {
  globalThis.fetch = savedFetch;
  releaseCacheIsolation();
  for (const dir of tempDirs.splice(0)) {
    try {
      chmodSync(join(dir, "bin"), 0o755);
    } catch {
      // only the read-only case created that directory
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Every argv the engine stub was invoked with, in order. */
function engineInvocations(): string[] {
  if (!existsSync(argvLog)) return [];
  return readFileSync(argvLog, "utf8").split("\n").filter(Boolean);
}

/** The cache dir each stub invocation was actually handed, as `<subcommand> KESHA_CACHE_DIR=<value>`. */
function engineCacheSightings(): string[] {
  if (!existsSync(envLog)) return [];
  return readFileSync(envLog, "utf8").split("\n").filter(Boolean);
}

/** Stages a cache-valid install: right version, runnable engine, healthy sidecars. */
function stageInstalledEngine(prefix: string, stub: EngineStub = {}): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  const binPath = join(dir, "bin", "kesha-engine");
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(binPath, engineScript(stub));
  chmodSync(binPath, 0o755);
  writeFileSync(`${binPath}.version`, `${engineVersion}\n`);
  // A sidecar that cannot run is re-downloaded on every cache hit (#770), which would
  // drag an unrelated fetch into these tests.
  for (const spec of SIDECARS) {
    const path = join(dir, "bin", spec.fileBasename);
    writeFileSync(path, "#!/bin/sh\nexit 0\n");
    chmodSync(path, 0o755);
  }
  process.env.KESHA_ENGINE_BIN = binPath;
  return binPath;
}

/** Points KESHA_ENGINE_BIN at an empty dir so the install has to download. */
function stageEmptyEngineDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  const binPath = join(dir, "bin", "kesha-engine");
  mkdirSync(join(dir, "bin"), { recursive: true });
  process.env.KESHA_ENGINE_BIN = binPath;
  return binPath;
}

/** Serves a working engine for every release asset, recording the URLs asked for. */
function stubRelease(stub: EngineStub = {}): string[] {
  const urls: string[] = [];
  const body = engineScript(stub);
  expectServedBody(() => body);
  globalThis.fetch = (async (input: Request | URL | string) => {
    urls.push(String(input instanceof Request ? input.url : input));
    return new Response(body, {
      status: 200,
      headers: { "content-length": String(Buffer.byteLength(body)) },
    });
  }) as typeof fetch;
  return urls;
}

function engineDownloads(urls: string[]): string[] {
  const binaryName = getEngineBinaryName();
  return urls.filter((u) => u.endsWith(binaryName));
}

const realEngineBin = join(homedir(), ".cache", "kesha", "engine", "bin", "kesha-engine");

// The developer's real ~/.cache/kesha was overwritten with a test stub because pointing
// KESHA_ENGINE_BIN at a temp path is opt-in per test, and the fallback is the real cache.
describe("an install only ever writes where it was pointed (#796)", () => {
  posixTest(
    "with no KESHA_ENGINE_BIN it installs under KESHA_CACHE_DIR",
    async () => {
      delete process.env.KESHA_ENGINE_BIN;
      const cacheDir = process.env.KESHA_CACHE_DIR!;
      // Also the cold-install case: nothing under the cache dir exists yet, so the install
      // has to create the engine dir rather than refuse it as unwritable.
      expect(existsSync(join(cacheDir, "engine"))).toBe(false);
      stubRelease();

      await installEngine();

      expect(readFileSync(join(cacheDir, "engine", "bin", "kesha-engine"), "utf8")).toContain("#!/bin/sh");
    },
    30_000,
  );

  // The adversarial half: isolation is opt-in, so prove that forgetting it fails loudly
  // rather than reaching ~/.cache/kesha. Asserted on the predicate, never by running an
  // install at the real path — under mutation a disabled guard would do exactly the damage
  // this test exists to rule out.
  posixTest("a test that forgets to isolate is refused, not silently served", () => {
    expect(() => assertNotRealCacheUnderTest(realEngineBin)).toThrow(/real\s+per-user cache/);
  });

  posixTest("the guard leaves a redirected cache alone", () => {
    expect(() => assertNotRealCacheUnderTest(join(process.env.KESHA_CACHE_DIR!, "engine", "bin", "kesha-engine"))).not.toThrow();
  });

  // The half the binary-path check could not see: isolating only KESHA_ENGINE_BIN satisfied
  // the guard while `kesha-engine install` still wrote models to the real cache (#876).
  posixTest("an isolated binary with a real model cache is refused too", () => {
    const saved = { KESHA_CACHE_DIR: process.env.KESHA_CACHE_DIR, KESHA_HOME: process.env.KESHA_HOME };
    delete process.env.KESHA_CACHE_DIR;
    delete process.env.KESHA_HOME;
    try {
      const isolatedBin = join(tmpdir(), "kesha-isolated-bin", "kesha-engine");
      expect(() => assertNotRealCacheUnderTest(isolatedBin)).toThrow(/download models into/);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  // The guard must not cost a real user their install: outside `bun test` it is inert, even
  // for the very path it refuses under one.
  posixTest("outside a test run the real cache is allowed", () => {
    const saved = process.env.NODE_ENV;
    delete process.env.NODE_ENV;
    try {
      expect(() => assertNotRealCacheUnderTest(realEngineBin)).not.toThrow();
    } finally {
      if (saved === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = saved;
    }
  });
});

/**
 * `Bun.spawnSync`/`Bun.spawn` snapshot the environment at process start unless an `env` is
 * passed, and `kesha-engine install` is the child that decides where multi-GB model
 * downloads land — it resolves them from `KESHA_CACHE_DIR` (`rust/src/models/paths.rs`).
 *
 * `isolateEngineCache()` sets that variable *after* startup, so under snapshot semantics a
 * test believed it was isolated while the model half of that isolation silently did not
 * reach the child. The #796 guard did not catch it either: it checks the resolved binary
 * path, which an isolated `KESHA_ENGINE_BIN` satisfies on its own (#876).
 */
describe("the engine children see the cache dir the parent resolved (#876)", () => {
  posixTest(
    "the model install is handed the cache dir set after startup",
    async () => {
      stageInstalledEngine("kesha-install-env-");

      await installEngine();

      expect(engineCacheSightings()).toContain(`install KESHA_CACHE_DIR=${process.env.KESHA_CACHE_DIR}`);
    },
    30_000,
  );

  darwinArmTest(
    "the Kokoro warm-up is handed the same cache dir",
    async () => {
      stageInstalledEngine("kesha-warmup-env-");

      await installEngine({ ttsLangs: ["en"] });

      expect(engineCacheSightings()).toContain(`say KESHA_CACHE_DIR=${process.env.KESHA_CACHE_DIR}`);
    },
    30_000,
  );
});

describe("capabilities gate the flags forwarded to the engine (#772)", () => {
  posixTest(
    "a backend the installed engine does not provide fails by name",
    async () => {
      const binPath = stageInstalledEngine("kesha-caps-backend-mismatch-");
      const before = readFileSync(binPath, "utf8");
      stubRelease();

      await expect(installEngine({ backend: "coreml" })).rejects.toThrow(/coreml.*onnx|onnx.*coreml/s);

      expect(readFileSync(binPath, "utf8")).toBe(before);
    },
    30_000,
  );

  posixTest(
    "the backend the engine reports is accepted",
    async () => {
      const binPath = stageInstalledEngine("kesha-caps-backend-match-");
      stubRelease();

      expect(await installEngine({ backend: "onnx" })).toBe(binPath);
    },
    30_000,
  );

  // A non-diarize build omits the `--diarize` row entirely (gate_rows retention), so this is an unknown-flag rejection, not an ungated one.
  posixTest(
    "--diarize on an engine built without it is refused with the npm-release remedy",
    async () => {
      const binPath = stageInstalledEngine("kesha-caps-no-diarize-");
      const before = readFileSync(binPath, "utf8");
      stubRelease();

      const err = await failure(() => installEngine({ diarize: true }, ...DARWIN_ARM64));
      expect(err.message).toContain("system_diarize");
      expect(err.hint).toContain("bun add -g @drakulavich/kesha-voice-kit");

      expect(readFileSync(binPath, "utf8")).toBe(before);
    },
    30_000,
  );

  posixTest(
    "a supported --tts request reaches the engine unmangled",
    async () => {
      stageInstalledEngine("kesha-caps-tts-argv-");
      stubRelease();

      await installEngine({ noCache: true, ttsLangs: ["en"] });

      expect(engineInvocations().find((a) => a.startsWith("install"))).toBe("install --no-cache --tts en");
    },
    30_000,
  );

  posixTest(
    "--diarize off darwin-arm64 is refused before the lock, the download or any engine",
    async () => {
      stageEmptyEngineDir("kesha-caps-precheck-");
      const urls = stubRelease();

      const err = await failure(() => installEngine({ diarize: true }, "linux", "x64"));
      expect(err.code).toBe("E_UNSUPPORTED_PLATFORM");
      expect(err.message).toBe("--diarize needs the CoreML engine, which ships for darwin-arm64 only; this host is linux x64");

      expect(urls).toHaveLength(0);
      expect(engineInvocations()).toHaveLength(0);
    },
    30_000,
  );

  posixTest(
    "--gigaam on a Mac is refused before the lock, the download or any engine",
    async () => {
      stageEmptyEngineDir("kesha-gigaam-precheck-");
      const urls = stubRelease();

      const err = await failure(() => installEngine({ gigaam: true }, ...DARWIN_ARM64));
      expect(err.code).toBe("E_UNSUPPORTED_PLATFORM");
      expect(err.message).toBe("--gigaam: GigaAM is for Linux and Windows; this host is darwin arm64");
      expect(exitCodeFor(err)).toBe(1);

      expect(urls).toHaveLength(0);
      expect(engineInvocations()).toHaveLength(0);
    },
    30_000,
  );

  posixTest(
    "--gigaam with an engine released before it fails before any model download",
    async () => {
      stageInstalledEngine("kesha-gigaam-v2.10.0-", { caps: JSON.stringify(JSON.parse(readRepoFile("tests/fixtures/capabilities/linux-x64.json"))) });
      stubRelease();

      const err = await failure(() => installEngine({ gigaam: true }, "linux", "x64"));
      expect(err.code).toBe("E_INVALID_ARG");
      expect(err.message).toBe("The installed engine has no GigaAM: engines for Linux and Windows carry it from v2.11.0 on.");
      expect(err.hint).toBe("run `kesha install --gigaam` without --engine-version");

      expect(engineInvocations().filter((a) => a.startsWith("install"))).toEqual([]);
    },
    30_000,
  );

  posixTest(
    "--gigaam reaches an engine that has GigaAM",
    async () => {
      stageInstalledEngine("kesha-gigaam-argv-", { caps: describeJson({ backend: "onnx", features: ["tts", "transcribe.gigaam"] }) });
      stubRelease();

      await installEngine({ gigaam: true }, "linux", "x64");

      expect(engineInvocations().find((a) => a.startsWith("install"))).toBe("install --gigaam");
    },
    30_000,
  );

  // Reached through a download because a cached engine that describes nothing is repaired before any flag is validated (#801); every protocol-4 gate treats a silent `describe` as E_ENGINE_PROTOCOL, not a command-specific message (see validateRecordRequest's equivalent case).
  posixTest(
    "--diarize is refused when the engine cannot describe itself",
    async () => {
      stageEmptyEngineDir("kesha-caps-silent-");
      stubRelease({ caps: null });

      await expect(installEngine({ diarize: true }, ...DARWIN_ARM64)).rejects.toThrow(/did not answer `describe`/);
    },
    30_000,
  );

  posixTest(
    "a cached engine that describes nothing is repaired before the flag is judged",
    async () => {
      const binPath = stageInstalledEngine("kesha-caps-mute-cache-", { caps: null });
      const urls = stubRelease();

      await expect(installEngine({ diarize: true }, ...DARWIN_ARM64)).rejects.toThrow(/system_diarize/);

      expect(engineDownloads(urls)).toHaveLength(1);
      expect(readFileSync(binPath, "utf8")).toContain("describe");
    },
    30_000,
  );

  // The rewrap fires on `opts.diarize`, not on which flag actually failed; a build with diarize but not tts must still report the real --tts failure.
  posixTest(
    "--diarize present but --tts is the actual failure keeps the --tts message",
    async () => {
      stageInstalledEngine("kesha-caps-diarize-no-tts-", { caps: DIARIZE_NO_TTS_CAPS });
      stubRelease();

      await expect(installEngine({ diarize: true, ttsLangs: ["en"] }, ...DARWIN_ARM64)).rejects.toThrow(/--tts/);
    },
    30_000,
  );

  posixTest(
    "--diarize reaches the engine, and pulls --vad with it (#768)",
    async () => {
      stageInstalledEngine("kesha-caps-diarize-", { caps: DIARIZE_CAPS });
      stubRelease();

      await installEngine({ diarize: true }, ...DARWIN_ARM64);

      const install = engineInvocations().find((a) => a.startsWith("install"));
      expect(install).toContain("--diarize");
      expect(install).toContain("--vad");
    },
    30_000,
  );
});

describe("a failing model install is not reported as success", () => {
  posixTest(
    "the engine's exit code reaches the caller",
    async () => {
      stageInstalledEngine("kesha-model-install-fails-", { installExit: 42 });
      stubRelease();

      await expect(installEngine()).rejects.toThrow(/42/);
    },
    30_000,
  );
});

describe("cache validity (#775)", () => {
  posixTest(
    "--no-cache re-downloads an engine the marker vouches for",
    async () => {
      stageInstalledEngine("kesha-nocache-writable-");
      const urls = stubRelease();

      await installEngine({ noCache: true });

      expect(engineDownloads(urls)).toHaveLength(1);
    },
    30_000,
  );

  posixTest(
    "without --no-cache the same install downloads nothing",
    async () => {
      stageInstalledEngine("kesha-nocache-off-");
      const urls = stubRelease();

      await installEngine();

      expect(engineDownloads(urls)).toHaveLength(0);
    },
    30_000,
  );

  // On a read-only engine dir --no-cache cannot re-download, and turning that into a hard
  // error would break the Nix-store install, which is read-only by construction.
  posixTest(
    "--no-cache on a read-only engine dir keeps the cached binary",
    async () => {
      if (process.getuid?.() === 0) return; // root writes through the mode bits
      const binPath = stageInstalledEngine("kesha-nocache-readonly-");
      chmodSync(dirname(binPath), 0o555);
      const urls = stubRelease();

      await installEngine({ noCache: true });

      expect(engineDownloads(urls)).toHaveLength(0);
      // The flag is still forwarded: only the engine binary is uncacheable here, not the models.
      expect(engineInvocations().find((a) => a.startsWith("install"))).toContain("--no-cache");
    },
    30_000,
  );

  // A read-only dir's skipped health probe (#801) must not force a bare install through describe too.
  posixTest.skipIf(process.getuid?.() === 0)(
    "a bare install on a read-only engine dir does not need the engine to describe itself",
    async () => {
      const binPath = stageInstalledEngine("kesha-bare-readonly-no-describe-", { caps: null });
      chmodSync(dirname(binPath), 0o555);
      stubRelease();

      await installEngine();

      expect(engineInvocations()).toContain("install");
    },
    30_000,
  );
});

describe("a download that never starts", () => {
  posixTest(
    "a fetch that throws blames the network and keeps the old binary",
    async () => {
      const binPath = stageEmptyEngineDir("kesha-fetch-throws-");
      writeFileSync(binPath, "previous engine");
      writeFileSync(`${binPath}.version`, "1.0.0\n");
      globalThis.fetch = (async (_input: Request | URL | string): Promise<Response> => {
        throw new Error("getaddrinfo ENOTFOUND github.com");
      }) as typeof fetch;

      // The cause has to survive: "download failed" without the DNS failure is not actionable.
      await expect(installEngine()).rejects.toThrow(/ENOTFOUND/);

      expect(readFileSync(binPath, "utf8")).toBe("previous engine");
    },
    30_000,
  );
});

describe("Kokoro warmup follows the languages asked for", () => {
  darwinArmTest(
    "a Russian-only install warms nothing — ru routes through GigaEdge",
    async () => {
      stageInstalledEngine("kesha-warm-ru-");
      stubRelease();

      await installEngine({ ttsLangs: ["ru"] });

      expect(engineInvocations().some((a) => a.startsWith("say"))).toBe(false);
    },
    60_000,
  );

  darwinArmTest(
    "an English install warms the Kokoro cache",
    async () => {
      stageInstalledEngine("kesha-warm-en-");
      stubRelease();

      await installEngine({ ttsLangs: ["en"] });

      expect(engineInvocations().some((a) => a.startsWith("say"))).toBe(true);
    },
    60_000,
  );

  // The warmup is an optimisation; a failing one must not cost the user their install.
  darwinArmTest(
    "a warmup that fails leaves the install successful",
    async () => {
      stageInstalledEngine("kesha-warm-fails-", { sayExit: 3 });
      stubRelease();

      await installEngine({ ttsLangs: ["en"] });

      expect(engineInvocations().some((a) => a.startsWith("say"))).toBe(true);
    },
    60_000,
  );
});

describe("a Kokoro warmup that outlives its timeout", () => {
  darwinArmTest(
    "is force-killed with its tree, and the install goes on with one warning",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "kesha-warm-stuck-"));
      tempDirs.push(dir);
      const binPath = join(dir, "kesha-engine");
      const pidFile = join(dir, "say.pid");
      writeFileSync(
        binPath,
        `#!/bin/sh\ncase "$1" in\n  describe) printf '%s\\n' ${shQuote(PLAIN_CAPS)}; exit 0 ;;\n  say) echo $$ > ${shQuote(pidFile)}; ${stubbornShell("TERM")} ;;\nesac\nexit 2\n`,
      );
      chmodSync(binPath, 0o755);
      process.env.KESHA_ENGINE_BIN = binPath;
      const warnings: string[] = [];
      const savedWarn = log.warn;
      log.warn = (msg: string) => void warnings.push(msg);
      const startedAt = performance.now();
      try {
        await warmDarwinKokoro(binPath, 200);
      } finally {
        log.warn = savedWarn;
      }

      expect(performance.now() - startedAt).toBeLessThan(5_000);
      expect(await waitForPidExit(await waitForPidFile(pidFile))).toBe(true);
      expect(warnings).toEqual(["FluidAudio Kokoro warmup timed out; first `kesha say en-*` may still be slow."]);
    },
    30_000,
  );
});

describe("sidecar failures cannot fail the engine install", () => {
  darwinArmTest(
    "a sidecar that 404s still leaves a working engine",
    async () => {
      const binPath = stageEmptyEngineDir("kesha-sidecar-404-");
      const body = engineScript();
      const binaryName = getEngineBinaryName();
      expectServedBody(() => body);
      globalThis.fetch = (async (input: Request | URL | string) => {
        const url = String(input instanceof Request ? input.url : input);
        return url.endsWith(binaryName)
          ? new Response(body, {
              status: 200,
              headers: { "content-length": String(Buffer.byteLength(body)) },
            })
          : new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      await installEngine();

      expect(existsSync(binPath)).toBe(true);
      expect(existsSync(join(dirname(binPath), SIDECARS[0]!.fileBasename))).toBe(false);
    },
    60_000,
  );

  darwinArmTest(
    "a sidecar whose fetch throws still leaves a working engine",
    async () => {
      const binPath = stageEmptyEngineDir("kesha-sidecar-throws-");
      const body = engineScript();
      const binaryName = getEngineBinaryName();
      expectServedBody(() => body);
      globalThis.fetch = (async (input: Request | URL | string) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!url.endsWith(binaryName)) throw new Error("socket hang up");
        return new Response(body, {
          status: 200,
          headers: { "content-length": String(Buffer.byteLength(body)) },
        });
      }) as typeof fetch;

      await installEngine();

      expect(existsSync(binPath)).toBe(true);
    },
    60_000,
  );
});

describe("the 6-bit encoder an upgrade leaves behind (#1750)", () => {
  /** A bundle fetched before v2.10, plus the files in `added`. */
  function seedBundle(bundle: string, added: string[] = []): string {
    for (const name of [...OLDER_ENGINE_FLUID_ASR_REQUIRED, ...added]) {
      mkdirSync(join(bundle, name), { recursive: true });
      writeFileSync(join(bundle, name, "weight.bin"), name);
    }
    return join(bundle, "Encoder.mlmodelc");
  }

  let cacheBundle = "";
  let legacyBundle = "";
  beforeEach(() => {
    const home = mkdtempSync(join(tmpdir(), "kesha-old-encoder-home-"));
    tempDirs.push(home);
    process.env.HOME = home;
    cacheBundle = join(process.env.KESHA_CACHE_DIR!, "fluidaudio", "parakeet-tdt-0.6b-v3");
    legacyBundle = join(home, "Library", "Application Support", "FluidAudio", "Models", "parakeet-tdt-0.6b-v3");
  });

  posixTest(
    "an install removes it from the kesha cache and keeps the files the engine loads",
    async () => {
      stageInstalledEngine("kesha-old-encoder-");
      stubRelease();
      const old = seedBundle(cacheBundle, ["Encoder_v2.mlmodelc"]);

      await installEngine();

      expect(existsSync(old)).toBe(false);
      expect(readFileSync(join(cacheBundle, "Decoder.mlmodelc", "weight.bin"), "utf8")).toBe("Decoder.mlmodelc");
      expect(readFileSync(join(cacheBundle, "Encoder_v2.mlmodelc", "weight.bin"), "utf8")).toBe("Encoder_v2.mlmodelc");
    },
    30_000,
  );

  posixTest(
    "it is gone before the model download starts, so the disk never holds both encoders",
    async () => {
      stageInstalledEngine("kesha-old-encoder-fails-", { installExit: 42 });
      stubRelease();
      const old = seedBundle(cacheBundle);

      // The model install fails, so anything that ran after it would have left the encoder.
      await expect(installEngine()).rejects.toThrow(/42/);

      expect(existsSync(old)).toBe(false);
    },
    30_000,
  );

  // Root ignores the directory's mode, so the deletion would succeed there.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "an encoder that cannot be removed costs a warning, not the install",
    async () => {
      stageInstalledEngine("kesha-old-encoder-read-only-");
      stubRelease();
      const old = seedBundle(cacheBundle);
      const warnings: string[] = [];
      const savedWarn = log.warn;
      log.warn = (msg: string) => void warnings.push(msg);
      chmodSync(cacheBundle, 0o555);
      try {
        await installEngine();
      } finally {
        chmodSync(cacheBundle, 0o755);
        log.warn = savedWarn;
      }

      expect(existsSync(old)).toBe(true);
      expect(warnings.filter((w) => w.startsWith(`Could not remove the unused 6-bit ASR encoder ${old}`))).toHaveLength(1);
    },
    30_000,
  );

  posixTest(
    "installing an engine before v2.10, which still loads it, keeps it",
    async () => {
      stageInstalledEngine("kesha-old-encoder-downgrade-");
      stubRelease();
      const old = seedBundle(cacheBundle);

      await installEngine({ version: "2.9.0" });

      expect(existsSync(old)).toBe(true);
    },
    30_000,
  );

  test("it stays in FluidAudio's own directory, which other apps may load from", () => {
    const shared = seedBundle(legacyBundle, ["Encoder_v2.mlmodelc"]);
    const old = seedBundle(cacheBundle);

    removeUnusedAsrEncoder("2.10.0");

    expect([existsSync(shared), existsSync(old)]).toEqual([true, false]);
  });
});
