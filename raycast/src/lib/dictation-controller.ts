import { join } from "node:path";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  IDLE_STOP_GRACE_MS,
  IDLE_WARN_MS,
  MAX_RECORDING_SECONDS,
  SILENCE_PEAK_THRESHOLD,
  SPEECH_RMS_THRESHOLD,
  transcribeTimeoutMs,
  WATCH_INTERVAL_MS,
  WORTH_KEEPING_SECONDS,
} from "./dictation-config";
import {
  notFoundMessage,
  probeEngineAvailability,
  resolveKeshaBin,
} from "./kesha-bin";
import type { EnginePreflightResult } from "./kesha-bin";
import { startKeshaTranscriber } from "./process-tasks";
import type {
  DictationControllerDeps,
  DictationPrefs,
  HelperTask,
  RunningTask,
} from "./dictation-types";

class SetupError extends Error {
  constructor(
    message: string,
    readonly hint: string,
  ) {
    super(message);
  }
}

/** One dictation, from the setup check to the delivered text. Never rejects: a failure goes to `showError`. */
export async function runDictation(
  prefs: DictationPrefs,
  deps: DictationControllerDeps,
): Promise<void> {
  let cancelled = false;
  let tempDir: string | null = null;
  // Set while the WAV is the only copy of what Maks said.
  let recording: string | null = null;
  let helper: HelperTask | null = null;
  let transcriber: RunningTask<string> | null = null;

  // Best-effort sweep of recordings kept by earlier failed sessions (#944);
  // fire-and-forget so it never delays the microphone.
  void deps.pruneOldRecordings();
  try {
    const kesha = await deps.resolveKesha(prefs.keshaBinPath);
    if (!kesha) throw new SetupError("kesha CLI not found.", notFoundMessage());
    const preflight = await deps.preflight(kesha);
    if (!preflight.ok) {
      throw new SetupError(
        preflightMessage(preflight.reason),
        preflight.hint ?? notFoundMessage(),
      );
    }

    tempDir = await deps.createTempDir();
    const audioPath = join(tempDir, "dictation.wav");
    const watch = createRecordingWatch({
      now: Date.now,
      warn: (on) => helper?.warn(on),
      stop: () => helper?.stop(),
    });
    helper = deps.startHelper(audioPath, {
      onOpen: watch.open,
      onLevel: watch.hear,
      onCancel: () => {
        cancelled = true;
        transcriber?.stop();
      },
    });
    const timer = setInterval(watch.check, WATCH_INTERVAL_MS);
    const capture = await helper.captured.finally(() => clearInterval(timer));
    if (capture.outcome !== "recorded" || cancelled) return;

    const seconds = watch.seconds();
    const nothingHeard = async () => {
      recording = null;
      await helper?.close();
      if (cancelled) return;
      await deps.notify(`No speech heard from ${capture.microphone}.`);
    };

    if (capture.peak <= SILENCE_PEAK_THRESHOLD) {
      if (seconds < WORTH_KEEPING_SECONDS) return await nothingHeard();
      throw new Error(
        `Recorded audio is silent. Check macOS Microphone permission for Raycast and the selected input device, ${capture.microphone}.`,
      );
    }
    recording = audioPath;

    transcriber = deps.startTranscriber(
      kesha,
      audioPath,
      transcribeTimeoutMs(seconds),
    );
    const text = (await transcriber.done).trim();
    if (cancelled) return;
    if (!text) {
      if (seconds < WORTH_KEEPING_SECONDS) return await nothingHeard();
      // Talking too quietly is the common cause, not a broken CLI (#943).
      throw new Error("No speech was detected in the recording.");
    }

    // The helper owns Esc until it is gone, so wait: the text may still be discarded.
    await helper.close();
    if (cancelled) return;
    await deps.saveTranscript(text);
    recording = null;
    await deps.copyToClipboard(text);
    const stoppedAfter = watch.stoppedAfter();
    if (stoppedAfter) {
      await deps.notify(
        `Stopped after ${stoppedAfter}. Text copied, not pasted.`,
      );
    } else if (!capture.canPaste) {
      await deps.notify(
        "Text copied. To paste it, allow Raycast in Accessibility settings.",
      );
    } else {
      await deps.paste(text);
    }
  } catch (err: unknown) {
    if (cancelled) return;
    // The capsule must not stay over the window with the error.
    void helper?.close();
    await deps.showError({
      message: err instanceof Error ? err.message : String(err),
      hint:
        err instanceof SetupError
          ? err.hint
          : recording
            ? keptAudioHint(recording)
            : undefined,
    });
  } finally {
    await helper?.close();
    if (tempDir && (cancelled || !recording)) {
      await deps.cleanupTempDir(tempDir);
    }
  }
}

export interface RecordingWatchDeps {
  now: () => number;
  warn: (on: boolean) => void;
  stop: () => void;
}

/** Ends a recording that is silent or too long. */
export function createRecordingWatch(deps: RecordingWatchDeps) {
  // Only speech moves the deadline, so a microphone that sends nothing still
  // lands on the idle stop instead of the cap.
  let startedAt = 0;
  let lastSpeechAt = 0;
  let opened = false;
  let heard = false;
  let warned = false;
  let stoppedAfter: string | null = null;

  const warn = (on: boolean) => {
    if (warned === on) return;
    warned = on;
    deps.warn(on);
  };
  const stop = (reason: string) => {
    stoppedAfter = reason;
    deps.stop();
  };

  const open = () => {
    opened = true;
    startedAt = lastSpeechAt = deps.now();
  };

  return {
    open,
    hear: (rms: number) => {
      if (!heard) {
        // Opening the microphone takes time that is not recorded.
        heard = true;
        open();
      }
      if (rms <= SPEECH_RMS_THRESHOLD) return;
      lastSpeechAt = deps.now();
      warn(false);
    },
    check: () => {
      // Not opened yet: macOS may still be asking for the permission.
      if (!opened || stoppedAfter) return;
      const silentMs = deps.now() - lastSpeechAt;
      if (silentMs >= IDLE_WARN_MS + IDLE_STOP_GRACE_MS) stop("silence");
      else if (deps.now() - startedAt >= MAX_RECORDING_SECONDS * 1000)
        stop(`${MAX_RECORDING_SECONDS / 60} minutes`);
      else warn(silentMs >= IDLE_WARN_MS);
    },
    seconds: () => (opened ? (deps.now() - startedAt) / 1000 : 0),
    /** Why the recording ended without Maks, or null when he stopped it. */
    stoppedAfter: () => stoppedAfter,
  };
}

// Names the surviving recording and a copy-paste CLI command so a failed
// transcription is recoverable instead of lost (#944).
export function keptAudioHint(audioPath: string): string {
  return [
    `Your recording was kept at ${audioPath}`,
    `Transcribe it from a terminal with: kesha "${audioPath}"`,
  ].join("\n");
}

const RECORDING_TEMP_PREFIX = "raycast-kesha-dictate-";
const RECORDING_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// A recording kept after a failed session (#944) has no owner to delete it, so
// prune week-old ones on the next start — the raycast analog of the engine's
// recovery-WAV prune (#965). The age cut protects a concurrent session's
// fresh temp dir.
export function staleRecordingDirs(
  entries: { name: string; mtimeMs: number }[],
  nowMs: number,
  maxAgeMs: number = RECORDING_MAX_AGE_MS,
): string[] {
  return entries
    .filter(
      (entry) =>
        entry.name.startsWith(RECORDING_TEMP_PREFIX) &&
        nowMs - entry.mtimeMs > maxAgeMs,
    )
    .map((entry) => entry.name);
}

export interface PruneRecordingsDeps {
  baseDir?: string;
  readdir?: (dir: string) => Promise<string[]>;
  stat?: (path: string) => Promise<{ mtimeMs: number }>;
  rm?: (
    path: string,
    options: { recursive: boolean; force: boolean },
  ) => Promise<void>;
  now?: () => number;
}

export async function pruneOldRecordings(
  deps: PruneRecordingsDeps = {},
): Promise<void> {
  const base = deps.baseDir ?? tmpdir();
  const readdirFn = deps.readdir ?? ((dir: string) => readdir(dir));
  const statFn = deps.stat ?? ((path: string) => stat(path));
  const rmFn =
    deps.rm ??
    ((path: string, options: { recursive: boolean; force: boolean }) =>
      rm(path, options));
  const nowMs = (deps.now ?? Date.now)();

  let names: string[];
  try {
    names = await readdirFn(base);
  } catch {
    return;
  }
  const candidates = names.filter((name) =>
    name.startsWith(RECORDING_TEMP_PREFIX),
  );
  const entries = await Promise.all(
    candidates.map(async (name) => {
      try {
        const info = await statFn(join(base, name));
        return { name, mtimeMs: info.mtimeMs };
      } catch {
        return null;
      }
    }),
  );
  const present = entries.filter(
    (entry): entry is { name: string; mtimeMs: number } => entry !== null,
  );
  await Promise.all(
    staleRecordingDirs(present, nowMs).map((name) =>
      rmFn(join(base, name), { recursive: true, force: true }),
    ),
  );
}

// Each reason has a different remedy, so the headline tracks it, not just the hint (#647).
function preflightMessage(reason: EnginePreflightResult["reason"]): string {
  switch (reason) {
    case "unusable":
      return "Kesha's engine is installed but not working.";
    case "contract":
      return "Kesha CLI and this extension are out of sync.";
    default:
      return "Kesha setup isn't finished yet.";
  }
}

export function createDefaultDictationDeps(
  adapter: Pick<
    DictationControllerDeps,
    | "startHelper"
    | "saveTranscript"
    | "copyToClipboard"
    | "paste"
    | "notify"
    | "showError"
  >,
): DictationControllerDeps {
  return {
    ...adapter,
    resolveKesha: resolveKeshaBin,
    preflight: (kesha) => probeEngineAvailability(kesha),
    createTempDir: () => mkdtemp(join(tmpdir(), RECORDING_TEMP_PREFIX)),
    cleanupTempDir: (dir) => rm(dir, { recursive: true, force: true }),
    pruneOldRecordings: () => pruneOldRecordings(),
    startTranscriber: (kesha, audioPath, timeoutMs) =>
      startKeshaTranscriber(kesha, audioPath, timeoutMs),
  };
}
