import { join } from "node:path";
import { isEngineInstalled, getEngineBinPath, getDescribe, engineModelStates, ENGINE_PROBE_TIMEOUT_MS, type EngineCapabilities } from "./engine";
import { KeshaError, replaceEngineHint } from "./engine/events";
import { CORRUPT_STATE, engineFunctionalHealth, NOT_FUNCTIONAL_STATE, type EngineFunctionalHealth } from "./engine-health";
import { cacheComponents, cacheTotalBytes } from "./cache-layout";
import { humanBytes } from "./format";
import { filesCached, OLDER_ENGINE_ASR_FILES } from "./install-plan";
import { installHint } from "./install-hint";
import { log } from "./log";
import { packageVersion } from "./package-info";
import { keshaCacheDir } from "./paths";
import {
  FLUID_ASR_REQUIRED,
  fluidAsrCachePath,
  fluidAsrCacheReady,
  fluidAsrRequiredFor,
  isCoremlBackend,
  OLDER_ENGINE_FLUID_ASR_REQUIRED,
  unusedAsrEncoder,
} from "./fluid-asr-cache";
import { readInstalledEngineVersion } from "./engine-version-marker";
import { fluidExternalRoots, fluidExternalTotalBytes, staleSortformerBytes, staleSortformerHint, type FluidExternalRoot } from "./fluid-roots";
import { resolveStatePaths, type StatePath } from "./state-paths";
import { installedVoiceIds } from "./voice-inventory";
import pc from "picocolors";

/** Where this process writes, each with the rule that decided it (openspec `state-directories`). */
export interface StatusPaths {
  cache: StatePath;
  logs: StatePath;
  stats: StatePath;
  mcpAudio: StatePath;
}

export function collectStatusPaths(): StatusPaths {
  const p = resolveStatePaths();
  return { cache: p.cacheDir, logs: p.logDir, stats: p.statsDbPath, mcpAudio: p.mcpAudioDir };
}

export function formatStatusLine(label: string, path: string | null, installed: boolean, missingLabel = "not installed"): string {
  const status = installed ? pc.green("✓") : pc.red("✗");
  const value = installed ? path : missingLabel;
  return `  ${status} ${label}: ${value ?? ""}`;
}

export interface ShowStatusOptions {
  disk?: boolean;
  /** Every legacy FluidAudio root is home-relative; injecting the home makes `--disk` testable (#688). */
  homeDir?: string;
}

interface StatusDiskComponent {
  label: string;
  sizeBytes: number;
}

export interface StatusDiskUsage {
  cachePath: string;
  components: StatusDiskComponent[];
  componentTotalBytes: number;
  /** The Kesha cache plus an engine installed outside it. */
  totalBytes: number;
  externalRoots: FluidExternalRoot[];
  externalTotalBytes: number;
  /** Everything Kesha put on disk, wherever it landed. */
  grandTotalBytes: number;
  staleSortformerBytes: number;
  unusedAsrEncoder: { path: string; sizeBytes: number } | null;
}

/**
 * Machine-readable `kesha status` payload (#647). Contract: every key is always
 * present — absent values are null (or `[]` for voices), never omitted, so a
 * consumer never distinguishes a missing key from a null value. `engine.installed`
 * reports only that a binary exists; usability additionally requires
 * `engine.capabilities` to be non-null.
 */
export interface StatusReport {
  cliVersion: string;
  engine: {
    installed: boolean;
    path: string;
    capabilities: EngineCapabilities | null;
  };
  voices: string[];
  runtime: { bun: string; platform: string; arch: string };
  modelMirror: string | null;
  paths: StatusPaths;
  hint: string | null;
  disk: StatusDiskUsage | null;
}

export async function collectStatus(options: ShowStatusOptions = {}): Promise<StatusReport> {
  const path = getEngineBinPath();
  const installed = isEngineInstalled();
  const health = installed ? await engineFunctionalHealth() : ({ status: "missing" } as const);
  const capabilities = health.status === "ok" ? health.capabilities : null;

  return {
    cliVersion: packageVersion,
    engine: { installed, path, capabilities },
    voices: await installedVoiceIds(),
    runtime: { bun: Bun.version, platform: process.platform, arch: process.arch },
    modelMirror: activeModelMirror(),
    paths: collectStatusPaths(),
    hint: engineHint(path, health),
    // Absent engine means no disk walk, matching the human path (#647).
    disk: installed && options.disk ? collectDiskUsage(path, capabilities?.backend, options.homeDir) : null,
  };
}

/** An engine that runs but describes nothing needs the same repair as a missing one (#801). */
function engineHint(path: string, health: EngineFunctionalHealth): string | null {
  switch (health.status) {
    case "missing":
      return `Run \`${installHint()}\` to download the engine and models.`;
    case "mute":
      return `Engine at ${path} is ${NOT_FUNCTIONAL_STATE}`;
    case "unusable":
      return `Engine at ${path} is ${CORRUPT_STATE}`;
    case "protocol":
      return health.detail;
    default:
      return null;
  }
}

function logEngineCapabilities(caps: EngineCapabilities | null): void {
  if (caps) {
    log.info(formatStatusLine("Backend", caps.backend, true));
    log.info(formatStatusLine("Protocol", `v${caps.protocolVersion}`, true));
    log.info(formatStatusLine("Features", caps.features.join(", "), true));
    const gigaam = caps.asr?.models.find((m) => m.name === "gigaam");
    if (gigaam) log.info(formatStatusLine("GigaAM", "installed", gigaam.state === "installed", "not installed (`kesha install --gigaam`)"));
  } else {
    log.info(formatStatusLine("Capabilities", null, false, "probe failed"));
  }
}

function logInstalledVoices(voices: string[]): void {
  if (voices.length === 0) return;
  log.info("TTS voices:");
  for (const v of voices) {
    log.info(`  ${v}`);
  }
  log.info("");
}

export function renderStatus(report: StatusReport): void {
  const { installed, path, capabilities } = report.engine;

  log.info("Engine:");
  log.info(formatStatusLine("Binary", installed ? path : null, installed));

  if (installed) {
    logEngineCapabilities(capabilities);
  }
  log.info("");

  log.info(formatStatusLine("Runtime", `Bun ${report.runtime.bun}`, true));
  log.info(formatStatusLine("Platform", `${report.runtime.platform} ${report.runtime.arch}`, true));
  if (report.modelMirror) {
    log.info(formatStatusLine("Mirror", report.modelMirror, true));
  }
  for (const [label, entry] of Object.entries(report.paths)) {
    if (entry.source !== "default") log.info(formatStatusLine(pathLabel(label), `${entry.path} (${entry.source})`, true));
  }
  log.info("");

  if (installed) {
    logInstalledVoices(report.voices);
    if (report.disk) showDiskUsage(report.disk);
  }

  if (report.hint) {
    log.warn(report.hint);
  }
}

function pathLabel(key: string): string {
  switch (key) {
    case "cache":
      return "Cache";
    case "logs":
      return "Logs";
    case "stats":
      return "Stats DB";
    default:
      return "MCP audio";
  }
}

function logDiskRows(rows: StatusDiskComponent[], total: number, componentTotal: number): void {
  const labelWidth = Math.max(...rows.map((r) => r.label.length), "Total".length);
  for (const r of rows) {
    const pad = " ".repeat(labelWidth - r.label.length + 2);
    log.info(`  ${r.label}:${pad}${humanBytes(r.sizeBytes)}`);
  }
  const totalPad = " ".repeat(labelWidth - "Total".length + 2);
  log.info(`  ${pc.bold("Total")}:${totalPad}${pc.bold(humanBytes(total))}`);
  if (total > componentTotal) {
    const other = total - componentTotal;
    log.info(pc.dim(`  (includes ${humanBytes(other)} of other cache files)`));
  }
}

function logExternalRoots(disk: StatusDiskUsage): void {
  if (disk.externalRoots.length === 0) return;
  log.info("");
  log.info("FluidAudio caches outside the Kesha cache:");
  for (const root of disk.externalRoots) {
    log.info(`  ${root.path}: ${humanBytes(root.sizeBytes)}`);
    for (const s of root.subsystems) {
      log.info(`    ${s.label}: ${humanBytes(s.sizeBytes)}`);
    }
    if (root.otherBytes > 0) {
      log.info(pc.dim(`    ${humanBytes(root.otherBytes)} not attributed to any subsystem above`));
    }
  }
  log.info(`  ${pc.bold("Grand total")}: ${pc.bold(humanBytes(disk.grandTotalBytes))}`);
}

function collectDiskUsage(binPath: string, backend?: string, homeDir?: string): StatusDiskUsage {
  const cache = keshaCacheDir();
  const components: StatusDiskComponent[] = cacheComponents(cache, binPath, isCoremlBackend(backend))
    .filter((c) => c.sizeBytes > 0)
    .map((c) => ({ label: c.label, sizeBytes: c.sizeBytes }));
  const totalBytes = cacheTotalBytes(cache, binPath);
  const externalRoots = fluidExternalRoots({ homeDir, cacheRoot: cache });
  const externalTotalBytes = fluidExternalTotalBytes(externalRoots);

  return {
    cachePath: cache,
    components,
    componentTotalBytes: components.reduce((n, c) => n + c.sizeBytes, 0),
    totalBytes,
    externalRoots,
    externalTotalBytes,
    grandTotalBytes: totalBytes + externalTotalBytes,
    staleSortformerBytes: staleSortformerBytes({ homeDir, cacheRoot: cache }),
    unusedAsrEncoder: isCoremlBackend(backend) && loadsEncoderV2(binPath) ? unusedAsrEncoder(homeDir, cache) : null,
  };
}

/** An engine with no version marker may predate v2.10 and still load the 6-bit encoder. */
function loadsEncoderV2(binPath: string): boolean {
  const version = readInstalledEngineVersion(binPath);
  return version !== null && fluidAsrRequiredFor(version) === FLUID_ASR_REQUIRED;
}

function showDiskUsage(disk: StatusDiskUsage): void {
  if (disk.components.length === 0 && disk.externalRoots.length === 0) return;

  log.info(`Disk usage (${disk.cachePath}):`);
  logDiskRows(disk.components, disk.totalBytes, disk.componentTotalBytes);
  logExternalRoots(disk);
  if (disk.staleSortformerBytes > 0) log.info(staleSortformerHint(disk.staleSortformerBytes));
  if (disk.unusedAsrEncoder) {
    log.info(
      `  Unused 6-bit ASR encoder: ${humanBytes(disk.unusedAsrEncoder.sizeBytes)}; the engine loads Encoder_v2.mlmodelc, so delete ${disk.unusedAsrEncoder.path}`,
    );
  }
  log.info("");
  log.info(pc.dim("  To remove everything Kesha installed and wrote: `kesha uninstall`; `kesha install` downloads it again."));
  log.info("");
}

/** `kesha status --check` (#1473): throws E_MODEL_MISSING when the engine or the ASR model is not installed. */
export async function assertReady(timeoutMs = ENGINE_PROBE_TIMEOUT_MS): Promise<void> {
  const binPath = getEngineBinPath();
  if (!isEngineInstalled()) throw notInstalled(`engine not installed: ${binPath}`);
  const signal = AbortSignal.timeout(timeoutMs);
  let backend: string;
  let features: string[];
  try {
    ({ backend, features } = await getDescribe({ signal }));
  } catch (err) {
    if (!signal.aborted || !(err instanceof KeshaError) || err.code !== "E_INTERRUPTED") throw err;
    throw new KeshaError("E_ENGINE_PROTOCOL", `kesha-engine at ${binPath} did not answer \`describe\` within ${timeoutMs / 1000}s`, {
      hint: replaceEngineHint(),
    });
  }
  const states = await engineModelStates(features, timeoutMs);
  if (states) {
    if (states.asr !== true) throw notInstalled(`ASR model not installed, as ${binPath} reports it`);
    return;
  }
  if (isCoremlBackend(backend)) {
    const asrPath = fluidAsrCachePath(undefined, undefined, OLDER_ENGINE_FLUID_ASR_REQUIRED);
    if (!fluidAsrCacheReady(asrPath, OLDER_ENGINE_FLUID_ASR_REQUIRED)) throw notInstalled(`ASR model not installed: ${asrPath}`);
    return;
  }
  const cache = keshaCacheDir();
  const missing = OLDER_ENGINE_ASR_FILES.find((file) => !filesCached(cache, [file]));
  if (missing) throw notInstalled(`ASR model not installed: ${join(cache, missing.relPath)}`);
}

function notInstalled(message: string): KeshaError {
  return new KeshaError("E_MODEL_MISSING", message, { hint: `run \`${installHint()}\`` });
}

/** Returns the effective `KESHA_MODEL_MIRROR` URL (#121), trimmed; null when unset. Mirrors `model_mirror()` in `rust/src/models/download.rs`. */
export function activeModelMirror(): string | null {
  const raw = process.env.KESHA_MODEL_MIRROR ?? "";
  const trimmed = raw.trim().replace(/\/+$/, "");
  return trimmed.length > 0 ? trimmed : null;
}
