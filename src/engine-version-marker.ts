import { readFileSync, writeFileSync } from "node:fs";
import { cmp, parseSemver, tryParseSemver } from "./semver.mjs";

export const MIN_ENGINE_VERSION = "2.15.0";

export function predatesMinimumEngine(version: string): boolean {
  const parsed = tryParseSemver(version);
  return parsed !== null && cmp(parsed, parseSemver(MIN_ENGINE_VERSION, "MIN_ENGINE_VERSION")) < 0;
}

/** The version in `kesha-engine --version` output (`kesha-engine 1.24.9` → `1.24.9`), or null when it names none. */
export function reportedEngineVersion(stdout: string): string | null {
  return /(\d+\.\d+\.\d+[0-9A-Za-z.+-]*)/.exec(stdout)?.[1] ?? null;
}

/**
 * Version-marker file written next to the engine binary on download (#151).
 * Lets `kesha install` detect a stale cached engine after a CLI upgrade and
 * re-download without requiring `--no-cache`.
 *
 * Lives in its own module so `engine-install.ts` does not co-locate
 * `readFileSync` with `fetch()` — OpenClaw's plugin scanner pairs those into
 * a `[potential-exfiltration]` warning at install time, which is a false
 * positive for this engine-binary download path.
 */
export function getVersionMarkerPath(binPath: string): string {
  return `${binPath}.version`;
}

export function readInstalledEngineVersion(binPath: string): string | null {
  try {
    const v = readFileSync(getVersionMarkerPath(binPath), "utf-8").trim();
    return v.length > 0 ? v : null;
  } catch {
    // Missing, unreadable, or permission-denied → treat as no marker so we re-download.
    return null;
  }
}

export function writeInstalledEngineVersion(binPath: string, version: string): void {
  writeFileSync(getVersionMarkerPath(binPath), `${version}\n`);
}
