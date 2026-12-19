import { existsSync } from "node:fs";
import { join } from "node:path";
import { diagnosticHomeDir, dirSizeBytes } from "./diagnostic-paths";
import { engineTarget } from "./engine-targets";
import { keshaCacheDir } from "./paths";
import { cmp, parseSemver, tryParseSemver } from "./semver.mjs";

// Says nothing about location: since #688 the bundle may sit inside the Kesha cache or in
// FluidAudio's own tree, and either way it is the backend that fetches it, not the pinned
// downloader — which is what the note is actually warning about.
export const FLUID_ASR_CACHE_NOTE = "required for speech-to-text; fetched by the backend during warm-up, not by Kesha's pinned downloader";

/**
 * Which ASR layout applies. The reported backend is authoritative; when the capabilities
 * probe yields nothing, fall back to the platform's shipped backend rather than to "not
 * CoreML", which would point darwin at an ONNX directory it never populates (#684).
 */
export function isCoremlBackend(backend?: string, platform?: string, arch?: string): boolean {
  return (backend ?? engineTarget(platform, arch)?.backend) === "coreml";
}

/**
 * FluidAudio loads ASR from `<ApplicationSupport>/FluidAudio/Models/<repo folder>`,
 * and that folder name has the `-coreml` suffix stripped — the `…-v3-coreml` sibling
 * that also appears on disk is not what it reads (#684). This is the location FluidAudio
 * picks unaided, which #688 keeps as a read-fallback.
 */
export function legacyFluidAsrCachePath(homeDir = diagnosticHomeDir()): string {
  return join(homeDir, "Library", "Application Support", "FluidAudio", "Models", "parakeet-tdt-0.6b-v3");
}

/** Where the engine roots a fresh install (#688). */
export function keshaFluidAsrCachePath(cacheRoot = keshaCacheDir()): string {
  return join(cacheRoot, "fluidaudio", "parakeet-tdt-0.6b-v3");
}

/**
 * Where the Parakeet bundle actually is. Mirrors `models/paths.rs::fluidaudio_asr_location`: a
 * complete legacy bundle keeps its place so an upgrade never re-downloads the bundle, and
 * anything else lives under the Kesha cache, where the engine roots a fresh install (#688).
 */
export function fluidAsrCachePath(homeDir = diagnosticHomeDir(), cacheRoot = keshaCacheDir(), required = FLUID_ASR_REQUIRED): string {
  const legacy = legacyFluidAsrCachePath(homeDir);
  return fluidAsrCacheReady(legacy, required) ? legacy : keshaFluidAsrCachePath(cacheRoot);
}

/**
 * What FluidAudio's own `modelsExist` requires. The bridge loads the int8-v2 encoder
 * (`Encoder_v2.mlmodelc`, #1705): accepting another encoder build would pass preflight and
 * then let FluidAudio fetch Encoder_v2 on first transcribe. Keep in step with `models/paths.rs::FLUID_ASR_REQUIRED`.
 */
export const FLUID_ASR_REQUIRED = ["Preprocessor.mlmodelc", "Encoder_v2.mlmodelc", "Decoder.mlmodelc", "JointDecisionv3.mlmodelc", "parakeet_vocab.json"];

/** Engines before v2.10 load the 6-bit `Encoder.mlmodelc` instead, so their bundle is judged by this list. */
export const OLDER_ENGINE_FLUID_ASR_REQUIRED = FLUID_ASR_REQUIRED.map((f) => (f === "Encoder_v2.mlmodelc" ? "Encoder.mlmodelc" : f));

/** The 6-bit encoder an upgrade left beside Encoder_v2 in the live bundle (#1750); null when there is none. */
export function unusedAsrEncoder(homeDir = diagnosticHomeDir(), cacheRoot = keshaCacheDir()): { path: string; sizeBytes: number } | null {
  const bundle = fluidAsrCachePath(homeDir, cacheRoot);
  const path = join(bundle, "Encoder.mlmodelc");
  return fluidAsrCacheReady(bundle) && existsSync(path) ? { path, sizeBytes: dirSizeBytes(path) } : null;
}

/** The bundle files the Engine of `version` loads; an unparsable version is taken as current. */
export function fluidAsrRequiredFor(version: string): string[] {
  const parsed = tryParseSemver(version);
  return parsed !== null && cmp(parsed, parseSemver("2.10.0-0", "int8-v2 encoder")) < 0 ? OLDER_ENGINE_FLUID_ASR_REQUIRED : FLUID_ASR_REQUIRED;
}

/**
 * Complete enough to transcribe. Mirrors `models/paths.rs::fluidaudio_asr_ready` — a bare
 * directory check would call an interrupted fetch healthy, and the engine would then
 * download the remainder on first transcribe (#684).
 *
 * Existence-only on purpose: FluidAudio's own `modelsExist` is `fileExists` over the same
 * names, and its download skips whatever that predicate accepts. Requiring more here (that
 * each `.mlmodelc` is a directory, that `coremldata.bin` is inside) would report not-ready
 * for a bundle FluidAudio considers present, so `kesha install` would fetch nothing and the
 * user could never clear the error. Match the loader; do not out-strict it.
 */
export function fluidAsrCacheReady(path: string, required = FLUID_ASR_REQUIRED): boolean {
  return required.every((f) => existsSync(join(path, f)));
}
