import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { isInsideDir } from "./cache-layout";
import { diagnosticHomeDir, dirSizeBytes } from "./diagnostic-paths";
import { fluidAsrCacheReady, legacyFluidAsrCachePath } from "./fluid-asr-cache";
import { keshaCacheDir } from "./paths";

export interface FluidRootsOptions {
  homeDir?: string;
  cacheRoot?: string;
}

/** One FluidAudio subsystem's directory, resolved the way the engine resolves it. */
export interface FluidSubsystem {
  label: string;
  path: string;
  /** True when the bytes are already inside the Kesha cache total. */
  inCache: boolean;
}

interface FluidRootSubsystem {
  label: string;
  path: string;
  sizeBytes: number;
}

/** A FluidAudio tree outside the Kesha cache, and which subsystems the engine still reads from it. */
export interface FluidExternalRoot {
  path: string;
  sizeBytes: number;
  subsystems: FluidRootSubsystem[];
  /** Bytes under the root no resolved subsystem accounts for — FluidAudio's own leftovers. */
  otherBytes: number;
}

/**
 * Mirrors `models/paths.rs::dir_has_entries`. Deliberately weak: a false positive keeps a legacy
 * directory in use, a false negative re-downloads it (#688).
 */
function dirHasEntries(dir: string): boolean {
  try {
    return readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

function legacyKokoroAneDir(homeDir: string): string {
  return join(homeDir, ".cache", "fluidaudio", "Models", "kokoro-82m-coreml");
}

function legacyKokoroG2pDir(homeDir: string): string {
  return join(homeDir, ".cache", "fluidaudio", "Models", "kokoro");
}

/**
 * The Kokoro CoreML bundle root the engine reads. Mirrors
 * `models/paths.rs::fluidaudio_kokoro_location`: any entry at all keeps a legacy tree in use,
 * everything else roots under the Kesha cache (#688).
 */
function kokoroBundleRoot(options: FluidRootsOptions = {}): string {
  const legacy = legacyKokoroAneDir(options.homeDir ?? diagnosticHomeDir());
  return dirHasEntries(legacy) ? legacy : join(options.cacheRoot ?? keshaCacheDir(), "fluidaudio", "kokoro-82m-coreml");
}

/** Mirrors `models/paths.rs::fluidaudio_kokoro_g2p_dir`: `<models root>/kokoro`, beside the ANE bundle. */
export function kokoroG2pDir(options: FluidRootsOptions = {}): string {
  return join(dirname(kokoroBundleRoot(options)), "kokoro");
}

/** Where `models/staging.rs::stage_fluidaudio_kokoro_assets` puts the English ANE chain. */
export function kokoroAneDir(options: FluidRootsOptions = {}): string {
  return join(kokoroBundleRoot(options), "ANE");
}

/** The Mandarin sibling bundle; mirrors `models/paths.rs::fluidaudio_ane_zh_kokoro_dir`. */
export function kokoroAneZhDir(options: FluidRootsOptions = {}): string {
  return join(kokoroBundleRoot(options), "ANE-zh");
}

/**
 * FluidAudio's own VAD copy, distinct from the Silero model Kesha pins under `<cache>/models`.
 * The bridge passes no directory for VAD, so this stays put whatever the models root is —
 * and it is in use, which is why it is named rather than left in a root's residue (#688).
 */
function fluidVadDir(homeDir: string): string {
  return join(homeDir, "Library", "Application Support", "FluidAudio", "Models", "silero-vad");
}

/** Where an engine before v2.13 may have compiled the model of the removed speaker labels. */
function speakerModelCopy(homeDir: string): { label: string; path: string } {
  return {
    label: "Speaker labels, compiled model (not read)",
    path: join(homeDir, "Library", "Application Support", "fluidaudio-rs", "SortformerCompiled"),
  };
}

/** The three trees FluidAudio picks for itself, in the order `status` and `doctor` report them. */
export function fluidLegacyRootPaths(homeDir = diagnosticHomeDir()): string[] {
  return [
    join(homeDir, "Library", "Application Support", "FluidAudio"),
    join(homeDir, ".cache", "fluidaudio"),
    join(homeDir, "Library", "Application Support", "fluidaudio-rs"),
  ];
}

/**
 * Where each FluidAudio subsystem's files are. Mirrors `models/paths.rs::fluidaudio_location` and
 * the per-subsystem probes it is called with — strong for ASR (`fluidaudio_asr_ready_in`),
 * `dir_has_entries` for Kokoro — so a legacy bundle that is still being read
 * is counted where it is, and a relocated one is counted only inside the cache (#688).
 */
export function fluidSubsystemDirs(options: FluidRootsOptions = {}): FluidSubsystem[] {
  const homeDir = options.homeDir ?? diagnosticHomeDir();
  const cacheRoot = options.cacheRoot ?? keshaCacheDir();
  const asrLegacy = legacyFluidAsrCachePath(homeDir);

  return [
    {
      label: "ASR (Parakeet)",
      path: fluidAsrCacheReady(asrLegacy) ? asrLegacy : join(cacheRoot, "fluidaudio", "parakeet-tdt-0.6b-v3"),
    },
    { label: "VAD (Silero, FluidAudio)", path: fluidVadDir(homeDir) },
    { label: "TTS (Kokoro ANE)", path: kokoroBundleRoot({ homeDir, cacheRoot }) },
    { label: "TTS (Kokoro G2P)", path: kokoroG2pDir({ homeDir, cacheRoot }) },
  ].map((subsystem) => ({ ...subsystem, inCache: isInsideDir(subsystem.path, cacheRoot) }));
}

function unreadFluidCopies(homeDir: string, cacheRoot: string): { label: string; path: string }[] {
  const copies = [{ label: "ASR, older Parakeet copy (not read)", path: `${legacyFluidAsrCachePath(homeDir)}-coreml` }, speakerModelCopy(homeDir)];
  const g2p = legacyKokoroG2pDir(homeDir);
  if (kokoroG2pDir({ homeDir, cacheRoot }) !== g2p) copies.push({ label: "TTS, older Kokoro G2P copy (not read)", path: g2p });
  return copies;
}

/** The FluidAudio directories outside the cache that Kesha reads or once read; each subsystem's in-cache side lives under `<cache>/fluidaudio`. */
export function fluidLegacySubsystemDirs(homeDir = diagnosticHomeDir()): { label: string; path: string }[] {
  return [
    { label: "ASR (Parakeet)", path: legacyFluidAsrCachePath(homeDir) },
    { label: "ASR, older Parakeet copy (not read)", path: `${legacyFluidAsrCachePath(homeDir)}-coreml` },
    { label: "VAD (Silero, FluidAudio)", path: fluidVadDir(homeDir) },
    { label: "TTS (Kokoro ANE)", path: legacyKokoroAneDir(homeDir) },
    { label: "TTS (Kokoro G2P)", path: legacyKokoroG2pDir(homeDir) },
    speakerModelCopy(homeDir),
  ];
}

/**
 * Every FluidAudio tree holding bytes outside the Kesha cache, with the subsystems still
 * resolved into it. Bytes no subsystem claims stay in `otherBytes` rather than being dropped:
 * they are real disk usage, and naming the root is the only way a user finds them (#688).
 */
export function fluidExternalRoots(options: FluidRootsOptions = {}): FluidExternalRoot[] {
  const homeDir = options.homeDir ?? diagnosticHomeDir();
  const cacheRoot = options.cacheRoot ?? keshaCacheDir();
  const external = fluidSubsystemDirs({ homeDir, cacheRoot }).filter((s) => !s.inCache);

  const roots: FluidExternalRoot[] = [];
  for (const path of fluidLegacyRootPaths(homeDir)) {
    if (isInsideDir(path, cacheRoot)) continue;
    const sizeBytes = dirSizeBytes(path);
    if (sizeBytes === 0) continue;
    const subsystems = [...external, ...unreadFluidCopies(homeDir, cacheRoot)]
      .filter((s) => isInsideDir(s.path, path))
      .map((s) => ({ label: s.label, path: s.path, sizeBytes: dirSizeBytes(s.path) }))
      .filter((s) => s.sizeBytes > 0);
    const accounted = subsystems.reduce((n, s) => n + s.sizeBytes, 0);
    roots.push({ path, sizeBytes, subsystems, otherBytes: Math.max(0, sizeBytes - accounted) });
  }
  return roots;
}

export function fluidExternalTotalBytes(roots: FluidExternalRoot[]): number {
  return roots.reduce((n, root) => n + root.sizeBytes, 0);
}
