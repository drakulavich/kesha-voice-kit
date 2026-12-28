import { basename, join } from "node:path";
import { isInsideDir } from "./cache-layout";
import { diagnosticHomeDir, dirSizeBytes } from "./diagnostic-paths";
import type { FluidExternalRoot } from "./fluid-roots";

/** What macOS writes there for the Engine: Core ML's compiled models and the URL cache of its downloads. */
const ENTRY_NAMES = ["com.apple.e5rt.e5bundlecache", "Cache.db", "Cache.db-wal", "Cache.db-shm", "fsCachedData"];

/** macOS names the directory after the executable, so every install of one user shares it. */
export function engineMacosCache(homeDir: string, platform: string): { dir: string; entries: string[] } | undefined {
  if (platform !== "darwin") return undefined;
  const dir = join(homeDir, "Library", "Caches", "kesha-engine");
  return { dir, entries: ENTRY_NAMES.map((name) => join(dir, name)) };
}

/** The same entries as an external root for `status --disk` and `doctor`; none when empty or already inside the Kesha cache. */
export function engineMacosCacheRoots(cacheRoot: string, homeDir = diagnosticHomeDir()): FluidExternalRoot[] {
  const cache = engineMacosCache(homeDir, process.platform);
  if (!cache || isInsideDir(cache.dir, cacheRoot)) return [];
  const subsystems = cache.entries.map((path) => ({ label: basename(path), path, sizeBytes: dirSizeBytes(path) })).filter((s) => s.sizeBytes > 0);
  if (subsystems.length === 0) return [];
  return [{ path: cache.dir, sizeBytes: subsystems.reduce((n, s) => n + s.sizeBytes, 0), subsystems, otherBytes: 0 }];
}
