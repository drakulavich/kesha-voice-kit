import { basename, dirname, join, resolve, sep } from "node:path";
import { errorMessage } from "./error-utils";
import { homedir, release as osRelease, tmpdir } from "node:os";
import { existsSync, mkdirSync, chmodSync, accessSync, constants, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirSizeBytes } from "./diagnostic-paths";
import { getDescribe, getEngineBinPath } from "./engine";
import { engineFunctionalHealth, probeExecutable, readExecutableVersion } from "./engine-health";
import { engineTarget, engineTargetEntries, isDarwinArm64, parseSha256Sums, SIDECARS, type SidecarSpec, targetKey } from "./engine-targets";
import { validateArgv } from "./engine/describe";
import { engineFailure, KeshaError, offProtocolLine, SUPPORT_BUNDLE_HINT } from "./engine/events";
import { engineExitCause, runEngineProcess } from "./engine/spawn";
import { keshaFluidAsrCachePath } from "./fluid-asr-cache";
import { humanBytes } from "./format";
import { acquireInstallLock } from "./install-lock";
import { log } from "./log";
import { type AssetPins, engineVersion, injectedEnginePins } from "./package-info";
import { PATH_ERRNOS } from "./path-errnos";
import { keshaCacheDir } from "./paths";
import { createLiveStatus, publishStaging, streamResponseToStaging, sweepStagingFiles } from "./progress";
import { interruptedRun } from "./process-tree";
import { getVersionMarkerPath, readInstalledEngineVersion, writeInstalledEngineVersion } from "./engine-version-marker";

export { SIDECARS } from "./engine-targets";
export { getVersionMarkerPath, readInstalledEngineVersion, writeInstalledEngineVersion } from "./engine-version-marker";

const GITHUB_REPO = "drakulavich/kesha-voice-kit";
const NETWORK_HINT = "check your network connection and try again.";
const MISMATCH_HINT = `re-run \`kesha install\`; if the mismatch persists, report it at https://github.com/${GITHUB_REPO}/issues.`;

interface ExpectedSha256 {
  sha256: string;
  source: string;
}

/** Without `--engine-version` nothing but the maintainer can make an unverifiable pinned release verifiable. */
function unverifiableFix(version: string, pins: AssetPins | undefined): string {
  if (!pins) {
    return version === engineVersion
      ? `this source checkout installs its own version v${engineVersion}, which may not be released yet: run ` +
          `\`kesha install --engine-version <version>\` with a published release that ships SHA256SUMS (https://github.com/${GITHUB_REPO}/releases).`
      : `pass --engine-version a published release that ships SHA256SUMS (https://github.com/${GITHUB_REPO}/releases).`;
  }
  return version === engineVersion
    ? `report it at https://github.com/${GITHUB_REPO}/issues: the pinned engine release v${version} must publish its checksums.`
    : `pick a release that ships SHA256SUMS (https://github.com/${GITHUB_REPO}/releases), or run ` +
        `\`kesha install\` without --engine-version to install the pinned v${engineVersion}.`;
}

/** Tests set the delay to 0, the way they replace `fetch`. */
export const sha256SumsRetry = { attempts: 3, delayMs: 2000 };

async function fetchSha256Sums(version: string, pins: AssetPins | undefined): Promise<Map<string, string>> {
  const url = `https://github.com/${GITHUB_REPO}/releases/download/v${version}/SHA256SUMS`;
  const fetchSums = async (): Promise<Response> => {
    try {
      return await fetch(url, { redirect: "follow" });
    } catch (e) {
      throw new KeshaError("E_MODEL_DOWNLOAD", `Failed to fetch SHA256SUMS for release v${version}: ${errorMessage(e)}`, {
        hint: NETWORK_HINT,
      });
    }
  };
  let res = await fetchSums();
  for (let attempt = 2; res.status >= 500 && attempt <= sha256SumsRetry.attempts; attempt++) {
    await Bun.sleep(sha256SumsRetry.delayMs * (attempt - 1));
    res = await fetchSums();
  }
  if (res.status >= 500) {
    throw new KeshaError(
      "E_MODEL_DOWNLOAD",
      `Failed to fetch SHA256SUMS for release v${version}: GitHub answered HTTP ${res.status} on all ${sha256SumsRetry.attempts} attempts.`,
      { hint: `GitHub's release downloads are failing right now; ${NETWORK_HINT}` },
    );
  }
  if (!res.ok) {
    throw new KeshaError(
      "E_MODEL_DOWNLOAD",
      `Cannot verify engine v${version}: release v${version} publishes no SHA256SUMS (HTTP ${res.status}), ` +
        "so its binaries cannot be checked before they are installed.",
      { hint: unverifiableFix(version, pins) },
    );
  }
  let body: string;
  try {
    body = await res.text();
  } catch (e) {
    throw new KeshaError("E_MODEL_DOWNLOAD", `Failed to read SHA256SUMS for release v${version}: ${errorMessage(e)}`, {
      hint: NETWORK_HINT,
    });
  }
  return parseSha256Sums(body);
}

/**
 * The pinned Engine's assets against the pins, never the network; any other release, and every release
 * in a source checkout (which carries no pin), against that release's own SHA256SUMS.
 */
export function releaseChecksums(version: string, pins: AssetPins | undefined): (assetName: string) => Promise<ExpectedSha256> {
  let sums: Promise<Map<string, string>> | undefined;
  return async (assetName) => {
    if (version === pins?.version) {
      const pinned = pins.sha256[assetName];
      if (!pinned) {
        throw new KeshaError("E_INTERNAL", `No pinned SHA-256 for ${assetName} of engine v${version}; this CLI build is incomplete`, {
          exitCode: 1,
          hint: `report it at https://github.com/${GITHUB_REPO}/issues`,
        });
      }
      return { sha256: pinned, source: "its pinned SHA-256" };
    }
    sums ??= fetchSha256Sums(version, pins);
    const sha256 = (await sums).get(assetName);
    if (!sha256) {
      throw new KeshaError(
        "E_MODEL_DOWNLOAD",
        `Cannot verify ${assetName}: the SHA256SUMS of release v${version} does not list it, so it cannot be checked before it is installed.`,
        { hint: unverifiableFix(version, pins) },
      );
    }
    return { sha256, source: `the SHA-256 in the SHA256SUMS of release v${version}` };
  };
}

/** Tests that serve a stand-in engine replace these, the way they replace `fetch`. */
export const engineChecksums = {
  pins: injectedEnginePins,
  forRelease: (version: string) => releaseChecksums(version, engineChecksums.pins),
};

async function sha256OfFile(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
  return hasher.digest("hex");
}

/** For `streamResponseToStaging`, which deletes a download this refuses. */
async function verifyDownload(path: string, what: string, version: string, expected: ExpectedSha256): Promise<void> {
  const actual = await sha256OfFile(path);
  if (actual !== expected.sha256) {
    throw new KeshaError(
      "E_CACHE_CORRUPT",
      `${what} from release v${version} does not match ${expected.source}: ` +
        `expected sha256 ${expected.sha256}, got ${actual}. The download was corrupted or altered, ` +
        "so it was deleted instead of installed.",
      { hint: MISMATCH_HINT },
    );
  }
  chmodSync(path, 0o755);
}

/** `<pin> <sha256 after codesign>` for a file that was verified before `darwinTrustBinary` rewrote it. */
function signedShaPath(path: string): string {
  return `${path}.signed-sha256`;
}

function readSignedSha(path: string): string | null {
  try {
    return readFileSync(signedShaPath(path), "utf8").trim();
  } catch {
    return null;
  }
}

/** A record for such a file would whitelist bytes nobody verified. */
const UNPINNED = Symbol("unpinned");
/** The pin this install verified the file against. */
type Verification = string | typeof UNPINNED;

async function trustAsset(path: string, displayName: string, verified: Verification, identity?: string[]): Promise<void> {
  darwinTrustBinary(path, displayName, identity);
  if (process.platform !== "darwin" || verified === UNPINNED) return;
  const record = `${verified} ${await sha256OfFile(path)}`;
  if (readSignedSha(path) === record) return;
  rmSync(signedShaPath(path), { recursive: true, force: true });
  writeFileSync(signedShaPath(path), `${record}\n`);
}

function trustVerifiedDownload(path: string, displayName: string, pin: string): Promise<void> {
  return trustAsset(path, displayName, pin, ["--identifier", basename(path)]);
}

/** A record that cannot be written costs at most one repeated download, so it never stops the install. */
async function retrustCachedAsset(path: string, displayName: string, verified: Verification): Promise<void> {
  try {
    await trustAsset(path, displayName, verified);
  } catch (e) {
    log.warn(`Could not update the signing record of ${displayName} (${errorMessage(e)}); the next \`kesha install\` may download it again.`);
  }
}

type CachedAssetCheck = { verified: Verification } | { verified: null; mismatch: string };

/** Holds a cached asset of the pinned release to its pin or signing record, and only reads. `--engine-version` caches are not re-hashed. */
async function checkCachedAsset(path: string, assetName: string, what: string, version: string | null): Promise<CachedAssetCheck> {
  // KESHA_ENGINE_BIN names the user's own build, which no release pin describes.
  if (version !== engineChecksums.pins?.version || process.env.KESHA_ENGINE_BIN || !existsSync(path)) return { verified: UNPINNED };
  const expected = await engineChecksums.forRelease(version)(assetName);
  const actual = await sha256OfFile(path);
  if (actual === expected.sha256 || readSignedSha(path) === `${expected.sha256} ${actual}`) return { verified: expected.sha256 };
  return {
    verified: null,
    mismatch: `Installed ${what} ${assetName} at ${path} does not match ${expected.source} ` + `(expected sha256 ${expected.sha256}, got ${actual})`,
  };
}

/** For what only looks at the installed Engine: false for one an install would refuse to run. A file that cannot be read matches nothing. */
export async function installedEnginePassesCheck(binPath: string): Promise<boolean> {
  const assetName = engineTarget()?.assetName ?? "kesha-engine";
  const check = await checkCachedAsset(binPath, assetName, "kesha-engine binary", readInstalledEngineVersion(binPath)).catch(() => null);
  return check !== null && check.verified !== null;
}

/** A cached asset that fails its check is deleted so the verified download replaces it (null), or refused when its directory is read-only. */
async function verifyCachedAsset(path: string, assetName: string, what: string, version: string, canRepair: boolean): Promise<Verification | null> {
  let check: CachedAssetCheck;
  try {
    check = await checkCachedAsset(path, assetName, what, version);
  } catch (e) {
    throw canRepair ? e : unreadableInReadOnlyDir(path, e);
  }
  if (check.verified !== null) return check.verified;
  const { mismatch } = check;
  if (!canRepair) {
    const dir = dirname(path);
    throw new KeshaError("E_CACHE_CORRUPT", `${mismatch}; ${dir} is read-only, so it cannot be replaced.`, {
      hint:
        `make ${dir} writable and re-run \`kesha install\` to replace it with a verified copy, ` +
        "or point KESHA_CACHE_DIR at a writable directory and re-run `kesha install`.",
    });
  }
  log.warn(`${mismatch}; deleting it and downloading a verified copy.`);
  rmSync(path, { force: true });
  return null;
}

export function getEngineBinaryName(platform: string = process.platform, arch: string = process.arch): string {
  const target = engineTarget(platform, arch);
  if (!target) {
    const supported = engineTargetEntries()
      .map((e) => targetKey(e.platform, e.arch))
      .join(", ");
    throw new KeshaError("E_UNSUPPORTED_PLATFORM", `no published kesha-engine for ${platform} ${arch}`, {
      hint: `supported: ${supported} (docs/product-positioning.md#platform-matrix)`,
    });
  }
  return target.assetName;
}

/** macOS 15 is Darwin 24. */
const MIN_DARWIN_KERNEL_MAJOR = 24;

/** The platform pre-check: a request this host can never serve fails before the lock, the download or any Engine exists. */
export function assertPlatformCanInstall(
  request: Pick<EngineInstallRequest, "cohere" | "gigaam">,
  platform: string = process.platform,
  arch: string = process.arch,
  kernelRelease: string = osRelease(),
): void {
  if (platform === "darwin" && Number.parseInt(kernelRelease, 10) < MIN_DARWIN_KERNEL_MAJOR) {
    throw new KeshaError("E_UNSUPPORTED_PLATFORM", `the Engine needs macOS 15 or newer; this Mac runs Darwin ${kernelRelease}`, {
      hint: "an Engine that is already installed keeps working; upgrade macOS to install a new one",
    });
  }
  if (request.cohere && !isDarwinArm64(platform, arch)) {
    throw new KeshaError("E_UNSUPPORTED_PLATFORM", `--cohere needs the CoreML engine, which ships for darwin-arm64 only; this host is ${platform} ${arch}`);
  }
  if (request.gigaam && platform === "darwin" && !isDarwinArm64(platform, arch)) {
    throw new KeshaError("E_UNSUPPORTED_PLATFORM", `--gigaam on a Mac needs Apple Silicon; this host is ${platform} ${arch}`);
  }
}

const RETIRED_SIDECAR_FILENAMES = [
  // Historical installed filenames.
  "kesha-kokoro",
  "kesha-diarize",
  "say-avspeech",
  "say-avspeech.signed-sha256",
  // Historical release-asset filenames. Keep these explicit: the text-lang
  // helper is still active and must not be swept up by a glob.
  "kesha-kokoro-darwin-arm64",
  "kesha-diarize-darwin-arm64",
];

export function cleanupRetiredSidecars(engineDir: string): string[] {
  const removed: string[] = [];

  for (const filename of RETIRED_SIDECAR_FILENAMES) {
    const path = join(engineDir, filename);
    if (!existsSync(path)) continue;

    try {
      rmSync(path);
      removed.push(filename);
    } catch (e) {
      log.warn(`Could not remove retired sidecar ${filename} (${errorMessage(e)}); continuing.`);
    }
  }

  if (removed.length > 0) {
    log.progress(`Removed retired sidecars: ${removed.join(", ")}.`);
  }

  return removed;
}

/** Removes the 6-bit encoder no supported engine loads, ahead of the Encoder_v2 download so the disk never holds both; best-effort. */
export function removeUnusedAsrEncoder(): void {
  // Never fluidAsrCachePath: it can be FluidAudio's own directory, which other apps share.
  const encoder = join(keshaFluidAsrCachePath(), "Encoder.mlmodelc");
  if (!existsSync(encoder)) return;
  const size = humanBytes(dirSizeBytes(encoder));
  try {
    rmSync(encoder, { recursive: true });
    log.progress(`Removed the unused 6-bit ASR encoder (${size}).`);
  } catch (e) {
    log.warn(`Could not remove the unused 6-bit ASR encoder ${encoder} (${errorMessage(e)}); continuing.`);
  }
}

/** Best-effort; `alreadyDoneExit1` marks the exit-1 stderr that means the work was already done. */
function trustStep(argv: string[], label: string, displayName: string, alreadyDoneExit1?: RegExp): boolean {
  try {
    const proc = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe" });
    const stderr = new TextDecoder().decode(proc.stderr).trim();
    const ok = proc.exitCode === 0 || (proc.exitCode === 1 && alreadyDoneExit1 !== undefined && alreadyDoneExit1.test(stderr));
    if (!ok) log.debug(`${label} on ${displayName} exited ${proc.exitCode}: ${stderr}`);
    return ok;
  } catch (e) {
    log.debug(`${label} on ${displayName} threw: ${errorMessage(e)}`);
    return false;
  }
}

/**
 * Make a freshly-downloaded Mach-O runnable on macOS 15+ Sequoia.
 *
 * The release binaries ship `Signature=adhoc` (no Apple Developer ID), and an HTTPS download
 * into `~/.cache/...` carries a `com.apple.provenance` xattr. On Sequoia that combination is
 * SIGKILLed on first invocation (exit 137) before Rust's main runs, with no log line.
 *
 * Re-signing ad-hoc with the host identity and stripping the provenance xattr each unblock it
 * on their own in field reports, and `xattr` survives a machine with no `codesign` on PATH, so
 * both run. Linux/Windows never reach this function.
 *
 * Core ML's compiled-model cache follows the signature's identifier, and codesign's default one is
 * new in every build: a download gets a fixed one, a cached file keeps its own, since `<file>.signed-sha256`
 * records its bytes.
 */
function darwinTrustBinary(path: string, displayName: string, identity = ["--preserve-metadata=identifier"]): void {
  if (process.platform !== "darwin") return;
  const codesignOk = trustStep(["codesign", "--force", "--sign", "-", ...identity, path], "codesign", displayName);
  // A file placed by `bun link` was never downloaded, so exit 1 "No such xattr" is the outcome we wanted.
  const xattrOk = trustStep(["xattr", "-d", "com.apple.provenance", path], "xattr -d", displayName, /No such xattr/i);
  if (!codesignOk && !xattrOk) {
    // POSIX single-quote escape so spaces/metachars in the path don't break paste-into-shell.
    const q = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`;
    log.warn(
      `Could not unblock ${displayName} for macOS Gatekeeper (both codesign ` +
        `and xattr failed); if the binary refuses to run, manually run: ` +
        `codesign --force --sign - ${q(path)}  &&  xattr -d com.apple.provenance ${q(path)}`,
    );
  }
}

type SidecarDownload = { stagingPath: string; sha256: string } | { failure: string; unverified: boolean };

/** Downloads and verifies a Swift sidecar beside its destination without touching the installed one. Best-effort: never rejects. */
async function stageSidecar(
  spec: SidecarSpec,
  binPath: string,
  version: string,
  checksums: (assetName: string) => Promise<ExpectedSha256>,
  signal?: AbortSignal,
): Promise<SidecarDownload | null> {
  if (!isDarwinArm64()) return null;

  let expected: ExpectedSha256;
  try {
    expected = await checksums(spec.assetName);
  } catch (e) {
    return { failure: `Could not verify ${spec.displayName} for v${version} (${errorMessage(e)})`, unverified: true };
  }

  let res: Response;
  try {
    res = await fetch(`https://github.com/${GITHUB_REPO}/releases/download/v${version}/${spec.assetName}`, { redirect: "follow", signal });
  } catch (e) {
    return { failure: `Could not fetch ${spec.displayName} (${errorMessage(e)})`, unverified: false };
  }
  if (!res.ok) return { failure: `${spec.displayName} not in release v${version} (HTTP ${res.status})`, unverified: false };

  try {
    const { stagingPath } = await streamResponseToStaging(res, join(dirname(binPath), spec.fileBasename), spec.displayName, (path) =>
      verifyDownload(path, `${spec.displayName} ${spec.assetName}`, version, expected),
    );
    return { stagingPath, sha256: expected.sha256 };
  } catch (e) {
    if (e instanceof KeshaError && e.code === "E_CACHE_CORRUPT") {
      return { failure: `${e.message}\n  Fix: ${MISMATCH_HINT}\n  ${spec.displayName} not installed`, unverified: true };
    }
    return { failure: `${spec.displayName} install failed (${errorMessage(e)})`, unverified: false };
  }
}

/** Runs only once the Engine the sidecar belongs to is in place; `replaced` says this install put it there. */
async function placeSidecar(spec: SidecarSpec, binPath: string, download: SidecarDownload | null, replaced: boolean): Promise<void> {
  if (!download) return;
  const sidecarPath = join(dirname(binPath), spec.fileBasename);
  if ("failure" in download) {
    let outcome = spec.unavailableHint;
    if (replaced && download.unverified) {
      // The previous release's helper must not run beside an Engine whose own helper failed verification (#1263).
      try {
        rmSync(sidecarPath, { force: true });
      } catch (e) {
        outcome = `the one from the previous install could not be removed (${errorMessage(e)}); delete ${sidecarPath}`;
      }
    } else if (replaced && existsSync(sidecarPath)) {
      outcome = "the one from the previous install stays; run `kesha install` again to fetch the new one, with `--no-cache` if you pass `--engine-version`";
    }
    log.warn(`${download.failure}; ${outcome}.`);
    return;
  }
  try {
    publishStaging(download.stagingPath, sidecarPath);
    await trustVerifiedDownload(sidecarPath, spec.displayName, download.sha256);
    log.progress(`${spec.displayName} installed (${spec.availableHint}).`);
  } catch (e) {
    log.warn(`${spec.displayName} install failed (${errorMessage(e)}); ${spec.unavailableHint}.`);
  }
}

/** The Engine turns `lang` into a voice (`tts::voices::stated_voice`). `timeoutMs` exists for tests; install always uses the default. */
export async function warmDarwinKokoro(binPath: string, lang: string, timeoutMs = 180_000): Promise<void> {
  if (!isDarwinArm64()) return;
  // Kokoro now runs in-engine (FluidAudio CoreML, system_kokoro) — warm it by
  // exercising the engine's own `say`, not a sidecar. The first synthesis
  // compiles/fetches FluidAudio's CoreML Kokoro cache.
  if (!existsSync(binPath)) return;

  const outPath = join(tmpdir(), `kesha-kokoro-warmup-${process.pid}.wav`);
  let args: string[];
  try {
    const describe = await getDescribe();
    if (describe.backend === "onnx") return;
    const validated = validateArgv(["say", "--voice", "auto", "--lang", lang, "--out", outPath, "Kesha warmup."], describe);
    for (const warning of validated.warnings) log.warn(warning);
    args = validated.argv;
  } catch (e) {
    log.warn(`FluidAudio Kokoro warmup skipped (${errorMessage(e)}); the first \`kesha say\` may still be slow.`);
    return;
  }
  log.progress("Warming FluidAudio Kokoro CoreML cache...");

  const startedAt = performance.now();
  try {
    const { exitCode, aborted, events } = await runEngineProcess(binPath, args, {
      stdio: ["ignore", "ignore", "pipe"],
      signal: AbortSignal.timeout(timeoutMs),
    });

    // A Ctrl+C that lands while the deadline is stopping the engine is still the user's interrupt.
    const interrupted = interruptedRun(exitCode);
    if (interrupted) throw interrupted;
    if (aborted) {
      log.warn("FluidAudio Kokoro warmup timed out; the first `kesha say` may still be slow.");
      return;
    }
    if (exitCode !== 0 || events.invalid.length > 0 || events.error) {
      const err = engineFailure("say", events, exitCode);
      log.warn(`FluidAudio Kokoro warmup failed (${errorMessage(err)}); the first \`kesha say\` may still be slow.`);
      return;
    }

    log.progress(`FluidAudio Kokoro warmed (${Math.round(performance.now() - startedAt)}ms).`);
  } catch (e) {
    // A launch failure was never the warmup's to swallow, and an interrupt is the user's.
    if (e instanceof KeshaError && (e.code === "E_INTERRUPTED" || e.code === "E_ENGINE_SPAWN")) throw e;
    log.warn(`FluidAudio Kokoro warmup failed (${errorMessage(e)}); the first \`kesha say\` may still be slow.`);
  } finally {
    try {
      rmSync(outPath, { force: true });
    } catch {
      // best-effort cleanup only
    }
  }
}

/** Build the `kesha-engine install` argv from options. Exported for testing. */
export function buildEngineInstallArgs(opts: { noCache: boolean } & InstallOptions): string[] {
  return [
    "install",
    ...(opts.noCache ? ["--no-cache"] : []),
    ...(opts.ttsLangs && opts.ttsLangs.length > 0 ? ["--tts", ...opts.ttsLangs] : []),
    ...(opts.vad ? ["--vad"] : []),
    ...(opts.cohere ? ["--cohere"] : []),
    ...(opts.gigaam ? ["--gigaam"] : []),
  ];
}

interface InstallOptions {
  /** TTS languages to install (empty/undefined = no TTS). */
  ttsLangs?: string[];
  /** Also install Silero VAD model for long-audio preprocessing. */
  vad?: boolean;
  /** Also install Cohere Transcribe 2.0 Nano (darwin-arm64 only). */
  cohere?: boolean;
  /** Also install GigaAM Multilingual v2 (Linux, Windows, darwin-arm64); the engine adds the VAD model it needs. */
  gigaam?: boolean;
}

/** A sidecar that is present but unrunnable is as useless as an absent one, and `kesha install` is the repair (#770). */
async function sidecarNeedsDownload(spec: SidecarSpec, engineDir: string): Promise<boolean> {
  const health = await probeExecutable(join(engineDir, spec.fileBasename));
  if (health.status === "ok") return false;
  if (health.status === "unusable") {
    log.warn(`${spec.displayName} is installed but does not run (${health.detail}); re-downloading it.`);
  }
  return true;
}

/**
 * Cache-valid path: the binary at binPath already matches the requested version.
 * Re-trusts it and re-fetches any sidecar the cached install is missing or cannot run.
 */
async function refreshCachedEngine(binPath: string, verified: Verification, canWriteEngineDir: boolean, noCache: boolean, version: string): Promise<void> {
  const engineDir = dirname(binPath);
  if (noCache && !canWriteEngineDir) {
    log.warn(`Engine binary at v${version} is on a read-only filesystem; --no-cache skipped for engine (still forwarded to model installs).`);
  } else {
    log.progress(`Engine binary already installed (v${version}).`);
  }
  // Re-trust on cache hit: a user who upgraded to Sequoia after install would still have
  // com.apple.provenance attached; idempotent (~10ms no-op if already correct).
  if (canWriteEngineDir && existsSync(binPath)) {
    await retrustCachedAsset(binPath, "kesha-engine binary", verified);
  }
  // Top up missing or broken sidecars (pre-#141/#199 cached binaries never had them).
  if (canWriteEngineDir) {
    const checksums = engineChecksums.forRelease(version);
    await Promise.all(
      SIDECARS.map(async (spec) => {
        const path = join(engineDir, spec.fileBasename);
        // Re-trust before probing, for the Sequoia upgrade scenario: a provenance-blocked
        // sidecar is SIGKILLed on spawn, and re-downloading it would not lift the block.
        let sidecar: Verification | null = null;
        try {
          if (existsSync(path)) sidecar = await verifyCachedAsset(path, spec.assetName, spec.displayName, version, true);
        } catch (e) {
          log.warn(`Could not read ${spec.displayName} at ${path} (${errorMessage(e)}); removing it and downloading it again.`);
          rmSync(path, { force: true });
        }
        if (sidecar) await retrustCachedAsset(path, spec.displayName, sidecar);
        if (await sidecarNeedsDownload(spec, engineDir)) {
          await placeSidecar(spec, binPath, await stageSidecar(spec, binPath, version, checksums), false);
        }
      }),
    );
  } else {
    for (const spec of SIDECARS) {
      await verifyCachedAsset(join(engineDir, spec.fileBasename), spec.assetName, spec.displayName, version, false);
    }
  }
}

/** EACCES/EPERM are deliberately absent: those are policy (noexec, ACL, AppLocker) and never clear. */
export function isTransientSpawnLock(message: string): boolean {
  return /\b(EBUSY|ETXTBSY)\b/.test(message) || /sharing violation/i.test(message);
}

/**
 * Blocks until the freshly-downloaded engine can actually be spawned.
 *
 * A security scanner (Windows Defender is the one this was found on) holds a lock on a newly
 * written 60 MB PE while it scans, so the first spawn fails with EBUSY 15 ms after the download
 * reported success (#216). The lock is transient, so probe until it clears.
 *
 * The probe is a full health check: a Gatekeeper-SIGKILLed binary spawns without throwing, and
 * accepting that would let the `.version` marker vouch for an engine that never ran (#770).
 */
export async function waitUntilSpawnable(binPath: string, deadlineMs = 60_000): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  let lastError: string;
  let warned = false;
  let delay = 100;

  for (;;) {
    const health = await probeExecutable(binPath, ["--version"]);
    if (health.status === "ok") return;
    lastError = health.status === "unusable" ? health.detail : "the binary is gone";
    // Only a lock is worth waiting out — a missing or corrupt binary never becomes spawnable.
    if (!isTransientSpawnLock(lastError)) {
      throw new KeshaError("E_ENGINE_SPAWN", `Downloaded the engine to ${binPath} but it could not be started: ${lastError}`, {
        hint: `delete ${dirname(binPath)} and re-run \`kesha install\`.`,
      });
    }
    if (Date.now() + delay > deadline) break;
    if (!warned) {
      warned = true;
      log.progress("Waiting for the engine binary to be released by the system...");
    }
    await Bun.sleep(delay);
    delay = Math.min(delay * 2, 2_000);
  }

  throw new KeshaError(
    "E_ENGINE_SPAWN",
    `Downloaded the engine to ${binPath} but it is still locked after ` + `${Math.round(deadlineMs / 1000)}s: ${lastError}`,
    {
      hint: `a security scanner is likely holding the file. Re-run \`kesha install\`, or exclude ${dirname(binPath)} from real-time scanning.`,
    },
  );
}

/**
 * Cache-validity health check: an install interrupted before `chmod`/marker-write, or a
 * binary from another architecture, exists at the right version yet cannot start (#770) —
 * or starts and cannot describe itself, which is just as unusable (#801).
 */
async function engineWorks(binPath: string): Promise<boolean> {
  const health = await engineFunctionalHealth();
  if (health.status === "ok") return true;
  if (health.status === "mute") {
    log.warn(`Installed engine at ${binPath} runs but ${health.detail}; it is corrupt or truncated — re-downloading it.`);
    return false;
  }
  if (health.status === "protocol") {
    log.warn(`${health.detail} — re-downloading it.`);
    return false;
  }
  const detail = health.status === "unusable" ? health.detail : "binary disappeared";
  log.warn(`Installed engine at ${binPath} does not run (${detail}); it is corrupt or built for another architecture — re-downloading it.`);
  return false;
}

/** Cold path: download the engine binary (and sidecars, concurrently). */
async function fetchEngineBinary(binPath: string, installedVersion: string | null, version: string): Promise<void> {
  // Log why we're downloading — helps diagnose surprising re-downloads.
  if (existsSync(binPath) && installedVersion && installedVersion !== version) {
    log.progress(`Replacing engine v${installedVersion} → v${version}...`);
  }
  const binaryName = getEngineBinaryName();

  mkdirSync(dirname(binPath), { recursive: true });

  // Overlap sidecar fetches with the engine fetch (~15-30s saved on cold install).
  const checksums = engineChecksums.forRelease(version);
  const engineFailed = new AbortController();
  const sidecars = SIDECARS.map((spec) => ({ spec, download: stageSidecar(spec, binPath, version, checksums, engineFailed.signal) }));
  try {
    await downloadEngine(binPath, binaryName, version, checksums);
  } catch (e) {
    engineFailed.abort();
    // Awaited, or the CLI exits before the staging files are gone.
    await Promise.allSettled(sidecars.map(({ download }) => download.then((d) => d && "stagingPath" in d && rmSync(d.stagingPath, { force: true }))));
    throw e;
  }
  await Promise.all(sidecars.map(async ({ spec, download }) => placeSidecar(spec, binPath, await download, true)));
}

async function downloadEngine(binPath: string, binaryName: string, version: string, checksums: (assetName: string) => Promise<ExpectedSha256>): Promise<void> {
  const url = `https://github.com/${GITHUB_REPO}/releases/download/v${version}/${binaryName}`;
  const expected = await checksums(binaryName);

  let res: Response;
  try {
    res = await fetch(url, { redirect: "follow" });
  } catch (e) {
    throw new KeshaError("E_MODEL_DOWNLOAD", `Failed to fetch engine binary: ${errorMessage(e)}`, {
      hint: NETWORK_HINT,
    });
  }

  if (!res.ok) {
    // Names the tag: nothing falls back to the pin, so the caller must see which release 404ed.
    throw new KeshaError("E_MODEL_DOWNLOAD", `Failed to download engine binary from release v${version} (HTTP ${res.status})`, {
      hint: `check https://github.com/${GITHUB_REPO}/releases for available versions.`,
    });
  }

  try {
    const { stagingPath } = await streamResponseToStaging(res, binPath, "kesha-engine binary", (path) =>
      verifyDownload(path, `kesha-engine binary ${binaryName}`, version, expected),
    );
    publishStaging(stagingPath, binPath);
  } catch (e) {
    throw e instanceof KeshaError ? e : (engineWriteFailure(binPath, e) ?? e);
  }
  await trustVerifiedDownload(binPath, "kesha-engine binary", expected.sha256);
  // Marker last: writing it first sends the retry down the cacheValid branch, which never waits.
  await waitUntilSpawnable(binPath);
  writeInstalledEngineVersion(binPath, version);
  log.progress(`Engine binary downloaded (v${version}).`);
}

/**
 * Returns true when the engine directory is writable by the current process.
 *
 * A false result indicates a read-only install (e.g. Nix store) — callers
 * should skip download/sidecar steps rather than emitting confusing errors.
 */
export function checkEngineWritable(engineDir: string): boolean {
  if (!existsSync(engineDir)) return true; // dir will be created on cold install
  try {
    accessSync(engineDir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The install path's pre-spawn gate: checks the requested backend against the describe
 * document, then validates the built engine argv through it.
 *
 * A bare `install` (no backend, no flags) skips `getDescribe()` entirely: a read-only
 * engine dir never probes the cached binary's health, so a broken engine there
 * would otherwise fail a plain `kesha install` on a describe call that argv has nothing
 * for `validateArgv` to check anyway.
 */
async function validateInstallRequest(opts: { noCache: boolean; backend?: string } & InstallOptions): Promise<string[]> {
  const wanted = buildEngineInstallArgs({
    noCache: opts.noCache,
    ttsLangs: opts.ttsLangs,
    vad: opts.vad,
    cohere: opts.cohere,
    gigaam: opts.gigaam,
  });
  if (!opts.backend && wanted.length === 1) return wanted;

  const doc = await getDescribe();
  if (opts.backend && doc.backend !== opts.backend) {
    throw new KeshaError(
      "E_INVALID_ARG",
      `Requested backend "${opts.backend}" is not available: the installed engine for this platform uses "${doc.backend}".`,
      {
        hint: `omit --${opts.backend} to use the auto-detected backend, or run on a platform that ships the "${opts.backend}" build`,
      },
    );
  }
  const { argv, warnings } = validateArgv(wanted, doc);
  for (const warning of warnings) log.warn(warning);
  return argv;
}

/** Runs `kesha-engine install` to download/verify models. */
async function runEngineModelInstall(binPath: string, installArgs: string[]): Promise<void> {
  log.progress("Installing models...");
  // The byte percentage repaints one row; `GET`/`OK`/`retrying` are discrete steps that must stay in the log.
  const status = createLiveStatus();
  let run: Awaited<ReturnType<typeof runEngineProcess>>;
  try {
    run = await runEngineProcess(binPath, installArgs, {
      stdio: ["inherit", "inherit", "pipe"],
      sinks: {
        onProgress: (line, event) => {
          if (event.pct !== undefined) {
            status.update(line);
            return;
          }
          status.clear();
          log.progress(line);
        },
        onWarn: (line) => {
          status.clear();
          log.warn(line);
        },
      },
    });
  } finally {
    status.clear();
  }
  const { exitCode, events } = run;
  // #1301: engine 1.26.0 lets FluidAudio log a download retry it recovers from on raw fd 2; a clean exit outranks that line.
  if (exitCode === 0 && events.error === null) {
    for (const line of events.invalid) log.warn(offProtocolLine("install", line));
    return;
  }
  if (events.error || events.invalid.length > 0) throw engineFailure("install", events, exitCode);
  if (exitCode !== 0) {
    throw new KeshaError("E_INTERNAL", `Failed to install models: ${engineExitCause("install", exitCode, run.signalCode)}`, {
      exitCode: 1,
      stderr: events.stderr.trim(),
      hint: SUPPORT_BUNDLE_HINT,
    });
  }
}

/**
 * Refuses a test-run install that resolves to the developer's real engine cache (#796).
 *
 * Redirecting `KESHA_ENGINE_BIN`/`KESHA_CACHE_DIR` is opt-in per test, so a suite that forgets
 * it overwrites a real multi-GB install with a stub — and does it silently. Bun sets
 * `NODE_ENV=test` only under `bun test`, so this fires exactly there and nowhere else; the
 * refused location is always derived from `homedir()`, so an isolated cache never trips it.
 *
 * Both destinations are checked because different variables redirect them: an isolated
 * `KESHA_ENGINE_BIN` satisfied the binary half on its own while the models still downloaded
 * into the real cache (#876).
 */
export function assertNotRealCacheUnderTest(binPath: string): void {
  if (process.env.NODE_ENV !== "test") return;
  const realCache = resolve(join(homedir(), ".cache", "kesha"));
  const insideRealCache = (path: string): boolean => {
    const resolved = resolve(path);
    return resolved === realCache || resolved.startsWith(realCache + sep);
  };

  const offender = insideRealCache(binPath)
    ? { what: `install the engine into ${binPath}`, fix: "KESHA_ENGINE_BIN to a temp path" }
    : insideRealCache(keshaCacheDir())
      ? { what: `download models into ${keshaCacheDir()}`, fix: "KESHA_HOME (or KESHA_CACHE_DIR) to a temp dir" }
      : null;
  if (!offender) return;

  throw new Error(
    `Refusing to ${offender.what} during a test run: that is the real ` +
      "per-user cache, and writing there destroys the developer's install (#796).\n" +
      "  Fix: call isolateEngineCache() from tests/helpers/fake-engine.ts in beforeEach, or set " +
      `${offender.fix}.\n` +
      "  If this is not a test run, unset NODE_ENV — Bun sets NODE_ENV=test under `bun test`.",
  );
}

/**
 * #997: exit 0 from `kesha install` has to mean the requested engine is the one on disk.
 * The lock covers concurrent CLI runs; this covers what it cannot — a manual cache edit, an
 * install that predates the lock, or a lock the filesystem refused to grant.
 *
 * The binary is asked its own version because the marker alone cannot tell: a peer that
 * publishes its engine here by rename leaves our marker standing, and "the marker says what
 * we wrote" would then pass while another engine answers every later command.
 */
async function assertRequestedVersionLanded(binPath: string, version: string): Promise<void> {
  const landed = readInstalledEngineVersion(binPath);
  const reported = await readExecutableVersion(binPath);
  if (reported && reported !== version) {
    throw new KeshaError(
      "E_INSTALL_RACE",
      `installed engine v${version}, but the binary in ` +
        `${dirname(binPath)} reports v${reported} — something else published an engine there ` +
        "during this install.\n" +
        `  Fix: re-run \`kesha install --engine-version ${version}\` once no other install is ` +
        "running against this cache (KESHA_HOME, or KESHA_CACHE_DIR / KESHA_ENGINE_BIN, picks a private one).",
    );
  }
  if (landed === version && existsSync(binPath)) return;
  throw new KeshaError(
    "E_INSTALL_RACE",
    `installed engine v${version}, but ${dirname(binPath)} ` +
      `now holds ${landed ? `v${landed}` : "no recorded engine"} — something else wrote there ` +
      "during this install.\n" +
      `  Fix: re-run \`kesha install --engine-version ${version}\` once no other install is ` +
      "running against this cache (KESHA_HOME, or KESHA_CACHE_DIR / KESHA_ENGINE_BIN, picks a private one).",
  );
}

function engineDirSetting(): { name: string; value: string } | null {
  if (process.env.KESHA_ENGINE_BIN) return { name: "KESHA_ENGINE_BIN", value: process.env.KESHA_ENGINE_BIN };
  if (process.env.KESHA_CACHE_DIR) return { name: "KESHA_CACHE_DIR", value: process.env.KESHA_CACHE_DIR };
  if (process.env.KESHA_HOME) return { name: "KESHA_HOME", value: process.env.KESHA_HOME };
  return null;
}

function unreadableInReadOnlyDir(path: string, e: unknown): unknown {
  const errno = (e as NodeJS.ErrnoException).code ?? "";
  const why = PATH_ERRNOS[errno];
  if (!why) return e;
  const dir = dirname(path);
  return new KeshaError(
    "E_INVALID_ARG",
    `Cannot verify ${path} against its pinned SHA-256: ${why} (${errno}), and ${dir} is read-only, so it cannot be replaced.`,
    {
      hint: `make ${path} readable and ${dir} writable, then re-run \`kesha install\`. Or ${engineDirFix(engineDirSetting()?.name, false, dir)}`,
    },
  );
}

/** `KESHA_ENGINE_BIN` names the binary file, so "point it at a writable directory" breaks the next install. */
function engineDirFix(setting: string | undefined, notADir: boolean, engineDir: string): string {
  if (setting === "KESHA_ENGINE_BIN") {
    return notADir
      ? "point KESHA_ENGINE_BIN at a path whose parent directories are directories, not files, or unset it to install into the default cache."
      : "point KESHA_ENGINE_BIN at a writable path — the engine binary's own file path, under a directory that can be created — or unset it to install into the default cache.";
  }
  if (setting === "KESHA_CACHE_DIR") {
    return notADir
      ? "point KESHA_CACHE_DIR at a directory instead of a file, or unset it to install into the default cache."
      : "point KESHA_CACHE_DIR at a writable directory, or unset it to install into the default cache.";
  }
  return notADir
    ? `remove or rename the file blocking ${engineDir}, or point KESHA_CACHE_DIR at a directory.`
    : `point KESHA_CACHE_DIR at a writable directory, or fix the permissions on ${keshaCacheDir()}.`;
}

/**
 * Creates the engine directory up front, so a cache path the user configured fails with a code
 * and the name of the setting that supplied it instead of a raw errno from the first write
 * inside the download (#998). `recursive: true` is a no-op on a directory that already exists,
 * so a read-only Nix engine dir still reaches the writability branch in `installLockedEngine`.
 */
function ensureEngineDirCreatable(binPath: string): void {
  const engineDir = dirname(binPath);
  try {
    mkdirSync(engineDir, { recursive: true });
  } catch (e) {
    const setting = engineDirSetting();
    const errno = (e as NodeJS.ErrnoException).code ?? "";
    const why = PATH_ERRNOS[errno];
    const what = setting
      ? `${setting.name}="${setting.value}" cannot hold the engine directory ${engineDir}: ${why ?? errorMessage(e)}`
      : `cannot create the engine directory ${engineDir}: ${why ?? errorMessage(e)}`;
    if (!why) {
      throw new KeshaError(
        "E_INTERNAL",
        `${what}.\n  Fix: resolve that filesystem error and re-run \`kesha install\`; if it persists, file a bug with \`kesha support-bundle\`.`,
      );
    }
    const fix = engineDirFix(setting?.name, errno === "ENOTDIR" || errno === "EEXIST", engineDir);
    throw new KeshaError("E_INVALID_ARG", `${what}.\n  Fix: ${fix}`);
  }
}

function engineWriteFailure(binPath: string, e: unknown): KeshaError | null {
  const engineDir = dirname(binPath);
  const errno = (e as NodeJS.ErrnoException).code ?? "";
  const setting = engineDirSetting();
  const into = setting ? `${engineDir} (from ${setting.name}="${setting.value}")` : engineDir;
  const why = PATH_ERRNOS[errno];
  if (why) {
    return new KeshaError("E_INVALID_ARG", `Cannot write the engine binary into ${into}: ${why}`, {
      hint: engineDirFix(setting?.name, errno === "ENOTDIR" || errno === "EEXIST", engineDir),
    });
  }
  if (!errno) return null;
  if (errno === "ENOSPC") {
    return new KeshaError("E_INTERNAL", `Cannot write the engine binary into ${into}: no space left on its disk (ENOSPC)`, {
      hint: `the disk is full: free space on the volume that holds ${engineDir}, then re-run \`kesha install\`.`,
    });
  }
  return new KeshaError("E_INTERNAL", `Cannot write the engine binary into ${into}: ${errorMessage(e)}`, {
    hint: `resolve that filesystem error on ${engineDir} and re-run \`kesha install\`; if it persists, file a bug with \`kesha support-bundle\`.`,
  });
}

export interface EngineInstallRequest extends InstallOptions {
  noCache?: boolean;
  backend?: string;
  /** Engine release to install; defaults to the Pinned Engine version and applies to this call only. */
  version?: string;
}

/**
 * Installs one Engine release plus its models.
 *
 * `version` is the single input for the release URL, the cache-validity comparison, the
 * sidecar downloads and the recorded `.version` marker — reading the pin at any one of
 * them would install the requested Engine and then replace it on the next cache check.
 *
 * `platform` and `arch` are a seam for the unit tests, which stage CoreML-shaped engines on every CI runner; production callers take the process.
 */
const IDLE_STAGING_MS = 10 * 60 * 1000;

export async function installEngine(
  request: EngineInstallRequest = {},
  platform: string = process.platform,
  arch: string = process.arch,
  kernelRelease: string = osRelease(),
): Promise<string> {
  assertPlatformCanInstall(request, platform, arch, kernelRelease);
  const binPath = getEngineBinPath();
  assertNotRealCacheUnderTest(binPath);
  ensureEngineDirCreatable(binPath);
  const release = await acquireInstallLock(binPath);
  try {
    // A stale-lock takeover can overlap a live install on another host, so only files idle for minutes are orphans (#1581).
    if (release.held) for (const dest of [binPath, ...SIDECARS.map((s) => join(dirname(binPath), s.fileBasename))]) sweepStagingFiles(dest, IDLE_STAGING_MS);
    return await installLockedEngine(binPath, request);
  } finally {
    release();
  }
}

async function installLockedEngine(binPath: string, request: EngineInstallRequest): Promise<string> {
  const { noCache = false, backend, version = engineVersion, ...options } = request;
  const installedVersion = readInstalledEngineVersion(binPath);
  const engineDir = dirname(binPath);

  if (version !== engineVersion) {
    log.warn(`Installing engine v${version} instead of the pinned v${engineVersion}; a later \`kesha install\` without --engine-version restores the pin.`);
  }

  // Read-only engine dir = Nix-store install; skip download/sidecar writes to avoid EROFS errors.
  const canWriteEngineDir = checkEngineWritable(engineDir);

  const markerMatches = existsSync(binPath) && installedVersion === version;
  // The marker vouches for a file, not for a working binary. The probe is skipped on a read-only
  // engine dir: nothing there can be repaired, so a failed probe would only turn a usable Nix
  // install into a hard error.
  // Hashed before the health probe, so an altered binary is never run.
  const verified = markerMatches ? await verifyCachedAsset(binPath, getEngineBinaryName(), "kesha-engine binary", version, canWriteEngineDir) : null;
  // A marker without its Engine would outlive a failed download.
  if (canWriteEngineDir && !existsSync(binPath)) rmSync(getVersionMarkerPath(binPath), { force: true });
  const versionMatches = verified !== null && (!canWriteEngineDir || (await engineWorks(binPath)));
  // On read-only fs, --no-cache can't re-download; treat as cache-valid and forward flag to model install.
  const cacheValid = versionMatches && (!noCache || !canWriteEngineDir);

  if (cacheValid) {
    await refreshCachedEngine(binPath, verified, canWriteEngineDir, noCache, version);
  } else {
    if (!canWriteEngineDir) {
      // The sibling of the engine dir that cannot be *created* — #998 coded both the same way.
      throw new KeshaError(
        "E_INVALID_ARG",
        `Cannot install engine v${version}: ${engineDir} is not writable ` +
          `(installed: ${installedVersion ? `v${installedVersion}` : "no recorded version"}).\n` +
          "  Fix: point KESHA_ENGINE_BIN at a writable path, or install into a writable prefix.",
      );
    }
    await fetchEngineBinary(binPath, installedVersion, version);
  }

  const installArgs = await validateInstallRequest({ noCache, backend, ...options });

  removeUnusedAsrEncoder();
  await runEngineModelInstall(binPath, installArgs);

  // Warm the FluidAudio Kokoro CoreML cache only when a Kokoro language is
  // requested. Russian (`ru`) routes through GigaEdge, not Kokoro, so a
  // Russian-only install has nothing to warm.
  const kokoroLang = options.ttsLangs?.find((l) => l !== "ru");
  if (kokoroLang) {
    await warmDarwinKokoro(binPath, kokoroLang);
  }

  if (canWriteEngineDir) {
    cleanupRetiredSidecars(engineDir);
  }

  await assertRequestedVersionLanded(binPath, version);
  log.success(`Backend installed successfully (engine v${version}).`);
  return binPath;
}
