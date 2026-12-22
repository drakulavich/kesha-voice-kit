import { defineCommand } from "citty";
import { confirm, multiselect, isCancel, cancel } from "@clack/prompts";
import { installCommandTokens, renderInstallPlan } from "../install-plan";
import { log } from "../log";
import { errorMessage } from "../error-utils";
import { exitCodeFor, KeshaError } from "../engine/events";
import { getEngineCapabilities } from "../engine";
import { installableTtsLangs, performInstall, resolveBackendFlag, resolveNoCacheFlag, unavailableBackendRefusal } from "./install";
import type { SharedInstallArgs } from "./types";

const TTS_LANG_LABELS: Record<string, string> = {
  en: "English (Kokoro)",
  es: "Spanish (Kokoro)",
  fr: "French (Kokoro)",
  hi: "Hindi (Kokoro ANE)",
  it: "Italian (Kokoro)",
  ja: "Japanese (Kokoro ANE)",
  pt: "Portuguese (Kokoro)",
  zh: "Chinese (Kokoro ANE)",
  ru: "Russian (GigaEdge)",
};

/** Signature of the interactive TTS-language picker (injectable for tests). */
export type TtsLangPrompt = (preselect: string[]) => Promise<string[]>;

/** Signature of the interactive yes/no prompt (injectable for tests). */
export type ConfirmPrompt = (message: string, initialValue: boolean) => Promise<boolean>;

/** Ctrl-C at any prompt ends init without downloading, exiting 130 like an interrupted install so `kesha init && …` stops (S4-F1). */
function exitIfCancelled<T>(answer: T | symbol): T {
  if (isCancel(answer)) {
    cancel("Init cancelled.");
    process.exit(130);
  }
  return answer;
}

export async function promptTtsLangs(preselect: string[]): Promise<string[]> {
  // A corrupt engine must leave init offering the fallback list rather than aborting the
  // guided setup that would replace it (#770).
  const caps = await getEngineCapabilities().catch(() => null);
  const supported = caps?.tts?.languages.map((l) => l.code) ?? installableTtsLangs();
  const selected = await multiselect({
    message: "Select TTS languages to install (space to toggle, enter to confirm; none = skip TTS):",
    options: supported.map((code) => ({ value: code, label: TTS_LANG_LABELS[code] ?? code })),
    initialValues: preselect.filter((l) => supported.includes(l)),
    required: false,
  });
  return exitIfCancelled(selected);
}

/** #677: keep every prompt on clack — its close() unpipes stdin, deadlocking any readline sharing it. */
export async function promptConfirm(message: string, initialValue: boolean): Promise<boolean> {
  return exitIfCancelled(await confirm({ message, initialValue }));
}

export interface InitCommandArgs extends SharedInstallArgs {
  yes: boolean;
}

export interface InitSelection {
  noCache: boolean;
  backend?: string;
  ttsLangs: string[];
  vad: boolean;
  diarize: boolean;
  gigaam?: boolean;
}

export function canInstallDiarizeOnPlatform(platform = process.platform, arch = process.arch): boolean {
  return platform === "darwin" && arch === "arm64";
}

export function resolveInitSelection(
  args: InitCommandArgs,
  backend = resolveBackendFlag(args.coreml, args.onnx),
  noCache = resolveNoCacheFlag(args),
): InitSelection {
  return {
    noCache,
    backend,
    ttsLangs: args.tts ? ["en"] : [],
    vad: args.vad,
    diarize: args.diarize,
  };
}

export function initInstallArgs(selection: InitSelection): string[] {
  return installCommandTokens(selection, selection.ttsLangs);
}

export function omitUnsupportedDiarize(selection: InitSelection, canDiarize = canInstallDiarizeOnPlatform()): InitSelection {
  return selection.diarize && !canDiarize ? { ...selection, diarize: false } : selection;
}

export function renderInitOverview(canDiarize = canInstallDiarizeOnPlatform()): string {
  const lines = [
    "Kesha init",
    "",
    "Kesha is a local voice toolkit. The base install downloads the engine, speech-to-text models, and language detection models.",
    "",
    "Optional features:",
    "  - Text-to-speech: enables `kesha say` with Kokoro English voices (more languages via `kesha install --tts <langs>`).",
    "  - VAD: skips silence in long audio and improves meeting, lecture, and podcast transcripts (~2.3MB).",
    canDiarize
      ? "  - Speaker diarization: labels speakers in JSON/TOON transcript segments (~245MB, darwin-arm64; installs VAD too, since labels attach to VAD segments)."
      : "  - Speaker diarization: labels speakers, but the install is currently darwin-arm64 only.",
    "  - GigaAM: transcribes speech in Russian and 11 more languages (~804MB, ~786MB on a Mac; installs VAD too).",
    "",
    "Nothing downloads until you confirm the final install plan.",
  ];
  return `${lines.join("\n")}\n`;
}

export async function promptInitSelection(
  args: InitCommandArgs,
  prompt: ConfirmPrompt,
  backend = resolveBackendFlag(args.coreml, args.onnx),
  canDiarize = canInstallDiarizeOnPlatform(),
  noCache = resolveNoCacheFlag(args),
  promptTts: TtsLangPrompt = promptTtsLangs,
): Promise<InitSelection> {
  const ttsLangs = await promptTts(args.tts ? ["en"] : []);
  const vad = await prompt("Install VAD for long or silence-heavy audio?", args.vad);
  let diarize = false;
  if (canDiarize) {
    diarize = await prompt("Install speaker diarization for `--speakers`? (installs VAD as well)", args.diarize);
  } else if (args.diarize) {
    log.warn("--diarize is currently darwin-arm64 only; omitting it from the interactive install.");
  }
  const gigaam = await prompt("Install GigaAM for speech in Russian and 11 more languages? (~804MB, ~786MB on a Mac; installs VAD as well)", false);

  return {
    noCache,
    backend,
    ttsLangs,
    vad,
    diarize,
    gigaam,
  };
}

async function printPlan(selection: InitSelection): Promise<void> {
  log.info(await renderInstallPlan(selection));
}

export const initCommand = defineCommand({
  meta: {
    name: "init",
    description: "Interactive setup guide for Kesha features",
  },
  args: {
    coreml: {
      type: "boolean",
      description: "Preselect CoreML backend (macOS arm64)",
      default: false,
    },
    onnx: {
      type: "boolean",
      description: "Preselect ONNX backend",
      default: false,
    },
    "no-cache": {
      type: "boolean",
      description: "Re-download even if cached",
      default: false,
    },
    plan: {
      type: "boolean",
      description: "Show the selected install plan without downloading",
      default: false,
    },
    yes: {
      type: "boolean",
      description: "Accept defaults and run without prompts",
      default: false,
    },
    tts: {
      type: "boolean",
      description: "Preselect TTS models (English; more languages via kesha install --tts <langs>)",
      default: false,
    },
    vad: {
      type: "boolean",
      description: "Preselect Silero VAD (~2.3MB) for long-audio preprocessing",
      default: false,
    },
    diarize: {
      type: "boolean",
      description: "Preselect Sortformer speaker diarization (~245MB, darwin-arm64 only)",
      default: false,
    },
  },
  async run({ args, rawArgs }: { args: InitCommandArgs; rawArgs: string[] }) {
    const backend = resolveBackendFlag(args.coreml, args.onnx);
    const noCache = resolveNoCacheFlag(args, rawArgs);
    const selection = resolveInitSelection(args, backend, noCache);

    const backendError = args.yes && !args.plan ? null : unavailableBackendRefusal(backend);
    if (backendError) {
      log.error(errorMessage(backendError));
      process.exitCode = exitCodeFor(backendError);
      return;
    }

    if (args.plan) {
      log.info(renderInitOverview());
      await printPlan(selection);
      return;
    }

    if (args.yes) {
      const installSelection = omitUnsupportedDiarize(selection);
      if (selection.diarize && !installSelection.diarize) {
        log.warn("--diarize is currently darwin-arm64 only; omitting it from the --yes install.");
      }
      await performInstall(installSelection);
      return;
    }

    const stdinIsTty = process.stdin.isTTY === true;
    const stdoutIsTty = process.stdout.isTTY === true;
    if (!stdinIsTty || !stdoutIsTty) {
      const noTerminal = new KeshaError("E_INVALID_ARG", "kesha init is interactive and needs a terminal", {
        hint: "run `kesha init --yes` to install the defaults, or `kesha init --plan` to show the plan",
      });
      log.error(errorMessage(noTerminal));
      process.exitCode = exitCodeFor(noTerminal);
      return;
    }

    log.info(renderInitOverview());
    const prompted = await promptInitSelection(args, promptConfirm, backend, canInstallDiarizeOnPlatform(), noCache);
    log.info("");
    await printPlan(prompted);
    const confirmed = await promptConfirm(`Run \`${initInstallArgs(prompted).join(" ")}\` now?`, true);
    if (!confirmed) {
      log.info(`Skipped install. Run later: ${initInstallArgs(prompted).join(" ")}`);
      return;
    }
    await performInstall(prompted);
    // #523: end on something runnable, not on the install log.
    log.info("");
    log.success("Kesha is ready. Try:");
    log.info("  kesha path/to/audio.ogg     Transcribe a file.");
    if (prompted.ttsLangs.length > 0) {
      log.info('  kesha say "hello"           Speak text (TTS).');
    }
  },
});
