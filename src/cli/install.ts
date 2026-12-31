import { defineCommand } from "citty";
import { errorMessage } from "../error-utils";
import { assertPlatformCanInstall, installEngine } from "../engine-install";
import { engineTarget, isDarwinArm64 } from "../engine-targets";
import { getEngineBinPath, getEngineCapabilities, type EngineCapabilities } from "../engine";
import { exitCodeFor, KeshaError } from "../engine/events";
import { renderInstallPlan } from "../install-plan";
import { askServer, serveSocketPath } from "../serve/socket";
import { maybeAskForStar } from "../star";
import { renderInvalidArg } from "./options";
import { isFalsey, log } from "../log";
import { MIN_ENGINE_VERSION, predatesMinimumEngine } from "../engine-version-marker";
import { packageVersion } from "../package-info";
import { isSemver } from "../semver.mjs";
import { createDiagnosticLogSession, type DiagnosticLogSession } from "../diagnostic-log";
import { getPendingSignalExitCode, waitForPendingSignalCleanup } from "../process-tree";
import type { SharedInstallArgs } from "./types";

export interface InstallCommandArgs extends SharedInstallArgs {
  /** Positional args after `install` — candidate TTS language codes. */
  _?: string[];
  /** `init` deliberately has no such flag: an override is an expert action, not a guided one. */
  "engine-version"?: string;
  cohere?: boolean;
  gigaam?: boolean;
}

const GIGAAM_HINT =
  "If you only speak GigaAM's languages (Russian and 11 more), set KESHA_ASR=gigaam to skip language detection; " +
  "speech in other languages then comes out unreliable.";

/** TTS languages every build installs. */
const TTS_LANGS_EVERYWHERE = ["en", "es", "fr", "it", "pt", "ru"];

/** hi/ja/zh need FluidAudio's ANE Kokoro, which only the darwin-arm64 engine is built with. */
const DARWIN_ARM64_ONLY_TTS_LANGS = ["hi", "ja", "zh"];

/**
 * What `--tts` may name when the Engine cannot be asked. Without it, a bogus code is only
 * caught by the engine that a full download had to install first (#770).
 */
export function installableTtsLangs(platform = process.platform, arch = process.arch): string[] {
  return isDarwinArm64(platform, arch) ? [...TTS_LANGS_EVERYWHERE, ...DARWIN_ARM64_ONLY_TTS_LANGS] : TTS_LANGS_EVERYWHERE;
}

export interface TtsArgInput {
  tts: boolean;
  positionals: string[];
}

/**
 * Resolve the requested TTS language list. Bare `--tts` defaults to English.
 * Positionals without `--tts` are an error. When `supported` is provided,
 * unsupported codes are a hard error (nothing downloads); the CLI passes the
 * list of the Engine `KESHA_ENGINE_BIN` names and `installableTtsLangs()` otherwise,
 * and the installed Engine re-validates authoritatively at download time.
 */
export function resolveTtsLangs(input: TtsArgInput, supported: string[] | undefined): string[] {
  if (!input.tts) {
    if (input.positionals.length > 0) {
      throw new Error(
        `Language codes (${input.positionals.join(", ")}) require the --tts flag, ` + `e.g. \`kesha install --tts ${input.positionals.join(" ")}\`.`,
      );
    }
    return [];
  }
  const langs = input.positionals.length > 0 ? input.positionals : ["en"];
  if (supported) {
    const bad = langs.filter((l) => !supported.includes(l));
    if (bad.length > 0) {
      throw new Error(`Unsupported TTS language(s): ${bad.join(", ")}. ` + `Supported on this platform: ${supported.join(", ")}.`);
    }
  }
  return langs;
}

/**
 * Validates `--engine-version` before any network call. Returns undefined when the flag is
 * absent, so the Pinned Engine version stays the default; throws on anything the version
 * drift gate would not accept either — one SemVer 2.0 definition across the repo.
 */
export function resolveEngineVersionFlag(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === false) return undefined;
  const value = String(raw).trim();
  if (isSemver(value)) {
    if (!predatesMinimumEngine(value)) return value;
    throw new KeshaError("E_INVALID_ARG", `--engine-version ${value} is older than v${MIN_ENGINE_VERSION}, the oldest engine this CLI supports.`);
  }
  const hint = /^v\d/.test(value) ? 'drop the leading "v" — that belongs to the release tag, not the version.' : undefined;
  throw new KeshaError(
    "E_INVALID_ARG",
    `--engine-version needs an exact SemVer 2.0 version like 2.15.0 or 2.16.0-alpha.1, got "${value}".`,
    hint === undefined ? {} : { hint },
  );
}

export function resolveNoCacheFlag(args: Pick<InstallCommandArgs, "no-cache" | "noCache" | "no_cache">, rawArgs: string[] = []): boolean {
  const end = rawArgs.indexOf("--");
  const typed = (end === -1 ? rawArgs : rawArgs.slice(0, end)).filter((arg) => arg === "--no-cache" || arg.startsWith("--no-cache=")).at(-1);
  if (typed !== undefined) return typed === "--no-cache" || !isFalsey(typed.slice("--no-cache=".length));
  return args["no-cache"] === true || args.noCache === true || args.no_cache === true;
}

/**
 * Capabilities for `--tts` validation, tolerating an engine that cannot be spawned (#770).
 * Only the user's own build is asked: any other Engine must not run before `installEngine` has hashed it (#2015).
 *
 * A corrupt or wrong-arch binary used to throw here and kill the command before the
 * re-download that repairs it. Without capabilities the language codes simply go
 * unvalidated locally — the freshly installed engine rejects unsupported ones at
 * download time, which is authoritative anyway.
 */
export async function probeCapabilitiesForInstall(): Promise<EngineCapabilities | null> {
  if (!process.env.KESHA_ENGINE_BIN) return null;
  try {
    return await getEngineCapabilities();
  } catch (err) {
    log.debug(`capabilities probe failed before install: ${errorMessage(err)}`);
    return null;
  }
}

export type BackendSelection = { ok: true; backend: string | undefined } | { ok: false; error: string };

export function selectBackend(coreml: boolean, onnx: boolean): BackendSelection {
  if (coreml && onnx) {
    return { ok: false, error: 'Choose only one backend: "--coreml" or "--onnx".' };
  }
  if (coreml) return { ok: true, backend: "coreml" };
  if (onnx) return { ok: true, backend: "onnx" };
  return { ok: true, backend: undefined };
}

export function resolveBackendFlag(coreml: boolean, onnx: boolean): string | undefined {
  const selection = selectBackend(coreml, onnx);
  if (!selection.ok) {
    log.error(renderInvalidArg(selection.error));
    process.exit(2);
  }
  return selection.backend;
}

export function defaultBackendForPlatform(platform: string = process.platform, arch: string = process.arch): string | undefined {
  return engineTarget(platform, arch)?.backend;
}

type InstallDiagnosticErrorKind = "validation_failed" | "install_failed";

function finishInstallDiagnostic(
  diagnosticLog: DiagnosticLogSession | null,
  startedAt: number,
  status: "success" | "failed",
  errorKind?: InstallDiagnosticErrorKind,
): void {
  if (!diagnosticLog) return;
  try {
    diagnosticLog.event("command.finish", {
      command: "install",
      status,
      durationMs: Math.round(performance.now() - startedAt),
      ...(errorKind ? { errorKind } : {}),
    });
    diagnosticLog.finish(status);
  } catch (err) {
    log.debug(`install diagnostic log finish dropped: ${errorMessage(err)}`);
  }
}

/** The refusal `install`, `install --plan` and `init --plan` all render the same way (#684). */
export function unavailableBackendRefusal(backend: string | undefined): KeshaError | null {
  const message = unavailableBackendError(backend);
  return message ? new KeshaError("E_INVALID_ARG", message) : null;
}

/** Null when the requested backend is installable here. `KESHA_ENGINE_BIN` opts out — the user supplied their own engine. */
export function unavailableBackendError(backend: string | undefined): string | null {
  const platformBackend = defaultBackendForPlatform();
  if (!backend || process.env.KESHA_ENGINE_BIN || !platformBackend) return null;
  if (backend === platformBackend) return null;
  return `Requested backend "${backend}" is not available on this platform; ` + `the release engine uses "${platformBackend}".`;
}

export interface PerformInstallOptions {
  noCache: boolean;
  backend?: string;
  ttsLangs: string[];
  vad?: boolean;
  cohere?: boolean;
  gigaam?: boolean;
  plan?: boolean;
  /** Engine release to install instead of the pin, for this invocation only. */
  engineVersion?: string;
}

export async function performInstall(options: PerformInstallOptions) {
  const { noCache, backend, ttsLangs, vad = false, cohere = false, gigaam = false, plan = false, engineVersion } = options;
  // A plan for an unavailable backend previews what its own printed command rejects (#684).
  const backendError = unavailableBackendRefusal(backend);
  if (plan) {
    if (backendError) {
      log.error(errorMessage(backendError));
      process.exitCode = exitCodeFor(backendError);
      return;
    }
    log.info(await renderInstallPlan({ noCache, backend, ttsLangs, vad, cohere, gigaam, engineVersion }));
    return;
  }

  let diagnosticLog: DiagnosticLogSession | null = null;
  let errorKind: InstallDiagnosticErrorKind = "install_failed";
  const startedAt = performance.now();
  try {
    diagnosticLog = createDiagnosticLogSession();
    diagnosticLog.event("command.start", {
      command: "install",
      backend: backend ?? "auto",
      noCache,
      tts: ttsLangs.length > 0,
      vad,
      cohere,
      gigaam,
      engineVersionOverride: engineVersion !== undefined,
    });

    try {
      assertPlatformCanInstall({ cohere, gigaam });
    } catch (err) {
      errorKind = "validation_failed";
      throw err;
    }
    if (backendError) {
      errorKind = "validation_failed";
      throw backendError;
    }
    await installEngine({ noCache, backend, ttsLangs, vad, cohere, gigaam, version: engineVersion });
    const socket = serveSocketPath();
    if (socket) await askServer(socket, "/api/stop", "POST");
    if (!log.quietEnabled) await maybeAskForStar(getEngineBinPath(), packageVersion, { info: log.progress, warn: log.warn });
    if (gigaam) log.progress(GIGAAM_HINT);
    finishInstallDiagnostic(diagnosticLog, startedAt, "success");
  } catch (err: unknown) {
    const signalExitCode = getPendingSignalExitCode();
    if (signalExitCode !== null) {
      await waitForPendingSignalCleanup();
      process.exit(signalExitCode);
    }
    const message = errorMessage(err);
    finishInstallDiagnostic(diagnosticLog, startedAt, "failed", errorKind);
    log.error(message);
    process.exit(err instanceof KeshaError ? exitCodeFor(err) : 1);
  }
}

export const installCommand = defineCommand({
  meta: {
    name: "install",
    description: "Download inference engine and models",
  },
  args: {
    coreml: {
      type: "boolean",
      description: "Force CoreML backend (macOS arm64)",
      default: false,
    },
    onnx: {
      type: "boolean",
      description: "Force ONNX backend",
      default: false,
    },
    "no-cache": {
      type: "boolean",
      description: "Re-download even if cached",
      default: false,
    },
    plan: {
      type: "boolean",
      description: "Show download, disk, and warm-up plan without changing local state",
      default: false,
    },
    tts: {
      type: "boolean",
      description: "Also install TTS models (English only; add codes for more, e.g. --tts en ru (preview sizes: kesha install --plan))",
      default: false,
    },
    vad: {
      type: "boolean",
      description: "Also install Silero VAD (~2.3MB) for long-audio preprocessing",
      default: false,
    },
    cohere: {
      type: "boolean",
      description: "Also install Cohere Transcribe 2.0 Nano (~530MB, darwin-arm64 only): Arabic, Chinese, Japanese, Korean and Vietnamese speech",
      default: false,
    },
    gigaam: {
      type: "boolean",
      description: "Also install GigaAM Multilingual v2 (~804MB, ~786MB on a Mac) and VAD: Russian and 11 more languages",
      default: false,
    },
    "engine-version": {
      type: "string",
      description: "Install this exact engine release instead of the pinned one (expert; the next install returns to the pin)",
    },
  },
  async run({ args, rawArgs }: { args: InstallCommandArgs; rawArgs: string[] }) {
    let engineVersion: string | undefined;
    try {
      engineVersion = resolveEngineVersionFlag(args["engine-version"]);
    } catch (err) {
      log.error(errorMessage(err));
      process.exit(2);
    }
    const backend = resolveBackendFlag(args.coreml, args.onnx);
    const positionals = (args._ ?? []).map(String);
    const caps = await probeCapabilitiesForInstall();
    const supported = caps?.tts?.languages.map((l) => l.code) ?? installableTtsLangs();
    let ttsLangs: string[];
    try {
      ttsLangs = resolveTtsLangs({ tts: args.tts === true, positionals }, supported);
    } catch (err) {
      log.error(renderInvalidArg(errorMessage(err)));
      process.exit(2);
    }
    await performInstall({
      noCache: resolveNoCacheFlag(args, rawArgs),
      backend,
      ttsLangs,
      vad: args.vad,
      cohere: args.cohere,
      gigaam: args.gigaam,
      plan: args.plan,
      engineVersion,
    });
  },
});
