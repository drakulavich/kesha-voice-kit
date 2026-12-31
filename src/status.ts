import { isEngineInstalled, getEngineBinPath, getDescribe, engineModelStates, ENGINE_PROBE_TIMEOUT_MS, type EngineCapabilities } from "./engine";
import { KeshaError, replaceEngineHint } from "./engine/events";
import { CORRUPT_STATE, engineFunctionalHealth, NOT_FUNCTIONAL_STATE, type EngineFunctionalHealth } from "./engine-health";
import { cacheComponents, cacheTotalBytes } from "./cache-layout";
import { engineMacosCacheRoots } from "./engine-macos-cache";
import { humanBytes } from "./format";
import { installHint } from "./install-hint";
import { color, log } from "./log";
import { packageVersion } from "./package-info";
import { keshaCacheDir } from "./paths";
import { isCoremlBackend, unusedAsrEncoder } from "./fluid-asr-cache";
import { fluidExternalRoots, fluidExternalTotalBytes, type FluidExternalRoot } from "./fluid-roots";
import { resolveStatePaths, type StatePath } from "./state-paths";
import { installedVoiceIds } from "./voice-inventory";

/** Where this process writes, each with the rule that decided it (openspec `state-directories`). */
export type StatusPaths = {
  cache: StatePath;
  logs: StatePath;
  stats: StatePath;
  mcpAudio: StatePath;
};

export function collectStatusPaths(): StatusPaths {
  const p = resolveStatePaths();
  return { cache: p.cacheDir, logs: p.logDir, stats: p.statsDbPath, mcpAudio: p.mcpAudioDir };
}

export function formatStatusLine(label: string, path: string | null, installed: boolean, missingLabel = "not installed"): string {
  const status = installed ? color().green("✓") : color().red("✗");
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
  log.info(`  ${color().bold("Total")}:${totalPad}${color().bold(humanBytes(total))}`);
  if (total > componentTotal) {
    const other = total - componentTotal;
    log.info(color().dim(`  (includes ${humanBytes(other)} of other cache files)`));
  }
}

function logExternalRoots(disk: StatusDiskUsage): void {
  if (disk.externalRoots.length === 0) return;
  log.info("");
  log.info("Caches outside the Kesha cache:");
  for (const root of disk.externalRoots) {
    log.info(`  ${root.path}: ${humanBytes(root.sizeBytes)}`);
    for (const s of root.subsystems) {
      log.info(`    ${s.label}: ${humanBytes(s.sizeBytes)}`);
    }
    if (root.otherBytes > 0) {
      log.info(color().dim(`    ${humanBytes(root.otherBytes)} not attributed to any subsystem above`));
    }
  }
  log.info(`  ${color().bold("Grand total")}: ${color().bold(humanBytes(disk.grandTotalBytes))}`);
}

function collectDiskUsage(binPath: string, backend?: string, homeDir?: string): StatusDiskUsage {
  const cache = keshaCacheDir();
  const components: StatusDiskComponent[] = cacheComponents(cache, binPath, isCoremlBackend(backend))
    .filter((c) => c.sizeBytes > 0)
    .map((c) => ({ label: c.label, sizeBytes: c.sizeBytes }));
  const totalBytes = cacheTotalBytes(cache, binPath);
  const externalRoots = [...fluidExternalRoots({ homeDir, cacheRoot: cache }), ...engineMacosCacheRoots(cache, homeDir)];
  const externalTotalBytes = fluidExternalTotalBytes(externalRoots);

  return {
    cachePath: cache,
    components,
    componentTotalBytes: components.reduce((n, c) => n + c.sizeBytes, 0),
    totalBytes,
    externalRoots,
    externalTotalBytes,
    grandTotalBytes: totalBytes + externalTotalBytes,
    unusedAsrEncoder: isCoremlBackend(backend) ? unusedAsrEncoder(homeDir, cache) : null,
  };
}

function showDiskUsage(disk: StatusDiskUsage): void {
  if (disk.components.length === 0 && disk.externalRoots.length === 0) return;

  log.info(`Disk usage (${disk.cachePath}):`);
  logDiskRows(disk.components, disk.totalBytes, disk.componentTotalBytes);
  logExternalRoots(disk);
  if (disk.unusedAsrEncoder) {
    log.info(
      `  Unused 6-bit ASR encoder: ${humanBytes(disk.unusedAsrEncoder.sizeBytes)}; the engine loads Encoder_v2.mlmodelc, so delete ${disk.unusedAsrEncoder.path}`,
    );
  }
  log.info("");
  log.info(color().dim("  To remove everything Kesha installed and wrote: `kesha uninstall`; `kesha install` downloads it again."));
  log.info("");
}

/** `kesha status --check` (#1473): throws E_MODEL_MISSING when the engine or the ASR model is not installed. */
export async function assertReady(timeoutMs = ENGINE_PROBE_TIMEOUT_MS): Promise<void> {
  const binPath = getEngineBinPath();
  if (!isEngineInstalled()) throw notInstalled(`engine not installed: ${binPath}`);
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    await getDescribe({ signal });
  } catch (err) {
    if (!signal.aborted || !(err instanceof KeshaError) || err.code !== "E_INTERRUPTED") throw err;
    throw new KeshaError("E_ENGINE_PROTOCOL", `kesha-engine at ${binPath} did not answer \`describe\` within ${timeoutMs / 1000}s`, {
      hint: replaceEngineHint(),
    });
  }
  const states = await engineModelStates(timeoutMs);
  if (states.asr !== true) throw notInstalled(`ASR model not installed, as ${binPath} reports it`);
}

function notInstalled(message: string): KeshaError {
  return new KeshaError("E_MODEL_MISSING", message, { hint: `run \`${installHint()}\`` });
}

/** The same rule as `without_credentials` in `rust/src/models/download.rs`: an `@` past the host may end a password, so such a URL is not shown. */
export function withoutCredentials(url: string): string {
  const [, scheme, authority, path, rest] = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]+)([^?#]*)(.*)$/is.exec(url) ?? [];
  if (!authority || !URL.canParse(url) || `${path}${rest}`.includes("@")) return "<unclear URL, not shown>";
  return `${scheme}${authority.slice(authority.lastIndexOf("@") + 1)}${path}`.replace(/\/+$/, "");
}

/** The `KESHA_MODEL_MIRROR` URL (#121) as it may be shown; null when unset. */
export function activeModelMirror(): string | null {
  const mirror = process.env.KESHA_MODEL_MIRROR?.trim().replace(/\/+$/, "");
  return mirror ? withoutCredentials(mirror) : null;
}
