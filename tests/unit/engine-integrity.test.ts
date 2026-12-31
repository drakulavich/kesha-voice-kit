import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  engineChecksums,
  getEngineBinaryName,
  getVersionMarkerPath,
  installEngine,
  readInstalledEngineVersion,
  sha256SumsRetry,
  SIDECARS,
} from "../../src/engine-install";
import { KeshaError } from "../../src/engine/events";
import { log } from "../../src/log";
import { getEngineBinPath } from "../../src/engine";
import { downloadedAssetNames, isDarwinArm64 } from "../../src/engine-targets";
import { engineVersion } from "../../src/package-info";
import { describeJson, expectServedBody, isolateEngineCache } from "../helpers/fake-engine";
import { tempDir } from "../helpers/temp-dir";
import { linkScriptLauncher, writeExecutable } from "../helpers/executable";

const OVERRIDE = "9.9.9-alpha.1";
const PINNED = "7.7.7";
const ENGINE = `#!/bin/sh
if [ "$1" = "describe" ]; then
  printf '%s\\n' '${describeJson({ backend: "onnx", features: ["tts"] })}'
fi
exit 0
`;

const savedFetch = globalThis.fetch;
const savedRetryDelay = sha256SumsRetry.delayMs;
const savedWarn = log.warn;
let releaseCacheIsolation: () => void = () => {};
let fileSpy: { mockRestore(): void } | undefined;

/** Sidecars are only ever fetched on darwin-arm64. */
const sidecarTest = isDarwinArm64() ? test : test.skip;
/** Windows ignores the mode, and root writes through it. */
const canChmod = process.platform !== "win32" && process.getuid?.() !== 0;
const readOnlyTest = canChmod ? test : test.skip;
const readOnlySidecarTest = canChmod && isDarwinArm64() ? test : test.skip;
let readOnlyDirs: string[] = [];

function makeReadOnly(dir: string): void {
  chmodSync(dir, 0o555);
  readOnlyDirs.push(dir);
}

function sha256(text: string | Uint8Array): string {
  return createHash("sha256").update(text).digest("hex");
}

/** What a published CLI injects: every asset of its Engine pinned to bytes no stub here serves. */
const PINS = {
  version: PINNED,
  sha256: Object.fromEntries(downloadedAssetNames().map((name) => [name, sha256(`published ${name}`)])),
  size: Object.fromEntries(downloadedAssetNames().map((name) => [name, 1])),
};

beforeEach(() => {
  releaseCacheIsolation = isolateEngineCache();
  engineChecksums.pins = PINS;
  sha256SumsRetry.delayMs = 0;
});

afterEach(() => {
  for (const dir of readOnlyDirs) chmodSync(dir, 0o755);
  readOnlyDirs = [];
  globalThis.fetch = savedFetch;
  fileSpy?.mockRestore();
  log.warn = savedWarn;
  sha256SumsRetry.delayMs = savedRetryDelay;
  releaseCacheIsolation();
});

function stageEngineDir(): string {
  const dir = tempDir("kesha-integrity-");
  mkdirSync(join(dir, "bin"), { recursive: true });
  const binPath = join(dir, "bin", "kesha-engine");
  linkScriptLauncher(binPath);
  process.env.KESHA_ENGINE_BIN = binPath;
  return binPath;
}

/** Serves ENGINE as the engine asset and `sums` (or a 404) as SHA256SUMS; every URL asked for is recorded. */
function stubRelease(sums: string | null): string[] {
  const urls: string[] = [];
  const binaryName = getEngineBinaryName();
  globalThis.fetch = (async (input: Request | URL | string) => {
    const url = String(input instanceof Request ? input.url : input);
    urls.push(url);
    if (url.endsWith("/SHA256SUMS")) {
      return sums === null ? new Response("Not Found", { status: 404 }) : new Response(sums, { status: 200 });
    }
    if (url.endsWith(`/${binaryName}`) || SIDECARS.some((s) => url.endsWith(`/${s.assetName}`))) {
      return new Response(ENGINE, { status: 200, headers: { "content-length": String(ENGINE.length) } });
    }
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;
  return urls;
}

/** Like stubRelease, but SHA256SUMS first answers each of `outages` as an HTTP status. */
function stubSumsOutage(outages: number[], sums: string): void {
  stubRelease(sums);
  const release = globalThis.fetch;
  globalThis.fetch = (async (input: Request | URL | string, init?: RequestInit) => {
    const status = String(input instanceof Request ? input.url : input).endsWith("/SHA256SUMS") ? outages.shift() : undefined;
    return status === undefined ? release(input, init) : new Response("Gateway Timeout", { status });
  }) as typeof fetch;
}

/** Runs `look` each time the installer opens the staged engine to hash it. */
function whenEngineIsHashed(look: () => void): void {
  const file = Bun.file;
  fileSpy = spyOn(Bun, "file").mockImplementation(((path: string, options?: BlobPropertyBag) => {
    const opened = file(path, options);
    if (!String(path).includes("kesha-engine.part.")) return opened;
    return new Proxy(opened, {
      get: (target, key) => {
        if (key === "stream") look();
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }) as typeof Bun.file);
}

function sumsLine(hash: string): string {
  return `${hash}  ./${getEngineBinaryName()}\n`;
}

describe("the engine binary is installed only when its SHA-256 matches", () => {
  // The release's own SHA256SUMS vouches for the served bytes here, so only the pin can refuse them.
  test("the pinned release refuses a binary whose hash is not the pin, and keeps no copy of it", async () => {
    const binPath = stageEngineDir();
    // A marker whose engine is already gone must not outlive the failure either.
    writeFileSync(getVersionMarkerPath(binPath), "1.0.0\n");
    const urls = stubRelease(sumsLine(sha256(ENGINE)));
    const installedMeanwhile: boolean[] = [];
    whenEngineIsHashed(() => void installedMeanwhile.push(existsSync(binPath)));

    const err = await installEngine({ version: PINNED }).then(
      () => null,
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain(`expected sha256`);
    expect((err as Error).message).toContain(`got ${sha256(ENGINE)}`);
    expect(urls.filter((u) => u.endsWith("/SHA256SUMS"))).toEqual([]);
    expect(installedMeanwhile).toEqual([false]);
    expect(readdirSync(dirname(binPath)).filter((name) => /^kesha-engine(\.version|\.part\..*)?$/.test(name))).toEqual([]);
  }, 30_000);

  test("a failed check keeps the engine a previous install left, and it still runs (#2006)", async () => {
    const binPath = stageEngineDir();
    const previous = "#!/bin/sh\nexit 7\n";
    writeExecutable(binPath, previous);
    writeFileSync(getVersionMarkerPath(binPath), "1.0.0\n");
    stubRelease(null);
    const installedMeanwhile: string[] = [];
    whenEngineIsHashed(() => void installedMeanwhile.push(readFileSync(binPath, "utf8")));

    await expect(installEngine({ version: PINNED })).rejects.toThrow(`expected sha256 ${PINS.sha256[getEngineBinaryName()]}, got ${sha256(ENGINE)}`);

    expect(existsSync(binPath) && readFileSync(binPath, "utf8")).toBe(previous);
    expect(readInstalledEngineVersion(binPath)).toBe("1.0.0");
    expect(installedMeanwhile).toEqual([previous]);
    expect(Bun.spawnSync([binPath]).exitCode).toBe(7);
    expect(readdirSync(dirname(binPath)).filter((name) => name.startsWith("kesha-engine.part."))).toEqual([]);
  }, 30_000);

  test("a downloaded engine that cannot be read back leaves no staging file", async () => {
    const binPath = stageEngineDir();
    stubRelease(null);
    whenEngineIsHashed(() => {
      throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
    });

    await expect(installEngine({ version: PINNED })).rejects.toThrow("EIO");

    expect(readdirSync(dirname(binPath)).filter((name) => name.startsWith("kesha-engine.part."))).toEqual([]);
  }, 30_000);

  test("an overridden release installs when its SHA256SUMS vouches for the binary", async () => {
    const binPath = stageEngineDir();
    stubRelease(`${sha256("other")}  ./SHA256SUMS.sigstore.json\n${sumsLine(sha256(ENGINE))}`);

    await installEngine({ version: OVERRIDE });

    expect(readInstalledEngineVersion(binPath)).toBe(OVERRIDE);
  }, 30_000);

  test("an overridden release installs when SHA256SUMS answers 504 before it answers", async () => {
    const binPath = stageEngineDir();
    stubSumsOutage([504, 502], sumsLine(sha256(ENGINE)));

    await installEngine({ version: OVERRIDE });

    expect(readInstalledEngineVersion(binPath)).toBe(OVERRIDE);
  }, 30_000);

  test("a SHA256SUMS that keeps answering 5xx reads as an outage, not a missing file", async () => {
    const binPath = stageEngineDir();
    stubSumsOutage([503, 503, 503], sumsLine(sha256(ENGINE)));

    await expect(installEngine({ version: OVERRIDE })).rejects.toThrow(
      `Failed to fetch SHA256SUMS for release v${OVERRIDE}: GitHub answered HTTP 503 on all 3 attempts.`,
    );
    expect(existsSync(binPath)).toBe(false);
  }, 30_000);

  test("an overridden release refuses a binary its SHA256SUMS does not vouch for", async () => {
    const binPath = stageEngineDir();
    const wrong = sha256("a different binary");
    stubRelease(sumsLine(wrong));

    await expect(installEngine({ version: OVERRIDE })).rejects.toThrow(`expected sha256 ${wrong}, got ${sha256(ENGINE)}`);
    expect(existsSync(binPath)).toBe(false);
  }, 30_000);

  test("an overridden release without SHA256SUMS is refused before its binary is downloaded", async () => {
    const binPath = stageEngineDir();
    const urls = stubRelease(null);

    await expect(installEngine({ version: OVERRIDE })).rejects.toThrow(`release v${OVERRIDE} publishes no SHA256SUMS`);
    expect(urls.filter((u) => u.endsWith(`/${getEngineBinaryName()}`))).toEqual([]);
    expect(existsSync(binPath)).toBe(false);
  }, 30_000);

  sidecarTest(
    "a sidecar that does not match is discarded while the verified engine still installs",
    async () => {
      const binPath = stageEngineDir();
      const [mismatched] = SIDECARS;
      stubRelease(`${sumsLine(sha256(ENGINE))}${sha256("not the served sidecar")}  ./${mismatched!.assetName}\n`);

      await installEngine({ version: OVERRIDE });

      expect(readInstalledEngineVersion(binPath)).toBe(OVERRIDE);
      expect(existsSync(join(dirname(binPath), mismatched!.fileBasename))).toBe(false);
    },
    30_000,
  );

  // Greptile P2 on #1263: the previous release's helper would otherwise run beside the new engine unverified.
  sidecarTest(
    "a sidecar the new release's SHA256SUMS does not list is removed rather than kept from the old install",
    async () => {
      const binPath = stageEngineDir();
      for (const spec of SIDECARS) {
        const path = join(dirname(binPath), spec.fileBasename);
        writeExecutable(path, "#!/bin/sh\nexit 0\n");
      }
      stubRelease(sumsLine(sha256(ENGINE)));

      await installEngine({ version: OVERRIDE });

      expect(readInstalledEngineVersion(binPath)).toBe(OVERRIDE);
      for (const spec of SIDECARS) expect(existsSync(join(dirname(binPath), spec.fileBasename))).toBe(false);
    },
    30_000,
  );

  test("kesha install renders the refusal and exits 1", async () => {
    const binPath = stageEngineDir();
    const dir = tempDir("kesha-integrity-cli-");
    const script = join(dir, "install.ts");
    writeFileSync(
      script,
      `import { performInstall } from ${JSON.stringify(join(import.meta.dir, "../../src/cli/install.ts"))};\n` +
        `import { engineChecksums } from ${JSON.stringify(join(import.meta.dir, "../../src/engine-install.ts"))};\n` +
        `engineChecksums.pins = ${JSON.stringify(PINS)};\n` +
        `const body = ${JSON.stringify(ENGINE)};\n` +
        `globalThis.fetch = (async () => new Response(body, { status: 200 })) as typeof fetch;\n` +
        `await performInstall({ noCache: false, ttsLangs: [], engineVersion: ${JSON.stringify(PINNED)} });\n`,
    );
    const proc = Bun.spawn([process.execPath, script], {
      env: { ...process.env, KESHA_ENGINE_BIN: binPath },
      stdout: "ignore",
      stderr: "pipe",
    });
    const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);

    expect(exitCode).toBe(1);
    expect(stderr).toContain(`kesha-engine binary ${getEngineBinaryName()} from release v${PINNED} does not match its pinned SHA-256`);
    expect(stderr).toContain("hint: re-run `kesha install`");
    expect(existsSync(binPath)).toBe(false);
  }, 30_000);
});

/** An engine that runs and describes itself like the real one, but is not the bytes any release published. */
const ALTERED = `${ENGINE}# altered after install\n`;

/** Stages a cache-valid install of the pinned version whose engine and sidecars are ALTERED. */
function stageAlteredInstall(binPath: string, marker = PINNED): void {
  mkdirSync(dirname(binPath), { recursive: true });
  for (const path of [binPath, ...SIDECARS.map((s) => join(dirname(binPath), s.fileBasename))]) {
    writeExecutable(path, ALTERED);
  }
  writeFileSync(getVersionMarkerPath(binPath), `${marker}\n`);
}

describe("the installed text language sidecar outlives a failed install (#1998)", () => {
  const NEW_SIDECAR = "#!/bin/sh\n# the requested release\nexit 0\n";
  const OLD_SIDECAR = "#!/bin/sh\n# the previous release\nexit 0\n";
  const [spec] = SIDECARS;
  type Serve = (signal?: AbortSignal | null) => Response | Promise<Response>;

  function stageOldInstall(): { sidecar: string } {
    const binPath = getEngineBinPath();
    stageAlteredInstall(binPath, "1.0.0");
    const sidecar = join(dirname(binPath), spec!.fileBasename);
    writeExecutable(sidecar, OLD_SIDECAR);
    return { sidecar };
  }

  function serve(answers: { sums?: Serve; engine?: Serve; sidecar?: Serve }): void {
    globalThis.fetch = (async (input: Request | URL | string, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const answer = url.endsWith("/SHA256SUMS") ? answers.sums : url.endsWith(`/${spec!.assetName}`) ? answers.sidecar : answers.engine;
      if (!answer) throw new Error("connection refused");
      return answer(init?.signal);
    }) as typeof fetch;
  }

  function cutAfter(text: string): Response {
    let sent = false;
    return new Response(
      new ReadableStream({
        pull(controller) {
          if (sent) return controller.error(new Error("connection reset"));
          sent = true;
          controller.enqueue(new TextEncoder().encode(text));
        },
      }),
    );
  }

  const expectOldEngine = () => expect(readFileSync(getEngineBinPath(), "utf8")).toBe(ALTERED);

  /** The new sidecar is whole on disk, wherever the installer keeps it. */
  async function sidecarArrived(dir: string): Promise<void> {
    const arrived = () => readdirSync(dir).some((name) => name.startsWith(spec!.fileBasename) && readFileSync(join(dir, name), "utf8") === NEW_SIDECAR);
    while (!arrived()) await Bun.sleep(5);
  }

  const pinsOf = (engine: string, sidecar: string) => ({
    ...PINS,
    sha256: { ...PINS.sha256, [getEngineBinaryName()]: sha256(engine), [spec!.assetName]: sha256(sidecar) },
  });

  function captureWarnings(): string[] {
    const warnings: string[] = [];
    log.warn = (msg: string) => void warnings.push(msg);
    return warnings;
  }

  for (const [when, sums] of [
    ["the network is down", undefined],
    ["the release does not exist", () => new Response("Not Found", { status: 404 })],
  ] as const)
    sidecarTest(
      `when ${when}`,
      async () => {
        const { sidecar } = stageOldInstall();
        serve({ sums });
        const warnings = captureWarnings();

        await expect(installEngine({ version: OVERRIDE })).rejects.toThrow("SHA256SUMS");

        expect(existsSync(sidecar) && readFileSync(sidecar, "utf8")).toBe(OLD_SIDECAR);
        expectOldEngine();
        expect(warnings.filter((w) => w.includes(spec!.displayName))).toEqual([]);
      },
      30_000,
    );

  for (const [when, answer, error] of [
    ["breaks off", () => cutAfter("#!/bin/sh"), "broke off"],
    ["does not match its SHA-256", () => new Response("altered"), "does not match its pinned SHA-256"],
  ] as const)
    sidecarTest(
      `when the engine download ${when} after the new sidecar arrived`,
      async () => {
        const { sidecar } = stageOldInstall();
        engineChecksums.pins = pinsOf(ENGINE, NEW_SIDECAR);
        serve({
          sidecar: () => new Response(NEW_SIDECAR),
          engine: async () => {
            await sidecarArrived(dirname(sidecar));
            return answer();
          },
        });

        await expect(installEngine({ version: PINNED })).rejects.toThrow(error);

        expect(readFileSync(sidecar, "utf8")).toBe(OLD_SIDECAR);
        expectOldEngine();
        expect(readdirSync(dirname(sidecar)).filter((name) => name.includes(".part."))).toEqual([]);
      },
      30_000,
    );

  sidecarTest(
    "when the engine fails while its sidecar is still arriving, which is cancelled and cleaned up",
    async () => {
      const { sidecar } = stageOldInstall();
      const staged = () => readdirSync(dirname(sidecar)).filter((name) => name.startsWith(`${spec!.fileBasename}.part.`));
      serve({
        sidecar: (signal) =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new Uint8Array(4_000_000));
                signal?.addEventListener("abort", () => setTimeout(() => controller.error(signal.reason), 50));
              },
            }),
          ),
        engine: async () => {
          while (staged().length === 0) await Bun.sleep(5);
          return new Response("altered");
        },
      });

      await expect(installEngine({ version: PINNED })).rejects.toThrow("does not match its pinned SHA-256");

      expect(staged()).toEqual([]);
      expect(readFileSync(sidecar, "utf8")).toBe(OLD_SIDECAR);
    },
    10_000,
  );

  for (const [when, answer] of [
    ["cannot be fetched", undefined],
    ["breaks off half way", () => cutAfter("#!/bin/sh")],
  ] as const)
    sidecarTest(
      `when the new engine installs and its sidecar ${when}`,
      async () => {
        const { sidecar } = stageOldInstall();
        engineChecksums.pins = pinsOf(ENGINE, NEW_SIDECAR);
        serve({ engine: () => new Response(ENGINE), sidecar: answer });
        const warnings = captureWarnings();

        await installEngine({ version: PINNED });

        expect(readFileSync(sidecar, "utf8")).toBe(OLD_SIDECAR);
        expect(warnings.find((w) => w.includes(spec!.displayName))).toEndWith(
          "; the one from the previous install stays; run `kesha install` again to fetch the new one, with `--no-cache` if you pass `--engine-version`.",
        );

        serve({ sidecar: () => new Response(NEW_SIDECAR) });
        await installEngine({ version: PINNED });
        expect(readFileSync(sidecar, "utf8")).toBe(NEW_SIDECAR);
      },
      30_000,
    );

  sidecarTest(
    "when the engine is already installed, its sidecar does not run and the network is down",
    async () => {
      const { sidecar } = stageOldInstall();
      writeFileSync(getVersionMarkerPath(getEngineBinPath()), `${OVERRIDE}\n`);
      writeExecutable(sidecar, "\x7fELF truncated");
      const before = sha256(readFileSync(sidecar));
      serve({});
      const warnings = captureWarnings();

      await installEngine({ version: OVERRIDE });

      expect(existsSync(sidecar) && sha256(readFileSync(sidecar))).toBe(before);
      expect(warnings.find((w) => w.startsWith("Could not verify"))).toEndWith(`; ${spec!.unavailableHint}.`);
    },
    30_000,
  );

  const engineSumOnly = () => new Response(`${sha256(ENGINE)}  ${getEngineBinaryName()}\n`);
  for (const [when, version] of [
    ["does not match its SHA-256", PINNED],
    ["has no SHA-256 in the release", OVERRIDE],
  ] as const)
    sidecarTest(
      `but not a new engine whose own sidecar ${when}`,
      async () => {
        const { sidecar } = stageOldInstall();
        engineChecksums.pins = pinsOf(ENGINE, NEW_SIDECAR);
        serve({ sums: engineSumOnly, engine: () => new Response(ENGINE), sidecar: () => new Response("altered") });
        const warnings = captureWarnings();

        await installEngine({ version });

        expect(existsSync(sidecar)).toBe(false);
        expect(warnings.find((w) => w.includes(spec!.assetName))).toEndWith("; detect-text-lang will fail until next `kesha install` (no swift -e fallback).");
      },
      30_000,
    );

  sidecarTest(
    "a sidecar that must go and cannot is a warning, and the new engine stays installed",
    async () => {
      const { sidecar } = stageOldInstall();
      rmSync(sidecar);
      // rmSync without `recursive` refuses a directory.
      mkdirSync(sidecar);
      serve({ sums: engineSumOnly, engine: () => new Response(ENGINE) });
      const warnings = captureWarnings();

      await installEngine({ version: OVERRIDE });

      expect(readInstalledEngineVersion(getEngineBinPath())).toBe(OVERRIDE);
      const warning = warnings.find((w) => w.includes(spec!.assetName));
      expect(warning).toContain("; the one from the previous install could not be removed (");
      expect(warning).toEndWith(`; delete ${sidecar}.`);
    },
    30_000,
  );
});

describe("a cached install of the pinned engine is held to the pin", () => {
  test("an altered engine behind a matching marker is not trusted as a cache hit", async () => {
    const binPath = getEngineBinPath();
    stageAlteredInstall(binPath);
    stubRelease(null);

    await expect(installEngine({ version: PINNED })).rejects.toThrow("does not match its pinned SHA-256");

    expect(existsSync(binPath)).toBe(false);
    expect(existsSync(getVersionMarkerPath(binPath))).toBe(false);
  }, 30_000);

  // The default path ends in .exe on Windows, where the served script is no program.
  test.skipIf(process.platform === "win32")(
    "an altered engine is replaced by a verified download",
    async () => {
      const binPath = getEngineBinPath();
      stageAlteredInstall(binPath);
      stubRelease(null);
      expectServedBody(() => ENGINE);

      await installEngine({ version: PINNED });

      expect(readFileSync(binPath, "utf8")).toBe(ENGINE);
      expect(readInstalledEngineVersion(binPath)).toBe(PINNED);
    },
    30_000,
  );

  sidecarTest(
    "an altered sidecar next to a verified engine is replaced by a verified download",
    async () => {
      const binPath = getEngineBinPath();
      stageAlteredInstall(binPath);
      writeFileSync(binPath, ENGINE);
      stubRelease(null);
      expectServedBody(() => ENGINE);

      await installEngine({ version: PINNED });

      for (const spec of SIDECARS) {
        expect(readFileSync(join(dirname(binPath), spec.fileBasename), "utf8")).toBe(ENGINE);
      }
    },
    30_000,
  );

  // Greptile P1 on #1263: sidecars are best-effort everywhere else, so one unreadable copy must not abort the install.
  (isDarwinArm64() && process.getuid?.() !== 0 ? test : test.skip)(
    "an unreadable cached sidecar is warned about and replaced while the install completes",
    async () => {
      const binPath = getEngineBinPath();
      stageAlteredInstall(binPath);
      writeFileSync(binPath, ENGINE);
      const [unreadable, ...rest] = SIDECARS;
      const unreadablePath = join(dirname(binPath), unreadable!.fileBasename);
      for (const spec of rest) writeFileSync(join(dirname(binPath), spec.fileBasename), ENGINE);
      chmodSync(unreadablePath, 0o000);
      const warnings: string[] = [];
      log.warn = (msg: string) => void warnings.push(msg);
      stubRelease(null);
      expectServedBody(() => ENGINE);

      await installEngine({ version: PINNED });

      expect(readFileSync(unreadablePath, "utf8")).toBe(ENGINE);
      expect(warnings.some((w) => w.includes(unreadablePath) && w.includes("EACCES"))).toBe(true);
    },
    30_000,
  );

  describe("after macOS codesign has rewritten the verified bytes", () => {
    const darwinTest = process.platform === "darwin" ? test : test.skip;
    const pins = { ...PINS, sha256: Object.fromEntries(downloadedAssetNames().map((n) => [n, sha256(ENGINE)])) };
    let fakeBin = "";

    beforeEach(() => {
      fakeBin = tempDir("kesha-fake-codesign-");
      stubCodesign("# re-signed");
    });

    /** Stands in for `codesign --force --sign - <identity> <path>`: rewrites the file once, then leaves it as is. */
    function stubCodesign(mark: string): void {
      writeExecutable(join(fakeBin, "codesign"), `#!/bin/sh\nfor f; do :; done\ngrep -q '^${mark}$' "$f" || printf '${mark}\\n' >> "$f"\n`);
    }

    /** One `kesha install` in its own process, so the stub codesign on PATH is the one it spawns. */
    async function keshaInstall(expectedExit = 0, version = PINNED): Promise<string> {
      const script = join(tempDir("kesha-repeat-install-"), "install.ts");
      writeFileSync(
        script,
        `import { performInstall } from ${JSON.stringify(join(import.meta.dir, "../../src/cli/install.ts"))};\n` +
          `import { engineChecksums } from ${JSON.stringify(join(import.meta.dir, "../../src/engine-install.ts"))};\n` +
          `engineChecksums.pins = ${JSON.stringify(pins)};\n` +
          `const body = ${JSON.stringify(ENGINE)};\n` +
          `const realFetch = globalThis.fetch;\n` +
          `globalThis.fetch = (async (u, init) => init?.unix ? realFetch(u, init) : String(u).includes("/releases/download/") && !String(u).endsWith("/SHA256SUMS")\n` +
          `  ? new Response(body, { status: 200 }) : new Response("Not Found", { status: 404 })) as typeof fetch;\n` +
          `await performInstall({ noCache: false, ttsLangs: [], engineVersion: ${JSON.stringify(version)} });\n`,
      );
      const proc = Bun.spawn([process.execPath, script], {
        env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, NO_COLOR: "1", FORCE_COLOR: "0" },
        stdout: "ignore",
        stderr: "pipe",
      });
      const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
      expect(exitCode).toBe(expectedExit);
      return stderr;
    }

    // kesha serve has no Unix socket on Windows.
    test.skipIf(process.platform === "win32")(
      "kesha install asks a running kesha serve to stop its Engine",
      async () => {
        const home = tempDir("kesha-stop-");
        process.env.KESHA_HOME = home;
        const asked: string[] = [];
        using _server = Bun.serve({
          unix: join(home, "serve.sock"),
          fetch: (req) => {
            asked.push(`${req.method} ${new URL(req.url).pathname}`);
            return Response.json({ result: "stopped" });
          },
        });

        await keshaInstall();

        expect(asked).toEqual(["POST /api/stop"]);
      },
      30_000,
    );

    darwinTest(
      "a repeat install keeps the engine and sidecars it installed instead of downloading them again",
      async () => {
        const binPath = getEngineBinPath();
        expect(await keshaInstall()).toContain("Engine binary downloaded");
        expect(readFileSync(binPath, "utf8")).toBe(`${ENGINE}# re-signed\n`);

        const stderr = await keshaInstall();

        expect(stderr).toContain("Engine binary already installed");
        expect(stderr).not.toContain("Downloading");
      },
      30_000,
    );

    darwinTest(
      "an engine altered after it was signed is still replaced by a verified download",
      async () => {
        const binPath = getEngineBinPath();
        await keshaInstall();
        writeFileSync(binPath, ALTERED);

        const stderr = await keshaInstall();

        expect(stderr).toContain(`kesha-engine binary ${getEngineBinaryName()} at ${binPath} does not match its pinned SHA-256`);
        expect(readFileSync(binPath, "utf8")).toBe(`${ENGINE}# re-signed\n`);
      },
      30_000,
    );

    /** The install that follows finds a `codesign` that works again. */
    async function installWhileCodesignFails(): Promise<void> {
      writeExecutable(join(fakeBin, "codesign"), "#!/bin/sh\nexit 1\n");
      await keshaInstall();
      stubCodesign("# re-signed");
    }

    for (const [what, fileBasename, assetName, displayName, testHere] of [
      ["engine", "kesha-engine", getEngineBinaryName(), "kesha-engine binary", darwinTest],
      ["sidecar", "kesha-textlang", "kesha-textlang-darwin-arm64", "Text-lang sidecar", sidecarTest],
    ] as const) {
      testHere(
        `the ${what} a later install signs, after codesign failed on the download, is not downloaded again (#1945)`,
        async () => {
          const path = join(dirname(getEngineBinPath()), fileBasename);
          await installWhileCodesignFails();
          expect(readFileSync(path, "utf8")).toBe(ENGINE);

          await keshaInstall();
          expect(readFileSync(path, "utf8")).toBe(`${ENGINE}# re-signed\n`);
          const third = await keshaInstall();

          expect(third).not.toContain(`${assetName} at ${path} does not match its pinned SHA-256`);
          expect(third).not.toContain("Downloading");
          expect(readFileSync(`${path}.signed-sha256`, "utf8")).toBe(`${sha256(ENGINE)} ${sha256(`${ENGINE}# re-signed\n`)}\n`);
        },
        30_000,
      );

      testHere(
        `the ${what} altered after codesign failed on the download is replaced, and its bytes are never recorded`,
        async () => {
          const path = join(dirname(getEngineBinPath()), fileBasename);
          await installWhileCodesignFails();
          writeFileSync(path, ALTERED);

          const stderr = await keshaInstall();

          expect(stderr).toContain(`${assetName} at ${path} does not match its pinned SHA-256`);
          expect(readFileSync(path, "utf8")).toBe(`${ENGINE}# re-signed\n`);
          expect(readFileSync(`${path}.signed-sha256`, "utf8")).toBe(`${sha256(ENGINE)} ${sha256(`${ENGINE}# re-signed\n`)}\n`);
        },
        30_000,
      );

      testHere(
        `the ${what} a newer codesign signs into other bytes keeps its pin in the record`,
        async () => {
          const path = join(dirname(getEngineBinPath()), fileBasename);
          await keshaInstall();
          stubCodesign("# newer");

          await keshaInstall();

          expect(readFileSync(`${path}.signed-sha256`, "utf8")).toBe(`${sha256(ENGINE)} ${sha256(`${ENGINE}# re-signed\n# newer\n`)}\n`);
          expect(await keshaInstall()).not.toContain("Downloading");
        },
        30_000,
      );

      (canChmod ? testHere : test.skip)(
        `a signing record of the cached ${what} that cannot be replaced is warned about, and the install goes on`,
        async () => {
          const path = join(dirname(getEngineBinPath()), fileBasename);
          const record = `${path}.signed-sha256`;
          await installWhileCodesignFails();
          rmSync(record);
          mkdirSync(record);
          writeFileSync(join(record, "kept"), "");
          makeReadOnly(record);

          const stderr = await keshaInstall();

          const warning = stderr.split("\n").find((line) => line.startsWith(`Could not update the signing record of ${displayName} (`));
          expect(warning).toContain(record);
          expect(stderr).not.toContain("Downloading");
          expect(readFileSync(path, "utf8")).toBe(`${ENGINE}# re-signed\n`);
        },
        30_000,
      );

      testHere(
        `the signing record of the ${what} is left alone when signing changes nothing`,
        async () => {
          const record = `${join(dirname(getEngineBinPath()), fileBasename)}.signed-sha256`;
          await keshaInstall();
          const longAgo = new Date("2001-01-01T00:00:00Z");
          utimesSync(record, longAgo, longAgo);

          await keshaInstall();

          expect(statSync(record).mtime).toEqual(longAgo);
        },
        30_000,
      );

      for (const [unchecked, version] of [
        ["installed by --engine-version", OVERRIDE],
        ["beside KESHA_ENGINE_BIN", PINNED],
      ] as const)
        testHere(
          `the ${what} ${unchecked} is signed without a record, since no pin vouched for it`,
          async () => {
            const binPath = unchecked === "beside KESHA_ENGINE_BIN" ? stageEngineDir() : getEngineBinPath();
            stageAlteredInstall(binPath, version);
            const path = join(dirname(binPath), fileBasename);

            await keshaInstall(0, version);

            expect(readFileSync(path, "utf8")).toBe(`${ALTERED}# re-signed\n`);
            expect(existsSync(`${path}.signed-sha256`)).toBe(false);
          },
          30_000,
        );
    }

    (canChmod ? darwinTest : test.skip)(
      "a signed engine that cannot be hashed after signing keeps its valid record, and is not downloaded again",
      async () => {
        const binPath = getEngineBinPath();
        await keshaInstall();
        writeExecutable(join(fakeBin, "codesign"), `#!/bin/sh\nfor f; do :; done\n[ "$f" != "${binPath}" ] || chmod 000 "$f"\n`);
        expect(await keshaInstall(1)).toContain("Could not update the signing record of kesha-engine binary (EACCES");
        chmodSync(binPath, 0o755);
        stubCodesign("# re-signed");

        const stderr = await keshaInstall();

        expect(stderr).not.toContain("Downloading");
        expect(readFileSync(`${binPath}.signed-sha256`, "utf8")).toBe(`${sha256(ENGINE)} ${sha256(`${ENGINE}# re-signed\n`)}\n`);
      },
      30_000,
    );

    darwinTest(
      "an unreadable signing record counts as no record, and the engine is replaced",
      async () => {
        const binPath = getEngineBinPath();
        await keshaInstall();
        rmSync(`${binPath}.signed-sha256`);
        mkdirSync(`${binPath}.signed-sha256`);

        const stderr = await keshaInstall();

        expect(stderr).toContain("does not match its pinned SHA-256");
        expect(stderr).toContain("Engine binary downloaded");
        expect(await keshaInstall()).toContain("Engine binary already installed");
      },
      30_000,
    );

    (canChmod && process.platform === "darwin" ? test : test.skip)(
      "an unreadable signing record in a read-only engine dir is refused as E_CACHE_CORRUPT",
      async () => {
        const binPath = getEngineBinPath();
        await keshaInstall();
        rmSync(`${binPath}.signed-sha256`);
        mkdirSync(`${binPath}.signed-sha256`);
        makeReadOnly(dirname(binPath));

        expect(await keshaInstall(1)).toContain("error [E_CACHE_CORRUPT]: ");
      },
      30_000,
    );
  });

  describe("the code signature's identifier, which keys Core ML's compiled-model cache", () => {
    function identifier(path: string): string {
      const stderr = Bun.spawnSync(["codesign", "-dv", path], { stderr: "pipe" }).stderr.toString();
      return /^Identifier=(.*)$/m.exec(stderr)?.[1] ?? `unsigned: ${stderr}`;
    }

    sidecarTest(
      "a downloaded engine and its sidecar each carry their own fixed identifier",
      async () => {
        const binPath = getEngineBinPath();
        stubRelease(null);
        expectServedBody(() => ENGINE);

        await installEngine({ version: PINNED });

        expect(identifier(binPath)).toBe("kesha-engine");
        expect(identifier(join(dirname(binPath), "kesha-textlang"))).toBe("kesha-textlang");
      },
      30_000,
    );

    for (const [signer, identity] of [
      ["an older CLI", []],
      ["this CLI", ["--identifier", "kesha-textlang"]],
    ] as const)
      sidecarTest(
        `a sidecar ${signer} signed keeps its identifier, so its signing record still matches`,
        async () => {
          const binPath = getEngineBinPath();
          const sidecar = join(dirname(binPath), "kesha-textlang");
          const published = readFileSync("/usr/bin/true");
          engineChecksums.pins = {
            ...PINS,
            sha256: { ...PINS.sha256, [getEngineBinaryName()]: sha256(ENGINE), "kesha-textlang-darwin-arm64": sha256(published) },
          };
          mkdirSync(dirname(binPath), { recursive: true });
          writeExecutable(binPath, ENGINE);
          writeFileSync(getVersionMarkerPath(binPath), `${PINNED}\n`);
          writeFileSync(sidecar, published, { mode: 0o755 });
          expect(Bun.spawnSync(["codesign", "--force", "--sign", "-", ...identity, sidecar]).exitCode).toBe(0);
          const signed = sha256(readFileSync(sidecar));
          writeFileSync(`${sidecar}.signed-sha256`, `${sha256(published)} ${signed}\n`);
          const urls = stubRelease(null);

          await installEngine({ version: PINNED });
          await installEngine({ version: PINNED });

          expect(sha256(readFileSync(sidecar))).toBe(signed);
          expect(urls).toEqual([]);
        },
        30_000,
      );
  });

  test("an engine the user supplied through KESHA_ENGINE_BIN is their own build and is not held to the pin", async () => {
    const binPath = stageEngineDir();
    stageAlteredInstall(binPath);
    stubRelease(null);

    await installEngine({ version: PINNED });

    expect(readFileSync(binPath, "utf8")).toBe(ALTERED);
  }, 30_000);
});

async function rejectionOf(p: Promise<unknown>): Promise<KeshaError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(KeshaError);
  return err as KeshaError;
}

describe("a cached install of the pinned engine in a read-only engine dir is still held to the pin", () => {
  readOnlyTest(
    "an altered engine is refused as E_CACHE_CORRUPT and left in place",
    async () => {
      const binPath = getEngineBinPath();
      const engineDir = dirname(binPath);
      stageAlteredInstall(binPath);
      for (const spec of SIDECARS) rmSync(join(engineDir, spec.fileBasename));
      makeReadOnly(engineDir);
      stubRelease(null);

      const err = await rejectionOf(installEngine({ version: PINNED }));

      expect(err.code).toBe("E_CACHE_CORRUPT");
      expect(err.message).toContain(`kesha-engine binary ${getEngineBinaryName()} at ${binPath} does not match its pinned SHA-256`);
      expect(err.message).toContain(`got ${sha256(ALTERED)}`);
      expect(err.hint).toContain(engineDir);
      expect(err.hint).toContain("writable");
      expect(err.hint).toContain("kesha install");
      expect(readFileSync(binPath, "utf8")).toBe(ALTERED);
      expect(readInstalledEngineVersion(binPath)).toBe(PINNED);
    },
    30_000,
  );

  readOnlySidecarTest(
    "an altered sidecar beside a verified engine is refused as E_CACHE_CORRUPT and left in place",
    async () => {
      const binPath = getEngineBinPath();
      const engineDir = dirname(binPath);
      stageAlteredInstall(binPath);
      writeFileSync(binPath, ENGINE);
      makeReadOnly(engineDir);
      stubRelease(null);
      expectServedBody(() => ENGINE);

      const err = await rejectionOf(installEngine({ version: PINNED }));

      expect(err.code).toBe("E_CACHE_CORRUPT");
      expect(err.message).toContain(SIDECARS[0]!.assetName);
      expect(err.hint).toContain(engineDir);
      for (const spec of SIDECARS) {
        expect(readFileSync(join(engineDir, spec.fileBasename), "utf8")).toBe(ALTERED);
      }
    },
    30_000,
  );

  readOnlyTest(
    "kesha install renders the refusal, exits 1 and deletes nothing",
    async () => {
      const binPath = getEngineBinPath();
      const engineDir = dirname(binPath);
      stageAlteredInstall(binPath);
      for (const spec of SIDECARS) rmSync(join(engineDir, spec.fileBasename));
      makeReadOnly(engineDir);
      const dir = tempDir("kesha-integrity-readonly-cli-");
      const script = join(dir, "install.ts");
      writeFileSync(
        script,
        `import { performInstall } from ${JSON.stringify(join(import.meta.dir, "../../src/cli/install.ts"))};\n` +
          `import { engineChecksums } from ${JSON.stringify(join(import.meta.dir, "../../src/engine-install.ts"))};\n` +
          `engineChecksums.pins = ${JSON.stringify(PINS)};\n` +
          `globalThis.fetch = (async () => new Response("Not Found", { status: 404 })) as typeof fetch;\n` +
          `await performInstall({ noCache: false, ttsLangs: [], engineVersion: ${JSON.stringify(PINNED)} });\n`,
      );
      const proc = Bun.spawn([process.execPath, script], {
        env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
        stdout: "ignore",
        stderr: "pipe",
      });
      const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);

      expect(stderr).toContain("error [E_CACHE_CORRUPT]: ");
      expect(stderr.slice(stderr.indexOf("hint: "))).toContain(engineDir);
      expect(exitCode).toBe(1);
      expect(readFileSync(binPath, "utf8")).toBe(ALTERED);
      expect(readInstalledEngineVersion(binPath)).toBe(PINNED);
    },
    30_000,
  );

  readOnlySidecarTest(
    "kesha install refuses a pinned sidecar it cannot read as E_INVALID_ARG, exits 2 and deletes nothing",
    async () => {
      const binPath = getEngineBinPath();
      const engineDir = dirname(binPath);
      stageAlteredInstall(binPath);
      writeFileSync(binPath, ENGINE);
      const [unreadable, ...rest] = SIDECARS;
      const unreadablePath = join(engineDir, unreadable!.fileBasename);
      for (const spec of rest) rmSync(join(engineDir, spec.fileBasename));
      chmodSync(unreadablePath, 0o000);
      makeReadOnly(engineDir);
      const pins = { ...PINS, sha256: { ...PINS.sha256, [getEngineBinaryName()]: sha256(ENGINE) } };
      const dir = tempDir("kesha-integrity-unreadable-cli-");
      const script = join(dir, "install.ts");
      writeFileSync(
        script,
        `import { performInstall } from ${JSON.stringify(join(import.meta.dir, "../../src/cli/install.ts"))};\n` +
          `import { engineChecksums } from ${JSON.stringify(join(import.meta.dir, "../../src/engine-install.ts"))};\n` +
          `engineChecksums.pins = ${JSON.stringify(pins)};\n` +
          `globalThis.fetch = (async () => new Response("Not Found", { status: 404 })) as typeof fetch;\n` +
          `await performInstall({ noCache: false, ttsLangs: [], engineVersion: ${JSON.stringify(PINNED)} });\n`,
      );
      const proc = Bun.spawn([process.execPath, script], {
        env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
        stdout: "ignore",
        stderr: "pipe",
      });
      const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);

      expect(stderr).toMatch(/^error \[E_INVALID_ARG\]: /m);
      expect(stderr.slice(0, stderr.indexOf("hint: "))).toContain(unreadablePath);
      expect(stderr.slice(stderr.indexOf("hint: "))).toContain("readable");
      expect(stderr.slice(stderr.indexOf("hint: "))).toContain("kesha install");
      expect(exitCode).toBe(2);
      expect(existsSync(unreadablePath)).toBe(true);
      expect(readFileSync(binPath, "utf8")).toBe(ENGINE);
    },
    30_000,
  );

  readOnlyTest(
    "kesha install refuses a pinned engine binary it cannot read as E_INVALID_ARG, exits 2 and deletes nothing",
    async () => {
      const binPath = getEngineBinPath();
      const engineDir = dirname(binPath);
      stageAlteredInstall(binPath);
      for (const spec of SIDECARS) rmSync(join(engineDir, spec.fileBasename));
      chmodSync(binPath, 0o000);
      makeReadOnly(engineDir);
      const dir = tempDir("kesha-integrity-unreadable-engine-cli-");
      const script = join(dir, "install.ts");
      writeFileSync(
        script,
        `import { performInstall } from ${JSON.stringify(join(import.meta.dir, "../../src/cli/install.ts"))};\n` +
          `import { engineChecksums } from ${JSON.stringify(join(import.meta.dir, "../../src/engine-install.ts"))};\n` +
          `engineChecksums.pins = ${JSON.stringify(PINS)};\n` +
          `globalThis.fetch = (async () => new Response("Not Found", { status: 404 })) as typeof fetch;\n` +
          `await performInstall({ noCache: false, ttsLangs: [], engineVersion: ${JSON.stringify(PINNED)} });\n`,
      );
      const proc = Bun.spawn([process.execPath, script], {
        env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
        stdout: "ignore",
        stderr: "pipe",
      });
      const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);

      expect(stderr).toMatch(/^error \[E_INVALID_ARG\]: /m);
      expect(stderr.slice(0, stderr.indexOf("hint: "))).toContain(binPath);
      expect(stderr.slice(stderr.indexOf("hint: "))).toContain("readable");
      expect(stderr.slice(stderr.indexOf("hint: "))).toContain("kesha install");
      expect(exitCode).toBe(2);
      expect(existsSync(binPath)).toBe(true);
      expect(readInstalledEngineVersion(binPath)).toBe(PINNED);
    },
    30_000,
  );

  readOnlyTest(
    "a Nix-style from-source engine, which no pin describes, still installs from a read-only dir",
    async () => {
      engineChecksums.pins = undefined;
      const binPath = stageEngineDir();
      stageAlteredInstall(binPath, engineVersion);
      makeReadOnly(dirname(binPath));
      stubRelease(null);

      await installEngine();

      expect(readFileSync(binPath, "utf8")).toBe(ALTERED);
      expect(readInstalledEngineVersion(binPath)).toBe(engineVersion);
    },
    30_000,
  );
});

describe("an install asks no pinned Engine for its languages before checking it (#2015)", () => {
  const src = (path: string) => JSON.stringify(join(import.meta.dir, "../../src", path));
  const CLI = (command: "install" | "init", ...args: string[]) =>
    `import { runCommand } from "citty";\nimport { ${command}Command } from ${src(`cli/${command}.ts`)};\nawait runCommand(${command}Command, { rawArgs: ${JSON.stringify(args)} });\n`;
  const CORE_API = (lang: string) =>
    `import { install } from ${src("lib.ts")};\nimport { exitCodeFor } from ${src("engine/events.ts")};\nawait install({ tts: [${JSON.stringify(lang)}] }).catch((e) => {\n  console.error(\`error [\${e.code}]: \${e.message}\`);\n  process.exit(exitCodeFor(e));\n});\n`;

  /** Runs `entry` in its own process, with ENGINE published as the pinned release and every download named on stderr. */
  async function run(entry: string): Promise<{ stderr: string; exitCode: number }> {
    const pins = { ...PINS, version: engineVersion, sha256: Object.fromEntries(downloadedAssetNames().map((n) => [n, sha256(ENGINE)])) };
    const home = tempDir("kesha-hash-first-");
    const preload = join(home, "release.ts");
    writeFileSync(
      preload,
      `import { engineChecksums } from ${src("engine-install.ts")};\n` +
        `engineChecksums.pins = ${JSON.stringify(pins)};\n` +
        `const realFetch = globalThis.fetch;\n` +
        `globalThis.fetch = (async (u, init) => {\n  if (init?.unix) return realFetch(u, init);\n  console.error("download " + u);\n  return new Response(${JSON.stringify(ENGINE)});\n}) as typeof fetch;\n`,
    );
    const proc = Bun.spawn([process.execPath, "--preload", preload, "-e", entry], {
      cwd: join(import.meta.dir, "../.."),
      env: { ...process.env, HOME: home, KESHA_HOME: home, NO_COLOR: "1", FORCE_COLOR: "0" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
    return { stderr, exitCode };
  }

  /** Puts a script that records each run in place of the installed Engine; returns the record's path. */
  function stageRecordingEngine(): string {
    const binPath = getEngineBinPath();
    const runs = join(tempDir("kesha-altered-runs-"), "runs");
    stageAlteredInstall(binPath, engineVersion);
    writeExecutable(binPath, ALTERED.replace("#!/bin/sh\n", `#!/bin/sh\necho "$*" >> '${runs}'\n`));
    return runs;
  }

  const recordedRuns = (runs: string) => (existsSync(runs) ? readFileSync(runs, "utf8") : "");

  const INSTALLS: [name: string, entry: string][] = [
    ["kesha install", CLI("install")],
    ["kesha install --tts ru", CLI("install", "--tts", "ru")],
    ["kesha init --yes", CLI("init", "--yes")],
    ["install({ tts })", CORE_API("ru")],
  ];

  for (const [name, entry] of INSTALLS) {
    // The default path ends in .exe on Windows, where the served script is no program.
    test.skipIf(process.platform === "win32")(
      `${name} replaces an altered engine without running it`,
      async () => {
        const runs = stageRecordingEngine();

        const { stderr, exitCode } = await run(entry);

        expect(recordedRuns(runs)).toBe("");
        expect(stderr).toContain("does not match its pinned SHA-256");
        expect(stderr).toContain("deleting it and downloading a verified copy");
        expect(readFileSync(getEngineBinPath(), "utf8")).toBe(ENGINE);
        expect(exitCode).toBe(0);
      },
      30_000,
    );

    readOnlyTest(
      `${name} refuses an altered engine in a read-only dir without running it`,
      async () => {
        const runs = stageRecordingEngine();
        makeReadOnly(dirname(getEngineBinPath()));

        const { stderr, exitCode } = await run(entry);

        expect(recordedRuns(runs)).toBe("");
        expect(stderr).toContain("[E_CACHE_CORRUPT]");
        expect(stderr).not.toContain("download http");
        expect(exitCode).toBe(1);
      },
      30_000,
    );
  }

  // No pin describes the user's own build, and the Nix build for Apple Silicon has no ja.
  const REFUSALS: [name: string, entry: string][] = [
    ["kesha install --tts ja", CLI("install", "--tts", "ja")],
    ["kesha install --plan --tts ja", CLI("install", "--plan", "--tts", "ja")],
    ["install({ tts })", CORE_API("ja")],
  ];

  for (const [name, entry] of REFUSALS) {
    test(`${name} is refused by the list of the Engine KESHA_ENGINE_BIN names, before any download`, async () => {
      const binPath = stageEngineDir();
      const languages = ["en", "es"].map((code) => ({ code, engines: ["kokoro"] }));
      writeExecutable(binPath, `#!/bin/sh\nprintf '%s\\n' '${describeJson({ backend: "onnx", features: ["tts"], tts: { languages } })}'\n`);
      writeFileSync(getVersionMarkerPath(binPath), `${engineVersion}\n`);

      const { stderr, exitCode } = await run(entry);

      expect(stderr).toContain("error [E_INVALID_ARG]: Unsupported TTS language(s): ja. Supported on this platform: en, es.");
      expect(stderr).not.toContain("download http");
      expect(exitCode).toBe(2);
    }, 30_000);
  }
});

// A source checkout carries no injected pin (openspec unified-release D1).
describe("without an injected pin, the Engine is held to its release's own SHA256SUMS", () => {
  beforeEach(() => {
    engineChecksums.pins = undefined;
  });

  test("a matching SHA256SUMS installs", async () => {
    const binPath = stageEngineDir();
    stubRelease(sumsLine(sha256(ENGINE)));

    await installEngine();

    expect(readInstalledEngineVersion(binPath)).toBe(engineVersion);
  }, 30_000);

  test("a mismatching SHA256SUMS refuses", async () => {
    const binPath = stageEngineDir();
    stubRelease(sumsLine(sha256("a different binary")));

    await expect(installEngine()).rejects.toThrow(`SHA256SUMS of release v${engineVersion}`);
    expect(existsSync(binPath)).toBe(false);
  }, 30_000);

  test("a missing SHA256SUMS refuses", async () => {
    const binPath = stageEngineDir();
    stubRelease(null);

    await expect(installEngine()).rejects.toThrow(`release v${engineVersion} publishes no SHA256SUMS`);
    expect(existsSync(binPath)).toBe(false);
  }, 30_000);

  test("a missing SHA256SUMS points to a published release instead of asking for a bug report", async () => {
    stageEngineDir();
    stubRelease(null);

    const err = await installEngine().then(
      () => null,
      (e: unknown) => e as KeshaError,
    );

    expect(err?.hint).toContain("kesha install --engine-version <version>");
    expect(err?.hint).toContain("https://github.com/drakulavich/kesha-voice-kit/releases");
    expect(err?.hint).not.toContain("report it");
  }, 30_000);

  test("a SHA256SUMS that omits the engine points to a published release instead of asking for a bug report", async () => {
    stageEngineDir();
    stubRelease(`${sha256("other")}  ./some-other-asset\n`);

    const err = await installEngine().then(
      () => null,
      (e: unknown) => e as KeshaError,
    );

    expect(err?.message).toContain(`the SHA256SUMS of release v${engineVersion} does not list it`);
    expect(err?.hint).toContain("kesha install --engine-version <version>");
    expect(err?.hint).not.toContain("report it");
  }, 30_000);

  test("an overridden release without SHA256SUMS asks for another published release, not the checkout's own", async () => {
    stageEngineDir();
    stubRelease(null);

    const err = await installEngine({ version: OVERRIDE }).then(
      () => null,
      (e: unknown) => e as KeshaError,
    );

    expect(err?.message).toContain(`release v${OVERRIDE} publishes no SHA256SUMS`);
    expect(err?.hint).toContain("https://github.com/drakulavich/kesha-voice-kit/releases");
    expect(err?.hint).not.toContain("this source checkout installs its own version");
    expect(err?.hint).not.toContain("without --engine-version");
  }, 30_000);
});
