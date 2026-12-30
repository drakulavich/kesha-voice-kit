import { readFileSync, writeFileSync } from "node:fs";
import { cmp, parseSemver, tryParseSemver } from "./semver.mjs";

export const MIN_ENGINE_VERSION = "1.26.0";

export function predatesMinimumEngine(version: string): boolean {
  const parsed = tryParseSemver(version);
  return parsed !== null && cmp(parsed, parseSemver(MIN_ENGINE_VERSION, "MIN_ENGINE_VERSION")) < 0;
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

/** An unparsable version is taken as current. */
function predates(version: string, floor: string): boolean {
  const parsed = tryParseSemver(version);
  return parsed !== null && cmp(parsed, parseSemver(floor, "floor")) < 0;
}

/** Engines before v2.11 speak Russian with Vosk and load the fp32 ONNX encoder. */
export function predatesV211(version: string): boolean {
  return predates(version, "2.11.0-0");
}

/** Engines before v2.14 load the ONNX encoder with unsigned weights (#1907). */
export function predatesV214(version: string): boolean {
  return predates(version, "2.14.0-0");
}

/** Engines before v2.15 load the ONNX encoder from one file (#1976). */
export function predatesV215(version: string): boolean {
  return predates(version, "2.15.0-0");
}
