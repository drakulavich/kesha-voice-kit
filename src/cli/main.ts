import { defineCommand, type ArgsDef, type CommandDef, type CommandMeta } from "citty";
import { errorMessage } from "../error-utils";
import { existsSync } from "node:fs";
import {
  isDirectoryPath,
  isSpecialFilePath,
  missingFileHint,
  SPECIAL_FILE_HINT,
  transcribeWithSegments,
  truncatedWavWarning,
  validateTranscribeRequest,
} from "../transcribe";

export { isDirectoryPath };
import { detectAudioLanguageEngine, detectTextLanguageEngine, isEngineInstalled } from "../engine";
import { renderInstallPlan } from "../install-plan";
import { canInstallDiarizeOnPlatform, promptConfirm } from "./init";
import { performInstall } from "./install";
import type { LangDetectResult } from "../engine";
import { log } from "../log";
import type { TextLangDetectResult, TranscribeErrorRecord, TranscribeResult } from "../types";
import { formatJsonOutput, formatTextOutput, formatTranscriptOutput, formatVerboseDiagnostics } from "../format";
import { packageVersion } from "../package-info";
import { formatToonOutput } from "../toon";
import { artifactFromFile, type StatsRecorder } from "../stats";
import { createPercentProgress } from "../progress";
import { getPendingSignalExitCode, pendingInterruption, waitForPendingSignalCleanup } from "../process-tree";
import type { TranscriptionSegment } from "../types";
import { diagnosticSizeBucket } from "../diagnostic-events";
import { runCommandSession, type CommandSession } from "./command-session";
import type { CliContext } from "./context";
import { exitCodeFor, KeshaError } from "../engine/events";
import { detectTextLanguageFallback, routeLanguage, TINYLD_FALLBACK, unsupportedAudioLanguageWarning, primaryLanguageSubtag } from "../language-routing";
import { type AsrModel, type CohereState, resolveAsr, transcribableLanguages, wantsAudioLanguage, withInstallHint } from "../asr-routing";
import type { AsrModelCapability } from "../engine/describe";
import { langFlagError, renderInvalidArg } from "./options";

// Hand-curated ordering and per-command argument hints; every key in SUBCOMMANDS (dispatch.ts)
// must appear here, guarded at the observable layer by the bare-invocation case in
// tests/integration/cli-contracts.test.ts (#938).
const USAGE_MESSAGE =
  "Usage: kesha <audio_file> [audio_file ...]\n" +
  "       kesha completions <bash|zsh|fish>\n" +
  "       kesha doctor [--json] [--redact]\n" +
  "       kesha init [--yes]\n" +
  "       kesha install [--no-cache]\n" +
  "       kesha logs [enable|disable|mode|status|path|reset]\n" +
  "       kesha manpage\n" +
  "       kesha mcp\n" +
  "       kesha serve [--port 9950] [--keep-alive 5m]\n" +
  "       kesha ps\n" +
  "       kesha stop\n" +
  "       kesha record --out path.wav [--max-seconds 120]\n" +
  "       kesha status\n" +
  "       kesha say <text>\n" +
  "       kesha stats [enable|disable|status|week|errors|export|reset|vacuum|retention]\n" +
  "       kesha support-bundle [--output path.tar.gz]\n" +
  "       kesha uninstall [--yes]";

interface MainCommandArgs {
  _: string[];
  json: boolean;
  toon: boolean;
  verbose: boolean;
  debug: boolean;
  vad: boolean;
  "no-vad": boolean;
  "no-server"?: boolean;
  timestamps: boolean;
  speakers: boolean;
  itn: boolean;
  "include-errors": boolean;
  format?: string;
  lang?: string;
  asr?: string;
  quiet: boolean;
  "no-color": boolean;
}

export { detectTextLanguageFallback };

export function detectLanguage(text: string): string {
  return detectTextLanguageFallback(text)?.code ?? "";
}

/**
 * Pulled out of the citty `run` handler so the contract is unit-testable.
 * Mutex check happens AFTER format validation so unknown `--format` surfaces
 * with its own clearer error first.
 */
export type ResolvedOutputFormat = { ok: true; format: "json" | "toon" | "transcript" | "text" } | { ok: false; error: string };

const SUPPORTED_FORMATS = ["transcript", "json", "toon"] as const;

function isSupportedFormat(format: string): format is (typeof SUPPORTED_FORMATS)[number] {
  return SUPPORTED_FORMATS.some((supported) => supported === format);
}

export function resolveOutputFormat(input: { json?: boolean; toon?: boolean; format?: string }): ResolvedOutputFormat {
  if (input.format !== undefined && !isSupportedFormat(input.format)) {
    return {
      ok: false,
      error: `unknown --format '${input.format}'. supported: ${SUPPORTED_FORMATS.join(", ")}`,
    };
  }
  const jsonFlag = input.json ? "--json" : input.format === "json" ? "--format json" : null;
  const toonFlag = input.toon ? "--toon" : input.format === "toon" ? "--format toon" : null;
  if (jsonFlag && toonFlag) {
    return {
      ok: false,
      error: `${jsonFlag} and ${toonFlag} are mutually exclusive (pick one output format).`,
    };
  }
  // `--format transcript` + boolean `--json` / `--toon` was previously
  // accepted and silently produced the boolean's format (because the
  // dispatch checked wantsJson/wantsToon first). Greptile P2 on #300
  // flagged the silent override. Fail loudly with the same shape as
  // the json/toon mutex — symmetric across all three formats.
  if (input.format === "transcript" && (input.json || input.toon)) {
    return {
      ok: false,
      error: "--format transcript is mutually exclusive with --json / --toon " + "(pick one output format).",
    };
  }
  return { ok: true, format: input.json ? "json" : input.toon ? "toon" : (input.format ?? "text") };
}

export function checkLanguageMismatch(expected: string | undefined, detected: string): string | null {
  if (!expected || !detected) return null;
  if (primaryLanguageSubtag(expected) === primaryLanguageSubtag(detected)) return null;
  return `warning: expected language "${expected}" but detected "${detected}"`;
}

export function shouldReportTranscribeProgress(input: { stderrIsTty: boolean; stdoutIsTty: boolean; debugEnabled: boolean; quiet?: boolean }): boolean {
  if (input.quiet) return false;
  if (input.debugEnabled) return false;
  return input.stderrIsTty || !input.stdoutIsTty;
}

const AUDIO_LANG_ID_LONG_AUDIO_THRESHOLD_SECONDS = 10 * 60;

export function estimateTranscriptDurationSeconds(segments: TranscriptionSegment[]): number | null {
  const duration = segments.reduce((max, segment) => {
    const end = Number(segment.end);
    return Number.isFinite(end) && end > max ? end : max;
  }, 0);
  return duration > 0 ? duration : null;
}

export function shouldRunAudioLanguageDetection(input: { wantsLangId: boolean; transcriptDurationSeconds: number | null }): boolean {
  if (!input.wantsLangId) return false;
  if (input.transcriptDurationSeconds === null) return true;
  return input.transcriptDurationSeconds <= AUDIO_LANG_ID_LONG_AUDIO_THRESHOLD_SECONDS;
}

export type ValidatedTranscribeArgs = {
  vadMode: "on" | "off" | "auto";
  outputFormat: "json" | "toon" | "transcript" | "text";
};

type MainVadArgs = Pick<MainCommandArgs, "vad" | "no-vad">;

export function normalizeMainCommandArgs<T extends MainVadArgs>(args: T, rawArgs: string[]): T & { noVad: boolean } {
  return {
    ...args,
    vad: rawArgs.includes("--vad") || args.vad,
    noVad: rawArgs.includes("--no-vad") || args["no-vad"] === true,
  };
}

export type TranscribeArgsValidation = ({ ok: true } & ValidatedTranscribeArgs) | { ok: false; error: string };

/** Validates cross-flag consistency that citty can't express. */
export function validateTranscribeArgs(args: MainCommandArgs, rawArgs: string[], fmt: ResolvedOutputFormat & { ok: true }): TranscribeArgsValidation {
  const normalizedArgs = normalizeMainCommandArgs(args, rawArgs);
  const { vad, noVad } = normalizedArgs;

  if (vad && noVad) {
    return { ok: false, error: "--vad and --no-vad are mutually exclusive." };
  }
  if (args.timestamps && fmt.format !== "json" && fmt.format !== "toon") {
    return { ok: false, error: "--timestamps requires --json, --toon, or --format {json,toon}." };
  }
  if (args.speakers && fmt.format !== "json" && fmt.format !== "toon") {
    return { ok: false, error: "--speakers requires --json, --toon, or --format {json,toon}." };
  }
  // #768: diarization labels VAD-windowed segments, so --no-vad leaves nothing to label.
  if (args.speakers && noVad) {
    return {
      ok: false,
      error:
        "--speakers cannot be combined with --no-vad: speaker labels attach to VAD-windowed " +
        "speech segments, and --no-vad leaves the whole file as one segment. Drop --no-vad " +
        "(VAD engages automatically for --speakers), or drop --speakers.",
    };
  }
  if (args["include-errors"] && fmt.format !== "json" && fmt.format !== "toon") {
    return { ok: false, error: "--include-errors requires --json, --toon, or --format {json,toon}." };
  }
  const langError = langFlagError(args.lang);
  if (langError) return { ok: false, error: langError };

  const vadMode: ValidatedTranscribeArgs["vadMode"] = vad ? "on" : noVad ? "off" : "auto";
  return { ok: true, vadMode, outputFormat: fmt.format };
}

type FileProgress = ReturnType<typeof createPercentProgress> | null;

/** A warning is not progress: it must reach stderr under --quiet, where no bar exists to interrupt. */
function warnAboveProgress(progress: FileProgress, message: string): void {
  if (progress) progress.interrupt(() => log.warn(message));
  else log.warn(message);
}

async function detectLanguages(
  file: string,
  text: string,
  options: {
    wantsLangId: boolean;
    wantsAudioLangId: boolean;
    expectedLang?: string;
    warn: (message: string) => void;
    stats: StatsRecorder;
    transcriptDurationSeconds: number | null;
    /** Lang-id the routing already ran before the Transcription; reused, never run twice. */
    preDetected?: LangDetectResult;
    /** The transcribing Engine ran lang-id (`--lang-id`): no `detect-lang` process, whatever it found. */
    engineRanLangId: boolean;
    asrModel: AsrModel;
    cohere?: CohereState;
    asrModels?: AsrModelCapability[];
  },
): Promise<{
  audioLanguage: LangDetectResult | undefined;
  textLanguage: TextLangDetectResult | undefined;
  lang: string;
  ranAudioLangId: boolean;
  transcribable: ReadonlySet<string> | undefined;
}> {
  const { wantsLangId, wantsAudioLangId, expectedLang, warn, stats, transcriptDurationSeconds, preDetected, engineRanLangId, asrModel, cohere, asrModels } =
    options;
  const transcribable = transcribableLanguages(asrModels, asrModel);

  let audioResult: LangDetectResult | null = null;
  if (preDetected) {
    audioResult = preDetected;
  } else if (engineRanLangId) {
    audioResult = null;
  } else if (shouldRunAudioLanguageDetection({ wantsLangId: wantsAudioLangId, transcriptDurationSeconds })) {
    audioResult = await stats.timeStage("lang_id_audio", () => detectAudioLanguageEngine(file, { onWarning: warn }));
  } else if (wantsAudioLangId) {
    log.debug(
      `skip lang_id_audio for ${file}: transcript duration ${transcriptDurationSeconds?.toFixed(1)}s exceeds ` +
        `${AUDIO_LANG_ID_LONG_AUDIO_THRESHOLD_SECONDS}s`,
    );
  }

  let audioLanguage: LangDetectResult | undefined;
  if (audioResult?.code) {
    audioLanguage = audioResult;
  }

  // Detection calls one clear Russian clip in eight Belarusian above this confidence (#1769).
  const russianHeardAsBelarusian = audioLanguage?.code === "be" && primaryLanguageSubtag(expectedLang ?? "") === "ru";
  if (audioLanguage && expectedLang && audioLanguage.confidence > 0.8 && !russianHeardAsBelarusian) {
    const mismatch = checkLanguageMismatch(expectedLang, audioLanguage.code);
    if (mismatch) {
      warn(`${file}: ${mismatch} (from audio)`);
    }
  }

  const tinyldResult = wantsLangId ? detectTextLanguageFallback(text) : undefined;
  let textLanguage: TextLangDetectResult | undefined;

  if (wantsLangId) {
    const engineTextResult = await stats.timeStage("lang_id_text", () => detectTextLanguageEngine(text, { onWarning: warn }, TINYLD_FALLBACK));
    if (engineTextResult?.code) {
      textLanguage = { ...engineTextResult, source: "engine" };
    }
  }

  const unsupportedWarning = unsupportedAudioLanguageWarning(audioLanguage, textLanguage ?? tinyldResult, transcribable);
  const languageWarning = unsupportedWarning && withInstallHint(unsupportedWarning, audioLanguage?.code, asrModels, cohere);
  if (languageWarning) {
    warn(`${file}: ${languageWarning}`);
  }

  const route = routeLanguage({ audioLanguage, textLanguage: textLanguage ?? tinyldResult, transcribable });
  const { lang } = route;

  // A lang taken from audio was already judged by the audio check above; warning again would double it.
  const mismatchWarning = route.source === "audio" ? null : checkLanguageMismatch(expectedLang, lang);
  if (mismatchWarning) {
    warn(`${file}: ${mismatchWarning}`);
  }

  return {
    audioLanguage,
    textLanguage: textLanguage ?? tinyldResult,
    lang,
    ranAudioLangId: audioResult !== null,
    transcribable,
  };
}

type ProcessFileOptions = {
  vadMode: "on" | "off" | "auto";
  timestamps: boolean;
  speakers: boolean;
  itn: boolean;
  wantsLangId: boolean;
  expectedLang?: string;
  asr?: AsrModel;
  reportProgress: boolean;
  server: boolean;
};

type ProcessFileSuccess = { ok: true; result: TranscribeResult; transcribable: ReadonlySet<string> | undefined };
type ProcessFileFailure = { ok: false; error: TranscribeErrorRecord; exitCode: number };

/** An argument the CLI rejected, or one the Engine refused with exit 2, exits 2; every runtime failure keeps the batch's operational 1 (S9-F1). */
/** `kesha <dir>/*.ogg`, pasteable: a name starting with `-` would parse as a flag, and only Windows separates with `\`. */
export function folderGlobHint(dir: string): string {
  const trimmed = dir.replace(process.platform === "win32" ? /[\\/]+$/ : /\/+$/, "");
  const path = trimmed.startsWith("-") ? `./${trimmed}` : trimmed;
  const quoted = /^[\w./-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;
  return `kesha ${quoted}/*.ogg`;
}

function failureExitCode(err: unknown): number {
  if (!(err instanceof KeshaError) || err.code !== "E_INVALID_ARG") return 1;
  if (err.origin === "cli") return exitCodeFor(err);
  return err.exitCode === 2 ? 2 : 1;
}

async function processFile(file: string, options: ProcessFileOptions, recorders: CommandSession): Promise<ProcessFileSuccess | ProcessFileFailure> {
  const { vadMode, timestamps, speakers, itn, wantsLangId, expectedLang, asr, reportProgress, server } = options;
  const { stats, diagnosticLog } = recorders;
  const wantsAudioLangId = wantsLangId && wantsAudioLanguage(asr);

  if (file === "-") {
    const err = new KeshaError("E_INVALID_ARG", "reading audio from stdin is not supported", {
      hint: SPECIAL_FILE_HINT,
    });
    stats.recordError("input", err, err.code);
    diagnosticLog.event("input.invalid", {
      command: "transcribe",
      error_code: err.code,
    });
    log.error(`${file}: ${errorMessage(err)}`);
    return { ok: false, error: { file, code: err.code, message: err.message }, exitCode: failureExitCode(err) };
  }

  if (!existsSync(file)) {
    const err = new KeshaError("E_INPUT_NOT_FOUND", "File not found", { hint: missingFileHint(file) });
    stats.recordError("input", err, err.code);
    diagnosticLog.event("input.missing", {
      command: "transcribe",
      error_code: err.code,
    });
    log.error(`${file}: ${errorMessage(err)}`);
    return { ok: false, error: { file, code: err.code, message: err.message }, exitCode: failureExitCode(err) };
  }

  if (isDirectoryPath(file)) {
    const err = new KeshaError("E_INVALID_ARG", "is a directory (expected an audio file)", {
      hint: `pass the audio files in it instead, e.g. ${folderGlobHint(file)}`,
    });
    stats.recordError("input", err, err.code);
    diagnosticLog.event("input.invalid", {
      command: "transcribe",
      error_code: err.code,
    });
    log.error(`${file}: ${errorMessage(err)}`);
    return { ok: false, error: { file, code: err.code, message: err.message }, exitCode: failureExitCode(err) };
  }

  if (isSpecialFilePath(file)) {
    const err = new KeshaError("E_INVALID_ARG", "is not a regular file (expected an audio file)", {
      hint: SPECIAL_FILE_HINT,
    });
    stats.recordError("input", err, err.code);
    diagnosticLog.event("input.invalid", {
      command: "transcribe",
      error_code: err.code,
    });
    log.error(`${file}: ${errorMessage(err)}`);
    return { ok: false, error: { file, code: err.code, message: err.message }, exitCode: failureExitCode(err) };
  }

  const warnings: string[] = [];
  const truncated = truncatedWavWarning(file);
  if (truncated) {
    warnings.push(truncated);
    log.warn(truncated);
  }

  const inputArtifact = artifactFromFile(file, "input_audio");
  if (inputArtifact) {
    stats.recordArtifact(inputArtifact);
    diagnosticLog.event("input.audio", {
      command: "transcribe",
      format: inputArtifact.format || null,
      sizeBucket: diagnosticSizeBucket(inputArtifact.sizeBytes),
    });
  }

  const startedAt = performance.now();
  let progress: ReturnType<typeof createPercentProgress> | null = null;
  const warn = (message: string) => {
    warnings.push(message);
    warnAboveProgress(progress, message);
  };
  // #1002: the bar sitting at 0% through a ~100 s diarization model load reads as a hang,
  // so the engine's progress has to land while it happens, not once the run is over.
  const showProgressLine = (line: string) => {
    if (log.quietEnabled) return;
    if (progress) progress.status(line);
    else process.stderr.write(`${line}\n`);
  };
  try {
    await validateTranscribeRequest({ vad: vadMode, timestamps, speakers, itn });
    progress = reportProgress
      ? createPercentProgress(`Transcribing ${file}`, {
          estimatedTotalMs: speakers ? 60 * 60 * 1000 : 30 * 60 * 1000,
        })
      : null;
    const transcript = await stats.timeStage("transcribe", () =>
      transcribeWithSegments(file, {
        vad: vadMode,
        timestamps,
        speakers,
        itn,
        asr,
        expectedLang,
        langId: wantsAudioLangId,
        server,
        onProgressLine: showProgressLine,
        onWarning: warn,
      }),
    );
    const { text, segments } = transcript;
    const transcriptDurationSeconds = estimateTranscriptDurationSeconds(segments);

    const { audioLanguage, textLanguage, lang, ranAudioLangId, transcribable } = await detectLanguages(file, text, {
      wantsLangId,
      wantsAudioLangId,
      expectedLang,
      warn,
      stats,
      transcriptDurationSeconds,
      preDetected: transcript.audioLanguage,
      engineRanLangId: transcript.langIdRan,
      asrModel: transcript.asr.model,
      cohere: transcript.cohere,
      asrModels: transcript.asrModels,
    });

    const sttTimeMs = Math.round(performance.now() - startedAt);
    const result: TranscribeResult = {
      file,
      text,
      lang,
      audioLanguage,
      textLanguage,
      asr: transcript.asr,
      sttTimeMs,
    };
    if (timestamps || speakers) {
      result.segments = segments;
    }
    if (warnings.length > 0) result.warnings = warnings;

    diagnosticLog.event("engine.exit", {
      command: "transcribe",
      status: "success",
      durationMs: sttTimeMs,
      segmentCount: segments.length,
      ranAudioLangId,
      ranTxtLangId: textLanguage !== undefined,
      asrModel: transcript.asr.model,
      asrReason: transcript.asr.reason ?? null,
      lang: lang || null,
      audioLang: audioLanguage?.code || null,
      audioConfidence: audioLanguage?.confidence ?? null,
    });
    progress?.finish(`Transcribed ${file}`);
    return { ok: true, result, transcribable };
  } catch (err: unknown) {
    progress?.stop();
    const code = err instanceof KeshaError ? err.code : "E_TRANSCRIBE_FAILED";
    const stderrText = errorMessage(err);
    stats.recordError("transcribe", err, code);
    diagnosticLog.event("engine.exit", {
      command: "transcribe",
      status: "failed",
      errorKind: "transcribe_failed",
      error_code: code,
    });
    log.error(`${file}: ${stderrText}`);
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: { file, code, message }, exitCode: failureExitCode(err) };
  }
}

/** `--verbose` diagnostics are stderr's whatever the format; stdout carries results only. */
function writeOutput(
  results: TranscribeResult[],
  errors: TranscribeErrorRecord[],
  format: ValidatedTranscribeArgs["outputFormat"],
  opts: { includeErrors: boolean; verbose: boolean; transcribable: ReadonlyMap<TranscribeResult, ReadonlySet<string> | undefined> },
): void {
  if (opts.verbose) process.stderr.write(formatVerboseDiagnostics(results));
  const errorEnvelope = (format === "json" || format === "toon") && opts.includeErrors;
  // #773: `[]` reads as "ran fine, nothing found" to a consumer ignoring the exit code.
  if (results.length === 0 && errors.length > 0 && !errorEnvelope) return;

  if (format === "json") {
    process.stdout.write(formatJsonOutput(results, opts.includeErrors ? errors : undefined));
  } else if (format === "toon") {
    process.stdout.write(formatToonOutput(results, opts.includeErrors ? errors : undefined));
  } else if (format === "transcript") {
    process.stdout.write(formatTranscriptOutput(results, (r) => opts.transcribable.get(r)));
  } else {
    process.stdout.write(formatTextOutput(results));
  }
}

/** The transcribe command, bound to the global flags dispatch resolved before citty. */
export const MAIN_VAD_ARGS = {
  vad: {
    type: "boolean",
    description: "Force Silero VAD preprocessing (kesha install --vad first). Without this, VAD auto-engages on audio ≥ 120s.",
    default: false,
  },
  "no-vad": {
    type: "boolean",
    description: "Skip VAD and transcribe the whole file in one pass; audio of 5 minutes or more (24 on CoreML) is refused. Incompatible with --speakers",
    default: false,
  },
} as const;

const BRIEF_HELP_DESCRIPTION =
  "Kesha Voice Kit listens and talks back: local speech for agents and scripts.\n" +
  'Try: kesha audio.ogg, or kesha say "hello"\n' +
  "\n" +
  "Commands:\n" +
  "  init      Interactive setup guide.\n" +
  "  install   Download engine and models.\n" +
  "  say       Synthesize speech from text.\n" +
  "  record    Record microphone audio.\n" +
  "  status    Inspect installed backend.\n" +
  "  doctor    Collect support diagnostics.\n" +
  "  mcp       Run an MCP server over stdio.\n" +
  "\n" +
  "All commands and flags: kesha --help --all";

const BRIEF_HELP_ARGS: ArgsDef = {
  json: { type: "boolean", description: "Output results as JSON" },
  format: { type: "string", description: "transcript | json | toon" },
  lang: { type: "string", description: "Expected language code, e.g. en" },
  timestamps: { type: "boolean", description: "Timestamped segments in JSON/TOON" },
  quiet: { type: "boolean", alias: "q", description: "Print only results and errors" },
};

/** What plain `kesha --help` renders; parsing still uses every flag of createMainCommand. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the result swaps in other args, which citty's invariant CommandDef cannot express.
export function briefMainUsage<T extends ArgsDef>(command: CommandDef<T>): CommandDef<any> {
  return { ...command, meta: { ...(command.meta as CommandMeta | undefined), description: BRIEF_HELP_DESCRIPTION }, args: BRIEF_HELP_ARGS };
}

export function createMainCommand(context: CliContext = { quiet: false, disableColor: false }) {
  return defineCommand({
    meta: {
      name: "kesha",
      version: packageVersion,
      description:
        "Kesha Voice Kit listens and talks back: local speech for agents and scripts.\n" +
        "\n" +
        "Examples:\n" +
        "  kesha audio.ogg          Transcribe an audio file.\n" +
        "  kesha --json audio.ogg   Transcribe with machine-readable output.\n" +
        '  kesha say "hello"        Speak text (text-to-speech).\n' +
        "  kesha init               Guided first-time setup.\n" +
        "\n" +
        "Commands:\n" +
        "  completions     Print shell completion script.\n" +
        "  doctor          Collect support diagnostics.\n" +
        "  init            Interactive setup guide for Kesha features.\n" +
        "  install         Download engine and models.\n" +
        "  logs            Manage local privacy-safe diagnostic logs.\n" +
        "  manpage         Print the kesha(1) manpage.\n" +
        "  mcp             Run an MCP server over stdio.\n" +
        "  record          Record microphone audio to a WAV file.\n" +
        "  status          Inspect installed backend.\n" +
        "  say             Synthesize speech from text.\n" +
        "  stats           Manage local anonymous performance stats.\n" +
        "  support-bundle  Create a redacted diagnostics archive.\n" +
        "  uninstall       Remove the engine, models and state Kesha wrote.\n",
    },
    args: {
      audio_file: {
        type: "positional",
        required: false,
        description: "Audio file(s) to transcribe",
      },
      json: {
        type: "boolean",
        description: "Output results as JSON",
        default: false,
      },
      toon: {
        type: "boolean",
        description: "Output results as TOON (compact, LLM-friendly encoding of the same data as --json)",
        default: false,
      },
      timestamps: {
        type: "boolean",
        description: "Include timestamped transcript segments in JSON/TOON output",
        default: false,
      },
      speakers: {
        type: "boolean",
        description:
          "Include speaker labels in segments. Needs --json/--toon and darwin-arm64; run `kesha install --diarize` first (it installs VAD too). Implies --timestamps, and engages VAD windowing at any duration (so it cannot be combined with --no-vad).",
        default: false,
      },
      itn: {
        type: "boolean",
        description:
          'Rewrite spoken-form numbers, money, dates and times to written form ("two hundred thirty two" -> "232"). English-only; other languages pass through unchanged.',
        default: false,
      },
      "include-errors": {
        type: "boolean",
        description: "With --json or --toon, output { results, errors } so scripts can read per-file failures without parsing stderr",
        default: false,
      },
      verbose: {
        type: "boolean",
        description: "Show language detection details",
        default: false,
      },
      format: {
        type: "string",
        description: "Output format: transcript | json | toon (long-form alias for --json / --toon)",
      },
      lang: {
        type: "string",
        description: "Expected language code, e.g. en or en-us (see docs/languages.md); warn if mismatch",
      },
      asr: {
        type: "string",
        description: "Speech model: parakeet | cohere | gigaam (default: KESHA_ASR, else picked by language; cohere and gigaam need kesha install --<model>)",
      },
      debug: {
        type: "boolean",
        description: "Trace engine subprocess calls on stderr (or KESHA_DEBUG=1)",
        default: false,
      },
      ...MAIN_VAD_ARGS,
      "no-server": {
        type: "boolean",
        description: "Transcribe in an Engine of its own even while `kesha serve` runs",
        default: false,
      },
      // quiet and no-color are resolved before citty in dispatch.ts (so they
      // apply to every command, not just transcribe); declared here only so they
      // appear in `kesha --help`.
      quiet: {
        type: "boolean",
        alias: "q",
        description: "Suppress progress output; print only results and errors",
        default: false,
      },
      "no-color": {
        type: "boolean",
        description: "Disable ANSI colors (also via NO_COLOR=1; auto-off when CI=true)",
        default: false,
      },
    },
    async run({ args, rawArgs }: { args: MainCommandArgs; rawArgs: string[] }) {
      if (args.debug) log.debugEnabled = true;
      const files = args._;

      const fmt = resolveOutputFormat({
        json: args.json,
        toon: args.toon,
        format: args.format,
      });
      if (!fmt.ok) {
        log.error(renderInvalidArg(fmt.error));
        process.exit(2);
      }

      const validated = validateTranscribeArgs(args, rawArgs, fmt);
      if (!validated.ok) {
        log.error(renderInvalidArg(validated.error));
        process.exit(2);
      }
      const { vadMode, outputFormat } = validated;
      const asr = resolveAsr(args.asr);

      if (files.length === 0) {
        log.error(renderInvalidArg("no input file"));
        process.stderr.write(`${USAGE_MESSAGE}\n`);
        process.exit(2);
      }

      if (
        !isEngineInstalled() &&
        process.stdin.isTTY &&
        process.stdout.isTTY &&
        process.stderr.isTTY &&
        files.every((f) => existsSync(f) && !isDirectoryPath(f)) &&
        (!args.speakers || canInstallDiarizeOnPlatform())
      ) {
        const modules = { vad: vadMode === "on", diarize: Boolean(args.speakers) };
        log.info(await renderInstallPlan(modules));
        if (await promptConfirm("Kesha needs these downloads before it can transcribe. Download them now?", true)) {
          await performInstall({ noCache: false, ttsLangs: [], ...modules });
        }
      }

      const wantsLangId = !!(args.lang || args.verbose || outputFormat !== "text");
      const reportProgress = shouldReportTranscribeProgress({
        stderrIsTty: process.stderr.isTTY === true,
        stdoutIsTty: process.stdout.isTTY === true,
        debugEnabled: log.isDebugEnabled(),
        quiet: context.quiet,
      });

      const { status, exitCode } = await runCommandSession(
        "transcribe",
        {
          itemCount: files.length,
          outputFormat,
          vadMode,
          timestamps: args.timestamps,
          speakers: args.speakers,
          itn: args.itn,
          includeErrors: args["include-errors"],
          hasExpectedLang: Boolean(args.lang),
        },
        async (session) => {
          const results: TranscribeResult[] = [];
          const transcribable = new Map<TranscribeResult, ReadonlySet<string> | undefined>();
          const errors: TranscribeErrorRecord[] = [];
          let exitCode = 0;

          for (const file of files) {
            const interrupted = pendingInterruption();
            if (interrupted) {
              log.error(`${file}: ${errorMessage(interrupted)}`);
              errors.push({ file, code: interrupted.code, message: interrupted.message });
              continue;
            }
            const outcome = await processFile(
              file,
              {
                vadMode,
                timestamps: args.timestamps,
                speakers: args.speakers,
                itn: args.itn,
                wantsLangId,
                expectedLang: args.lang,
                asr,
                reportProgress,
                server: !rawArgs.includes("--no-server") && args["no-server"] !== true,
              },
              session,
            );
            if (outcome.ok) {
              results.push(outcome.result);
              transcribable.set(outcome.result, outcome.transcribable);
            } else {
              errors.push(outcome.error);
              exitCode = Math.max(exitCode, outcome.exitCode);
            }
          }

          writeOutput(results, errors, outputFormat, {
            includeErrors: args["include-errors"],
            verbose: args.verbose,
            transcribable,
          });

          return {
            status: errors.length > 0 ? "failed" : "success",
            itemCount: files.length,
            exitCode: errors.length > 0 ? exitCode : undefined,
            finishFields: {
              itemCount: files.length,
              resultCount: results.length,
              errorCount: errors.length,
            },
          };
        },
      );

      if (status === "failed") {
        const signalExitCode = getPendingSignalExitCode();
        if (signalExitCode !== null) {
          await waitForPendingSignalCleanup();
          process.exit(signalExitCode);
        }
        process.exit(exitCode ?? 1);
      }
    },
  });
}

/** Package-root export kept for consumers importing `mainCommand`; the default-context binding. */
export const mainCommand = createMainCommand();
