import type { EnginePreflightResult, KeshaSpawn } from "./kesha-bin";

export interface RunningTask<T> {
  done: Promise<T>;
  stop: () => void;
}

/** What the helper reports when a recording ends; `busy` means that another session holds the lock. */
export type Capture =
  | {
      outcome: "recorded";
      peak: number;
      microphone: string;
      canPaste: boolean;
    }
  | { outcome: "cancelled" }
  | { outcome: "busy" };

export interface HelperHandlers {
  /** macOS has granted the microphone, and it starts to open. */
  onOpen: () => void;
  onLevel: (rms: number) => void;
  onCancel: () => void;
}

export interface HelperTask {
  captured: Promise<Capture>;
  /** Ends the recording; the capsule stays until `close`. */
  stop: () => void;
  warn: (on: boolean) => void;
  /** Takes the capsule away and resolves once the process is gone. */
  close: () => Promise<void>;
}

export interface DictationPrefs {
  keshaBinPath?: string;
  maxRecordingSeconds?: string;
}

export type DictationError = { message: string; hint?: string };

export interface DictationControllerDeps {
  resolveKesha: (preference: string | undefined) => Promise<KeshaSpawn | null>;
  preflight: (kesha: KeshaSpawn) => Promise<EnginePreflightResult>;
  createTempDir: () => Promise<string>;
  cleanupTempDir: (tempDir: string) => Promise<void>;
  pruneOldRecordings: () => Promise<void>;
  startHelper: (audioPath: string, handlers: HelperHandlers) => HelperTask;
  startTranscriber: (
    kesha: KeshaSpawn,
    audioPath: string,
    timeoutMs: number,
  ) => RunningTask<string>;
  saveTranscript: (text: string) => Promise<void>;
  copyToClipboard: (text: string) => Promise<void>;
  paste: (text: string) => Promise<void>;
  notify: (message: string) => Promise<void>;
  showError: (error: DictationError) => Promise<void>;
}
