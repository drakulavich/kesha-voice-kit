import { existsSync } from "node:fs";
import { cacheComponents, cacheTotalBytes, KOKORO_ONNX_UNUSED_NOTE } from "./cache-layout";
import { errorMessage } from "./error-utils";
import { KeshaError } from "./engine/events";
import { log } from "./log";
import { humanBytes } from "./format";
import { dirname, join } from "node:path";
import { engineModelStates, getEngineBinPath, isEngineInstalled, type EngineCapabilities, type ModelStates } from "./engine";
import { CORRUPT_STATE, engineFunctionalHealth, NOT_FUNCTIONAL_STATE, probeExecutable } from "./engine-health";
import { MIN_ENGINE_VERSION, predatesMinimumEngine, readInstalledEngineVersion } from "./engine-version-marker";
import { keshaCacheDir } from "./paths";
import { installedVoiceIds } from "./voice-inventory";
import { engineVersion, packageName, packageVersion } from "./package-info";
import { getStatsStatus, type StatsStatus } from "./stats";
import { kokoroAneComponents, kokoroTtsLanguages } from "./kokoro-ane";
import { isCoremlBackend } from "./fluid-asr-cache";
import { isDarwinArm64 } from "./engine-targets";
import { fluidExternalRoots, fluidExternalTotalBytes, staleSortformerBytes, staleSortformerHint, type FluidExternalRoot } from "./fluid-roots";
import { diagnosticHomeDir, dirSizeBytes } from "./diagnostic-paths";
import { collectStatusPaths, type StatusPaths } from "./status";
import { getDiagnosticLogStatus, resolveDiagnosticLogDir, type DiagnosticLogStatus } from "./diagnostic-log";
import modelPlan from "../model-plan.json" with { type: "json" };

const KNOWN_ENV_KEYS = [
  "KESHA_HOME",
  "KESHA_ENGINE_BIN",
  "KESHA_CACHE_DIR",
  "KESHA_MODEL_MIRROR",
  "KESHA_STATS_DB",
  "KESHA_LOG_DIR",
  "KESHA_DEBUG",
  "KESHA_KOKORO_COMPUTE_UNITS",
  "KESHA_DIARIZE_COMPUTE_UNITS",
  "KESHA_DIARIZE_TIMEOUT_SECS",
  "KESHA_DIARIZE_LOAD_TIMEOUT_SECS",
  "KESHA_INSTALL_LOCK_WAIT_SECS",
] as const;

interface DoctorOptions {
  redact?: boolean;
  /** Every legacy FluidAudio root is home-relative; injecting the home makes the report testable (#688). */
  homeDir?: string;
}

interface PathSummary {
  path: string;
  exists: boolean;
  sizeBytes: number;
}

interface CacheComponent extends PathSummary {
  label: string;
  note?: string;
}

interface OptionalComponent extends PathSummary {
  name: string;
  note?: string;
  /** Binaries only: whether the file actually executes. Absent for model directories. */
  runnable?: boolean;
  /** Staged asset sets only: required entries that are not on disk (#831). */
  missing?: string[];
  /** The `kesha install` flag that restores a missing entry; `--tts` when absent. */
  installFlag?: string;
  /** Staged asset sets only: Kokoro languages with a voice pack under this path (T2-7). */
  languagesStaged?: string[];
}

/** What the synthesis path can actually speak with, which no other section of the report states (T2-7). */
interface DoctorTts {
  voices: string[];
  languagesStaged: string[];
  languagesMissing: string[];
}

type DoctorDiagnosticLogStatus = DiagnosticLogStatus & { error?: string };

/**
 * How the Recorded Engine version relates to the Pinned Engine version. `differs-from-pin`
 * is a supported state (`kesha install --engine-version`), not a fault — `unrecorded` is
 * separate so a missing marker is never reported as a difference.
 */
export type EngineVersionState = "matches-pin" | "differs-from-pin" | "unsupported" | "unrecorded";

export function engineVersionState(versionMarker: string | null, pinnedVersion: string): EngineVersionState {
  if (versionMarker === null) return "unrecorded";
  if (predatesMinimumEngine(versionMarker)) return "unsupported";
  return versionMarker === pinnedVersion ? "matches-pin" : "differs-from-pin";
}

export interface DoctorReport {
  generatedAt: string;
  redacted: boolean;
  package: {
    name: string;
    version: string;
  };
  runtime: {
    bunVersion: string;
    platform: string;
    arch: string;
  };
  engine: {
    path: string;
    installed: boolean;
    versionMarker: string | null;
    pinnedVersion: string;
    versionState: EngineVersionState;
    /** False when the binary is present but the OS refuses to run it (#770). */
    runnable: boolean;
    capabilities: EngineCapabilities | null;
    probeError: string | null;
  };
  cache: {
    path: string;
    exists: boolean;
    /** The Kesha cache plus an engine installed outside it. */
    totalBytes: number;
    components: CacheComponent[];
    externalRoots: FluidExternalRoot[];
    externalTotalBytes: number;
    /** Everything Kesha put on disk, wherever it landed. */
    grandTotalBytes: number;
    staleSortformerBytes: number;
  };
  optionalComponents: OptionalComponent[];
  tts: DoctorTts;
  stats: StatsStatus | (Partial<StatsStatus> & { error: string });
  diagnosticLogs: DoctorDiagnosticLogStatus;
  env: Record<string, string | null>;
  paths: StatusPaths;
}

const COHERE_DIR = "models/cohere-transcribe-2.0-nano";
const GIGAAM_DIR = "models/gigaam-multilingual-v2";

/** What doctor names for a component the Engine reports not installed (#1677): a label, so an upstream file rename changes nothing here. */
const ENGINE_LABELS: Record<string, string> = {
  vad: "Silero VAD model",
  kokoroGraph: "Kokoro ONNX graph",
  gigaedgeRu: "GigaEdge RU model",
  diarize: "Sortformer diarization model",
  cohere: "Cohere model",
  gigaam: "GigaAM model",
};

/** The Engine's verdict on a component that is on disk; `fallback` when its answer names no such key. */
function engineMissing(
  states: ModelStates | null,
  key: string,
  path: string,
  installFlag?: string,
  fallback: Pick<OptionalComponent, "missing" | "installFlag"> = {},
): Pick<OptionalComponent, "missing" | "installFlag"> {
  const state = states?.[key];
  if (typeof state !== "boolean") return fallback;
  if (state || !existsSync(path)) return {};
  return { missing: [ENGINE_LABELS[key]!], ...(installFlag ? { installFlag } : {}) };
}

/** The plan's files absent under `dir`, the set `kesha install --cohere` or `--gigaam` stages and the Engine requires whole. */
function missingPlanFiles(cache: string, dir: string, files: { relPath: string }[]): { missing?: string[] } {
  if (!existsSync(join(cache, dir))) return {};
  const missing = files.filter((f) => !existsSync(join(cache, f.relPath))).map((f) => f.relPath.slice(dir.length + 1));
  return missing.length > 0 ? { missing } : {};
}

function pathSummary(path: string): PathSummary {
  return {
    path,
    exists: existsSync(path),
    sizeBytes: dirSizeBytes(path),
  };
}

function isSecretKey(key: string): boolean {
  const secretParts = ["TOKEN", "KEY", "SECRET", "PASSWORD", "CREDENTIAL", "AUTH"];
  return key.split(/[^a-z0-9]+/i).some((part) => secretParts.includes(part.toUpperCase()));
}

function redactUrl(value: string): string | null {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/$/, value.endsWith("/") ? "/" : "");
  } catch {
    return null;
  }
}

function redactHomePaths(value: string, homeDir: string): string | null {
  const normalizedValue = value.replaceAll("\\", "/").replace(/\/+$/, "");
  const normalizedHome = homeDir.replaceAll("\\", "/").replace(/\/+$/, "");
  const compareValue = process.platform === "win32" ? normalizedValue.toLowerCase() : normalizedValue;
  const compareHome = process.platform === "win32" ? normalizedHome.toLowerCase() : normalizedHome;

  if (compareValue === compareHome) return "~";
  if (compareValue.startsWith(`${compareHome}/`)) {
    return `~${normalizedValue.slice(normalizedHome.length)}`;
  }
  const escapedHome = normalizedHome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const homePattern = new RegExp(`${escapedHome}(?=$|/)`, process.platform === "win32" ? "gi" : "g");
  const redacted = normalizedValue.replace(homePattern, (_match, offset: number) => {
    const previous = normalizedValue[offset - 1];
    return previous && !/[\s"'(:=]/.test(previous) ? "/~" : "~";
  });
  return redacted === normalizedValue ? null : redacted;
}

export function redactDiagnosticValue(key: string, value: string | null, homeDir = diagnosticHomeDir()): string | null {
  if (value === null) return null;
  if (isSecretKey(key)) return "[REDACTED]";

  const url = redactUrl(value);
  if (url) {
    const redactedUrlPaths = homeDir ? redactHomePaths(url, homeDir) : null;
    return redactedUrlPaths ?? url;
  }

  if (homeDir) {
    const redactedHomePaths = redactHomePaths(value, homeDir);
    if (redactedHomePaths !== null) return redactedHomePaths;
  }
  return value;
}

function redactPath(path: string, redact: boolean): string {
  return redact ? (redactDiagnosticValue("path", path) ?? path) : path;
}

function redactString(key: string, value: string | null, redact: boolean): string | null {
  return redact ? redactDiagnosticValue(key, value) : value;
}

function redactComponent<T extends PathSummary>(component: T, redact: boolean): T {
  if (!redact) return component;
  return { ...component, path: redactPath(component.path, true) };
}

async function collectEngine(redact: boolean): Promise<DoctorReport["engine"]> {
  const binPath = getEngineBinPath();
  const installed = isEngineInstalled();
  let capabilities: EngineCapabilities | null = null;
  let probeError: string | null = null;
  // A truncated download exists and the #796 stub even runs, so neither `installed` nor a
  // clean spawn says the engine works — only its own account of itself does (#801).
  const health = installed ? await engineFunctionalHealth() : ({ status: "missing" } as const);

  if (health.status === "unusable") {
    probeError = `binary is present but does not run (${health.detail}); re-run \`kesha install\``;
  } else if (health.status === "mute") {
    probeError = `${health.detail}; re-run \`kesha install\``;
  } else if (health.status === "protocol") {
    probeError = health.detail;
  } else if (health.status === "ok") {
    capabilities = health.capabilities;
  }

  const versionMarker = readInstalledEngineVersion(binPath);

  return {
    path: redactPath(binPath, redact),
    installed,
    versionMarker: redactString("versionMarker", versionMarker, redact),
    pinnedVersion: engineVersion,
    versionState: engineVersionState(versionMarker, engineVersion),
    runnable: health.status !== "missing" && health.status !== "unusable",
    capabilities,
    probeError: redactString("probeError", probeError, redact),
  };
}

function redactExternalRoot(root: FluidExternalRoot, redact: boolean): FluidExternalRoot {
  if (!redact) return root;
  return {
    ...root,
    path: redactPath(root.path, true),
    subsystems: root.subsystems.map((s) => ({ ...s, path: redactPath(s.path, true) })),
  };
}

function collectCache(redact: boolean, backend?: string, homeDir?: string): DoctorReport["cache"] {
  const cache = keshaCacheDir();
  const binPath = getEngineBinPath();
  const components: CacheComponent[] = cacheComponents(cache, binPath, isCoremlBackend(backend));
  const totalBytes = cacheTotalBytes(cache, binPath);
  const externalRoots = fluidExternalRoots({ homeDir, cacheRoot: cache });
  const externalTotalBytes = fluidExternalTotalBytes(externalRoots);

  return {
    path: redactPath(cache, redact),
    exists: existsSync(cache),
    totalBytes,
    components: components.map((component) => redactComponent(component, redact)),
    externalRoots: externalRoots.map((root) => redactExternalRoot(root, redact)),
    externalTotalBytes,
    grandTotalBytes: totalBytes + externalTotalBytes,
    staleSortformerBytes: staleSortformerBytes({ homeDir, cacheRoot: cache }),
  };
}

const SIDECAR_COMPONENTS = [
  { name: "AVSpeech sidecar", note: "macOS voices", file: "say-avspeech" },
  { name: "Text language sidecar", note: "darwin text language fast path", file: "kesha-textlang" },
];

/** Reporting a truncated sidecar as "installed" is a false clean — spawn it instead (#770). */
async function sidecarComponent(spec: (typeof SIDECAR_COMPONENTS)[number], sidecarDir: string): Promise<OptionalComponent> {
  const summary = pathSummary(join(sidecarDir, spec.file));
  const base = { name: spec.name, note: spec.note, ...summary };
  if (!summary.exists) return base;
  const health = await probeExecutable(summary.path);
  return { ...base, runnable: health.status === "ok" };
}

async function collectOptionalComponents(redact: boolean, states: ModelStates | null, backend?: string, homeDir?: string): Promise<OptionalComponent[]> {
  const cache = keshaCacheDir();
  const sidecarDir = dirname(getEngineBinPath());
  const fromEngine = (key: string, dir: string, installFlag?: string, fallback?: Pick<OptionalComponent, "missing" | "installFlag">) =>
    engineMissing(states, key, join(cache, dir), installFlag, fallback);
  const gigaamLacksVad = existsSync(join(cache, GIGAAM_DIR)) && modelPlan.vad.some((f) => !existsSync(join(cache, f.relPath)));
  const gigaamMissing = [
    fromEngine("gigaam", GIGAAM_DIR, "--gigaam", missingPlanFiles(cache, GIGAAM_DIR, isCoremlBackend(backend) ? modelPlan.gigaamCoreml : modelPlan.gigaam)),
    fromEngine("vad", GIGAAM_DIR, undefined, gigaamLacksVad ? { missing: [ENGINE_LABELS.vad!] } : {}),
  ].flatMap((found) => found.missing ?? []);
  const components: OptionalComponent[] = [
    {
      name: "VAD (Silero)",
      note: "enabled with `kesha install --vad`",
      ...pathSummary(join(cache, "models/silero-vad")),
      ...fromEngine("vad", "models/silero-vad", "--vad"),
    },
    {
      name: "TTS (Kokoro)",
      note: isDarwinArm64() ? KOKORO_ONNX_UNUSED_NOTE : "enabled with `kesha install --tts`",
      ...pathSummary(join(cache, "models/kokoro-82m")),
      ...fromEngine("kokoroGraph", "models/kokoro-82m"),
    },
    {
      name: "TTS (GigaEdge)",
      note: "enabled with `kesha install --tts ru`",
      ...pathSummary(join(cache, "models/gigaedge-ru")),
      ...fromEngine("gigaedgeRu", "models/gigaedge-ru", "--tts ru"),
    },
    ...kokoroAneComponents({ homeDir, cacheRoot: cache }, states).map((c) => ({
      name: c.label,
      note: c.note,
      path: c.path,
      exists: c.exists,
      sizeBytes: c.sizeBytes,
      missing: c.missing,
      languagesStaged: c.languagesStaged,
    })),
    {
      // Diarization (#199) and Kokoro (#207) run in-engine now (native
      // fluidaudio-rs) — no Swift sidecar binaries. The Sortformer model is
      // the only installable diarization artifact; Kokoro is covered by the
      // "TTS (Kokoro)" entry above.
      name: "Diarization (Sortformer)",
      note: "enabled with `kesha install --diarize` (darwin-arm64); runs in-engine",
      ...pathSummary(join(cache, "models/diarize")),
      ...fromEngine("diarize", "models/diarize", "--diarize"),
    },
    {
      name: "ASR (Cohere Transcribe)",
      note: "enabled with `kesha install --cohere` (darwin-arm64); runs in-engine",
      ...pathSummary(join(cache, COHERE_DIR)),
      installFlag: "--cohere",
      ...fromEngine("cohere", COHERE_DIR, "--cohere", missingPlanFiles(cache, COHERE_DIR, modelPlan.cohere)),
    },
    {
      name: "ASR (GigaAM)",
      note: "enabled with `kesha install --gigaam` (Linux, Windows, darwin-arm64); runs in-engine",
      ...pathSummary(join(cache, GIGAAM_DIR)),
      installFlag: "--gigaam",
      ...(gigaamMissing.length > 0 ? { missing: gigaamMissing } : {}),
    },
    ...(await Promise.all(SIDECAR_COMPONENTS.map((spec) => sidecarComponent(spec, sidecarDir)))),
  ];
  return components.map((component) => redactComponent(component, redact));
}

async function collectTts(states: ModelStates | null, homeDir?: string): Promise<DoctorTts> {
  const languages = kokoroTtsLanguages({ homeDir, cacheRoot: keshaCacheDir() }, states);
  return {
    voices: await installedVoiceIds(),
    languagesStaged: languages.staged,
    languagesMissing: languages.missing,
  };
}

function collectStats(redact: boolean): DoctorReport["stats"] {
  try {
    const status = getStatsStatus();
    return redact ? { ...status, dbPath: redactPath(status.dbPath, true) } : status;
  } catch (err) {
    return {
      error: redactString("statsError", errorMessage(err), redact) ?? "unknown",
    };
  }
}

function collectDiagnosticLogs(redact: boolean): DoctorReport["diagnosticLogs"] {
  try {
    const status = getDiagnosticLogStatus();
    return redact
      ? {
          ...status,
          dir: redactPath(status.dir, true),
          activePath: redactPath(status.activePath, true),
          statePath: redactPath(status.statePath, true),
        }
      : status;
  } catch (err) {
    const dir = resolveDiagnosticLogDir();
    const activePath = join(dir, "kesha.ndjson");
    const statePath = join(dir, "diagnostic-logs.json");
    return {
      dir: redactPath(dir, redact),
      activePath: redactPath(activePath, redact),
      statePath: redactPath(statePath, redact),
      exists: false,
      activeSizeBytes: 0,
      rotatedFiles: [],
      totalSizeBytes: 0,
      mode: "retain-on-failure",
      maxBytes: 10_000_000,
      retain: 5,
      error: redactString("diagnosticLogsError", errorMessage(err), redact) ?? "unknown",
    };
  }
}

function collectEnv(redact: boolean): DoctorReport["env"] {
  const env: Record<string, string | null> = {};
  for (const key of KNOWN_ENV_KEYS) {
    env[key] = redactString(key, process.env[key] ?? null, redact);
  }
  return env;
}

/** A diagnostic still reports on an Engine that advertises `models` and fails it: with the CLI's own checks, saying so. */
function modelsFailed(err: unknown, redact: boolean): null {
  const [code, message] = err instanceof KeshaError ? [err.code, err.message] : ["E_INTERNAL", errorMessage(err)];
  log.warn(
    `\`kesha-engine models --json\` failed (${code}): ${redactString("modelsError", message, redact)}; model state below comes from the CLI's own file checks`,
  );
  return null;
}

export async function collectDoctorReport(options: DoctorOptions = {}): Promise<DoctorReport> {
  const redact = options.redact === true;
  const engine = await collectEngine(redact);
  const states = engine.capabilities ? await engineModelStates(engine.capabilities.features).catch((err: unknown) => modelsFailed(err, redact)) : null;
  return {
    generatedAt: new Date().toISOString(),
    redacted: redact,
    package: { name: packageName, version: packageVersion },
    runtime: {
      bunVersion: Bun.version,
      platform: process.platform,
      arch: process.arch,
    },
    engine,
    cache: collectCache(redact, engine.capabilities?.backend, options.homeDir),
    optionalComponents: await collectOptionalComponents(redact, states, engine.capabilities?.backend, options.homeDir),
    tts: await collectTts(states, options.homeDir),
    stats: collectStats(redact),
    diagnosticLogs: collectDiagnosticLogs(redact),
    env: collectEnv(redact),
    paths: collectPaths(redact),
  };
}

function collectPaths(redact: boolean): StatusPaths {
  const paths = collectStatusPaths();
  const entry = (p: StatusPaths[keyof StatusPaths]) => ({ ...p, path: redactPath(p.path, redact) });
  return {
    cache: entry(paths.cache),
    logs: entry(paths.logs),
    stats: entry(paths.stats),
    mcpAudio: entry(paths.mcpAudio),
  };
}

function formatPathsSection(paths: StatusPaths): string[] {
  const row = (label: string, p: StatusPaths[keyof StatusPaths]) => `  ${label}: ${p.path}${p.source === "default" ? "" : ` (${p.source})`}`;
  return ["", "Paths:", row("Cache", paths.cache), row("Logs", paths.logs), row("Stats DB", paths.stats), row("MCP audio", paths.mcpAudio)];
}

function formatComponentState(component: OptionalComponent): string {
  if (!component.exists) return "missing";
  if (component.runnable === false) return CORRUPT_STATE;
  if (component.missing?.length) {
    return `incomplete - missing ${component.missing.join(", ")}; re-run \`kesha install ${component.installFlag ?? "--tts"}\``;
  }
  return "installed";
}

function formatEngineBinaryState(engine: DoctorReport["engine"]): string {
  if (!engine.installed) return "missing";
  if (!engine.runnable) return CORRUPT_STATE;
  return engine.capabilities ? "installed" : NOT_FUNCTIONAL_STATE;
}

function formatVersionState(engine: DoctorReport["engine"]): string {
  switch (engine.versionState) {
    case "differs-from-pin":
      return (
        `installed v${engine.versionMarker} differs from the pinned v${engine.pinnedVersion} — ` +
        "supported; `kesha install` without --engine-version restores the pin"
      );
    case "unsupported":
      return `installed v${engine.versionMarker} is older than v${MIN_ENGINE_VERSION}, the oldest engine this CLI supports; run \`kesha install\``;
    case "unrecorded":
      return engine.installed ? "no recorded version beside the binary; `kesha install` records one" : "no engine installed";
    default:
      return "matches the pin";
  }
}

function formatCapabilities(engine: DoctorReport["engine"]): string {
  if (!engine.capabilities) return engine.probeError ?? "not available";
  const { backend, protocolVersion, features } = engine.capabilities;
  return `${backend}, protocol v${protocolVersion}, ${features.join(", ")}`;
}

function formatCacheSection(cache: DoctorReport["cache"]): string[] {
  const header = `Cache: ${cache.path} (${cache.exists ? humanBytes(cache.totalBytes) : "missing"})`;
  const rows = cache.components.map((c) => `  ${c.label}: ${c.exists ? humanBytes(c.sizeBytes) : "missing"}${c.note ? ` - ${c.note}` : ""}`);
  const stale = cache.staleSortformerBytes > 0 ? [staleSortformerHint(cache.staleSortformerBytes)] : [];
  return [header, ...rows, ...formatExternalRootsSection(cache), ...stale];
}

/** Roots FluidAudio keeps for itself. Named with full paths because there is no `kesha uninstall`. */
function formatExternalRootsSection(cache: DoctorReport["cache"]): string[] {
  if (cache.externalRoots.length === 0) return [];
  const lines = ["", "FluidAudio caches outside the Kesha cache:"];
  for (const root of cache.externalRoots) {
    lines.push(`  ${root.path}: ${humanBytes(root.sizeBytes)}`);
    for (const s of root.subsystems) {
      lines.push(`    ${s.label}: ${humanBytes(s.sizeBytes)}`);
    }
    if (root.otherBytes > 0) {
      lines.push(`    ${humanBytes(root.otherBytes)} not attributed to any subsystem above`);
    }
  }
  lines.push(`  Grand total: ${humanBytes(cache.grandTotalBytes)}`);
  return lines;
}

function formatOptionalSection(components: DoctorReport["optionalComponents"]): string[] {
  const lines = ["", "Optional components:"];
  for (const c of components) {
    const note = c.note ? ` - ${c.note}` : "";
    lines.push(`  ${c.name}: ${formatComponentState(c)}${note}`);
  }
  return lines;
}

function formatTtsSection(tts: DoctorTts): string[] {
  return [
    "",
    "TTS:",
    `  Voices: ${tts.voices.length === 0 ? "none" : tts.voices.join(", ")}`,
    `  Languages staged: ${tts.languagesStaged.length === 0 ? "none" : tts.languagesStaged.join(", ")}`,
    `  Languages missing a voice pack: ${tts.languagesMissing.length === 0 ? "none" : tts.languagesMissing.join(", ")}`,
  ];
}

function formatStatsSection(stats: DoctorReport["stats"]): string[] {
  const lines = ["", "Stats:"];
  if ("error" in stats) {
    lines.push(`  Error: ${stats.error}`);
  } else {
    lines.push(`  Enabled: ${stats.enabled ? "yes" : "no"}`);
    lines.push(`  Database: ${stats.dbPath}`);
    lines.push(`  Runs: ${stats.runCount}`);
  }
  return lines;
}

function formatDiagnosticLogsSection(logs: DoctorReport["diagnosticLogs"]): string[] {
  const lines = [
    "",
    "Diagnostic logs:",
    `  Mode: ${logs.mode}`,
    `  Path: ${logs.activePath}`,
    `  Size: ${humanBytes(logs.totalSizeBytes)}`,
    `  Rotated files: ${logs.rotatedFiles.length}`,
    `  Rotation: ${humanBytes(logs.maxBytes)}, keep ${logs.retain}`,
  ];
  if (logs.error) lines.push(`  Error: ${logs.error}`);
  return lines;
}

function formatEnvSection(env: DoctorReport["env"]): string[] {
  const lines = ["", "Environment:"];
  for (const [key, value] of Object.entries(env)) {
    lines.push(`  ${key}: ${value ?? "unset"}`);
  }
  return lines;
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines = [
    "Kesha Doctor",
    "",
    "Runtime:",
    `  Package: ${report.package.name} ${report.package.version}`,
    `  Bun: ${report.runtime.bunVersion}`,
    `  Platform: ${report.runtime.platform} ${report.runtime.arch}`,
    "",
    "Engine:",
    `  Binary: ${report.engine.path} (${formatEngineBinaryState(report.engine)})`,
    `  Version marker: ${report.engine.versionMarker ?? "missing"}`,
    `  Pinned version: ${report.engine.pinnedVersion}`,
    `  Version state: ${formatVersionState(report.engine)}`,
    `  Capabilities: ${formatCapabilities(report.engine)}`,
    "",
    ...formatCacheSection(report.cache),
    ...formatOptionalSection(report.optionalComponents),
    ...formatTtsSection(report.tts),
    ...formatStatsSection(report.stats),
    ...formatDiagnosticLogsSection(report.diagnosticLogs),
    ...formatPathsSection(report.paths),
    ...formatEnvSection(report.env),
  ];

  return `${lines.join("\n")}\n`;
}
