import { spawnSync } from "node:child_process";
import { existsSync, statSync, type Stats } from "node:fs";
import { errorMessage } from "./error-utils";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { installHint } from "./install-hint";
import { log } from "./log";
import { createLiveStatus } from "./progress";
import { defaultEngineBinPath, keshaCacheDir } from "./paths";
import { packageVersion } from "./package-info";
import { engineAbortError, interruptedRun, pendingInterruption } from "./process-tree";
import type { Answered } from "./serve/resident";
import { askServer, serveSocketPath } from "./serve/socket";
import { resolveStatePaths } from "./state-paths";
import { engineExitCause, engineSignal, runEngineProcess, spawnHint } from "./engine/spawn";
import {
  engineFailure,
  KeshaError,
  quoteInvalidLine,
  renderError,
  replaceEngineHint,
  SUPPORT_BUNDLE_HINT,
  type ErrorEvent,
  type AsrEvent,
} from "./engine/events";
import { MIN_ENGINE_VERSION, predatesMinimumEngine, readInstalledEngineVersion } from "./engine-version-marker";
import { describeToCapabilities, parseDescribe, protocolMismatch, validateArgv, type DescribeDocument, type EngineCapabilities } from "./engine/describe";

export type { EngineCapabilities };

/**
 * Capability-flag string for speaker diarization. Engine advertises this only
 * on darwin-arm64 builds with the `system_diarize` cargo feature (#199).
 * Mirrors `rust/src/transcribe/mod.rs::TRANSCRIBE_DIARIZE_FEATURE`.
 */
export const TRANSCRIBE_DIARIZE_FEATURE = "transcribe.diarize";

export interface LangDetectResult {
  code: string;
  confidence: number;
}

/**
 * One word of a segment, on the same file-relative clock as the segment, so a
 * word span always lies inside its segment.
 *
 * Times come from the ASR's own frame grid: they are quantised to 0.08 s, and
 * `end` is a per-token duration prediction rather than the next word's `start`,
 * so consecutive spans may overlap and do not partition the segment. `word` is
 * what the decoder emitted, punctuation attached (#720).
 *
 * `end >= start`, not `end > start` — a word clipped at the segment boundary can
 * be zero-width, because the duration head can predict past the end of its audio.
 */
export interface WordTiming {
  word: string;
  start: number;
  end: number;
}

export interface TranscriptionSegment {
  start: number;
  end: number;
  text: string;
  /** Speaker cluster id when `--speakers` was requested (#199). */
  speaker?: number;
  /** Per-word timings; absent on engines without `transcribe.words` (#720). */
  words?: WordTiming[];
}

export interface TranscriptionOutput {
  text: string;
  segments: TranscriptionSegment[];
}

/** `KESHA_ENGINE_BIN` overrides the default install path — used in dev and e2e tests. An empty string is treated as unset, not as "use ''". */
export function getEngineBinPath(): string {
  return process.env.KESHA_ENGINE_BIN || defaultEngineBinPath();
}

export function isEngineInstalled(): boolean {
  return existsSync(getEngineBinPath());
}

/** The E_ENGINE_SPAWN for a missing engine: it names the path looked at and the variable that chose it. */
export function engineMissingError(backend: string, ...installFlags: string[]): KeshaError {
  const cacheSource = resolveStatePaths().cacheDir.source;
  const hint = process.env.KESHA_ENGINE_BIN
    ? spawnHint()
    : cacheSource === "default"
      ? `bun add -g @drakulavich/kesha-voice-kit, then ${installHint(...installFlags)}`
      : `${cacheSource} is set; run \`${installHint(...installFlags)}\` to install there, or unset it`;
  return new KeshaError("E_ENGINE_SPAWN", `No ${backend} backend is installed: no kesha-engine at ${getEngineBinPath()}`, { hint });
}

export interface RunEngineOptions {
  signal?: AbortSignal;
  /** Text for the subprocess's stdin. Nothing a user typed may become an argv element: a NUL byte or a megabyte of it makes the spawn itself fail (#T1-1). */
  stdin?: string;
  /** Receives each progress line as the engine writes it, rather than once the run is
   *  over (#1002). Progress the caller takes delivery of this way is dropped from the
   *  returned `stderr`, so it is never shown a second time in the failure report. */
  onProgressLine?: (line: string) => void;
  /** Takes delivery of each warning in place of stderr, so the caller can both show it and keep it (#1581). */
  onWarning?: (message: string) => void;
  onAsr?: (event: AsrEvent) => void;
}

interface EngineRun {
  stdout: string;
  stderr: string;
  exitCode: number;
  signalCode: string | null;
  error: ErrorEvent | null;
  invalid: string[];
}

async function runEngine(args: string[], opts: RunEngineOptions = {}): Promise<EngineRun> {
  const run = await runEngineProcess(getEngineBinPath(), args, {
    stdio: [opts.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    stdin: opts.stdin,
    readStdout: (stream) => new Response(stream).text(),
    sinks: { onProgress: opts.onProgressLine, onWarn: opts.onWarning, onAsr: opts.onAsr },
    signal: opts.signal,
  });
  if (run.aborted) {
    log.debug(`aborted args=${JSON.stringify(args)}`);
    throw engineAbortError();
  }
  const interrupted = interruptedRun(run.exitCode);
  if (interrupted) throw interrupted;
  const { events } = run;
  const stderr = events.stderr.trim();
  // #275 D4: warnings reach the user on success; on failure they travel inside the KeshaError.
  if (run.exitCode === 0 && events.invalid.length === 0 && events.error === null && stderr.length > 0) process.stderr.write(`${stderr}\n`);
  return {
    stdout: run.stdout.trim(),
    stderr,
    exitCode: run.exitCode,
    signalCode: run.signalCode,
    error: events.error,
    invalid: events.invalid,
  };
}

/** The run failed and said so: a non-zero status, or an error event whatever the status. */
function reportedFailure(run: EngineRun): boolean {
  return run.exitCode !== 0 || run.error !== null;
}

/** `reportedFailure` plus a line that is not a protocol event — the strict form, for paths that throw. */
function failed(run: EngineRun): boolean {
  return reportedFailure(run) || run.invalid.length > 0;
}

function assertEngineSupported(binPath: string): void {
  const installed = readInstalledEngineVersion(binPath);
  if (installed === null || !predatesMinimumEngine(installed)) return;
  throw new KeshaError("E_ENGINE_PROTOCOL", `kesha-engine at ${binPath} is v${installed}; this CLI needs v${MIN_ENGINE_VERSION} or newer`, {
    hint: replaceEngineHint(),
    versionMismatch: true,
  });
}

let cachedDescribe: { identity: string; doc: DescribeDocument } | null = null;

/** ctime is part of it because utimes cannot set it back after a replacement that restores mtime (#1256, #1258). */
export function fileIdentity(binPath: string, st: Stats): string {
  return `${binPath}:${st.ino}:${st.size}:${st.ctimeMs}`;
}

/** The describe document of the installed engine, cached until the binary changes (#248). */
export async function getDescribe(opts: RunEngineOptions = {}): Promise<DescribeDocument> {
  const binPath = getEngineBinPath();
  let identity: string;
  try {
    identity = fileIdentity(binPath, statSync(binPath));
  } catch (err) {
    throw new KeshaError("E_ENGINE_SPAWN", `kesha-engine not found at ${binPath}: ${errorMessage(err)}`, {
      hint: spawnHint(),
    });
  }
  assertEngineSupported(binPath);
  if (cachedDescribe?.identity === identity) return cachedDescribe.doc;
  const run = await runEngine(["describe"], opts);
  let doc: DescribeDocument | null = null;
  if (run.exitCode === 0) {
    try {
      doc = parseDescribe(JSON.parse(run.stdout));
    } catch {
      doc = null;
    }
  }
  // An error event names the engine-side cause even when a document parsed alongside it (#1163).
  if (run.error) throw engineFailure("describe", run, run.exitCode);
  if (!doc) {
    throw new KeshaError("E_ENGINE_PROTOCOL", `kesha-engine at ${binPath} did not answer \`describe\``, {
      hint: replaceEngineHint(),
    });
  }
  const mismatch = protocolMismatch(doc, binPath);
  if (mismatch) throw mismatch;
  if (run.invalid.length > 0) throw engineFailure("describe", run, undefined);
  cachedDescribe = { identity, doc };
  return doc;
}

const MODELS_FEATURE = "models";

/** One component's install state; voice packs report each language on its own. */
type ModelState = boolean | Record<string, boolean>;

/** Keyed like `model-plan.json`, holding only the components the Engine's build uses. */
export type ModelStates = Record<string, ModelState>;

/** Install state from the Engine's own checks (#1677); null when `features` lacks `models`. */
export async function engineModelStates(features: string[], timeoutMs = ENGINE_PROBE_TIMEOUT_MS): Promise<ModelStates | null> {
  if (!features.includes(MODELS_FEATURE)) return null;
  const signal = AbortSignal.timeout(timeoutMs);
  let run: EngineRun;
  try {
    run = await runEngine(["models", "--json"], { signal });
  } catch (err) {
    if (!signal.aborted || !(err instanceof KeshaError) || err.code !== "E_INTERRUPTED") throw err;
    throw new KeshaError("E_ENGINE_PROTOCOL", `kesha-engine at ${getEngineBinPath()} did not answer \`models --json\` within ${timeoutMs / 1000}s`, {
      hint: replaceEngineHint(),
    });
  }
  if (failed(run)) throw engineFailure("models", run, run.exitCode);
  let components: unknown;
  try {
    components = (JSON.parse(run.stdout) as { components?: unknown }).components;
  } catch {
    components = undefined;
  }
  if (typeof components !== "object" || components === null) {
    throw new KeshaError("E_ENGINE_PROTOCOL", `kesha-engine at ${getEngineBinPath()} did not answer \`models --json\``, {
      hint: replaceEngineHint(),
    });
  }
  // A value of any other shape is dropped, so its component falls back to the CLI's own check.
  const isState = (v: unknown): v is ModelState =>
    typeof v === "boolean" || (typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "boolean"));
  return Object.fromEntries(Object.entries(components).filter(([, v]) => isState(v)));
}

/** Generous because macOS Gatekeeper can take several seconds to scan a freshly written binary on its first run. */
export const ENGINE_PROBE_TIMEOUT_MS = 15_000;

let unansweredDescribe: string | null = null;

function binaryIdentity(binPath: string): string {
  const st = statSync(binPath, { throwIfNoEntry: false });
  return st ? fileIdentity(binPath, st) : `${binPath}:missing`;
}

/** Capabilities view for the screens that predate `describe`; null when the engine cannot be read within the deadline. */
export async function getEngineCapabilities(timeoutMs = ENGINE_PROBE_TIMEOUT_MS): Promise<EngineCapabilities | null> {
  const binPath = getEngineBinPath();
  const identity = binaryIdentity(binPath);
  // `install --plan` probes twice; a binary that already let one deadline pass is not waited on again.
  if (unansweredDescribe === identity) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return describeToCapabilities(await getDescribe({ signal: controller.signal }));
  } catch (err) {
    if (!(err instanceof KeshaError)) throw err;
    if (controller.signal.aborted) {
      unansweredDescribe = identity;
      log.warn(
        `kesha-engine at ${binPath} did not answer \`describe\` within ${timeoutMs / 1000}s; ` +
          "continuing without its capabilities — re-run `kesha install` to replace it",
      );
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function validatedArgs(args: string[], opts: RunEngineOptions): Promise<string[]> {
  const { argv, warnings } = validateArgv(args, await getDescribe(opts));
  for (const warning of warnings) (opts.onWarning ?? log.warn)(warning);
  return argv;
}

/** VAD preprocessing selector.
 *  - `"auto"` (default): engine decides — VAD when audio ≥ 120 s and model installed
 *  - `"on"`: force VAD (requires `kesha install --vad`)
 *  - `"off"`: force full-file ASR for short/medium files; long audio fails early
 */
export type VadMode = "auto" | "on" | "off";

export interface TranscribeEngineOptions {
  vad?: VadMode;
  signal?: AbortSignal;
  /** Request speaker labels in transcript segments. Requires the engine to
   * advertise `transcribe.diarize` (darwin-arm64 only — see #199). */
  speakers?: boolean;
  /** Rewrite spoken-form numbers to written form. Requires the engine to
   * advertise `transcribe.itn` (#710). */
  itn?: boolean;
  /** See {@link RunEngineOptions.onProgressLine}. */
  onProgressLine?: (line: string) => void;
  /** See {@link RunEngineOptions.onWarning}. */
  onWarning?: (message: string) => void;
  /** The speech model; `auto` picks it by language, and only `auto` can pick GigaAM. */
  asr?: "auto" | "parakeet" | "cohere";
  /** The audio's language; it picks the model, and Cohere and GigaAM are told it. Only for an Engine with `transcribe.cohere` or `transcribe.gigaam`. */
  lang?: string;
  /** Ask the Engine for the audio language in its `asr` event. Only for an Engine with `transcribe.lang_id`. */
  langId?: boolean;
  /** Receives the model the Engine picked. */
  onAsr?: (event: AsrEvent) => void;
  /** Let a running `kesha serve` transcribe the file; anything but a success, an Engine of its own does. */
  server?: boolean;
}

function defaultDiarizeModelPath(): string {
  return join(keshaCacheDir(), "models", "diarize", "SortformerNvidiaLow_v2.mlpackage");
}

function hasDiarizeModelLayout(modelPath: string): boolean {
  return (
    existsSync(join(modelPath, "Manifest.json")) &&
    existsSync(join(modelPath, "Data", "com.apple.CoreML", "model.mlmodel")) &&
    existsSync(join(modelPath, "Data", "com.apple.CoreML", "weights", "0-weight.bin")) &&
    existsSync(join(modelPath, "Data", "com.apple.CoreML", "weights", "1-weight.bin"))
  );
}

function assertDiarizeModelInstalled(): void {
  const envPath = process.env.KESHA_DIARIZE_MODEL_PATH;
  if (envPath !== undefined) {
    if (existsSync(envPath)) return;
    throw new KeshaError("E_MODEL_MISSING", `speaker diarization requires a model path: KESHA_DIARIZE_MODEL_PATH set but path does not exist: ${envPath}`, {
      hint: `point KESHA_DIARIZE_MODEL_PATH at the model, or unset it and run \`${installHint("--diarize")}\``,
    });
  }

  const modelPath = defaultDiarizeModelPath();
  if (hasDiarizeModelLayout(modelPath)) return;
  throw new KeshaError("E_MODEL_MISSING", `speaker diarization requires a model path: diarization model not found at ${modelPath}`, {
    hint: `run \`${installHint("--diarize")}\` (or set KESHA_DIARIZE_MODEL_PATH)`,
  });
}

/** #768: `--speakers` forces VAD windowing, so the VAD model is a hard dependency. */
function assertVadModelInstalled(): void {
  const modelPath = join(keshaCacheDir(), "models", "silero-vad", "silero_vad.onnx");
  if (existsSync(modelPath)) return;
  throw new KeshaError(
    "E_MODEL_MISSING",
    `speaker diarization requires the VAD model: --speakers windows the audio with Silero VAD so each speech span can be labeled; VAD model not found at ${modelPath}`,
    { hint: `run \`${installHint("--vad")}\`` },
  );
}

/** Model files the engine will look for; the argv itself was already checked against the schema. */
export function assertSpeakerModelsInstalled(): void {
  assertDiarizeModelInstalled();
  assertVadModelInstalled();
}

function vadArg(vad: VadMode | undefined): string[] {
  if (vad === "on") return ["--vad"];
  if (vad === "off") return ["--no-vad"];
  return [];
}

/** Build the argv passed to `kesha-engine transcribe` (pure, unit-testable). */
export function buildTranscribeArgs(audioPath: string, opts: TranscribeEngineOptions, json = false): string[] {
  const args = ["transcribe", ...(json ? ["--json"] : []), ...vadArg(opts.vad)];
  if (opts.itn) args.push("--itn");
  if (json && opts.speakers) args.push("--speakers");
  if (opts.asr) args.push("--asr", opts.asr);
  if (opts.lang) args.push("--lang", opts.lang);
  if (opts.langId) args.push("--lang-id");
  args.push("--", audioPath);
  return args;
}

function hostIsVirtualMac(): boolean {
  return spawnSync("sysctl", ["-n", "kern.hv_vmm_present"], { encoding: "utf8" }).stdout?.trim() === "1";
}

/** CoreML transcription is unreliable without an Apple Neural Engine, which no virtualised Mac has (#1419); synthesis says the same (#742). */
export function withVirtualMacHint(err: KeshaError, platform: string = process.platform, isVirtualMac: () => boolean = hostIsVirtualMac): KeshaError {
  if (platform !== "darwin" || !err.message.includes("Swift bridge error") || !isVirtualMac()) return err;
  return new KeshaError(err.code, err.message, {
    exitCode: err.exitCode,
    stderr: err.stderr,
    origin: err.origin,
    hint: "this is a virtualised Mac with no Apple Neural Engine, where CoreML transcription is unreliable; transcribe on a physical Mac, or on Linux or Windows",
  });
}

function transcribeFailure(command: string, run: EngineRun): KeshaError {
  const failure = engineFailure(command, run, run.exitCode);
  const signal = run.error === null && run.invalid.length === 0 ? engineSignal(run.exitCode, run.signalCode) : null;
  if (!signal) return failure;
  return new KeshaError("E_INTERNAL", `kesha-engine ${command} was killed by ${signal}`, {
    exitCode: failure.exitCode,
    stderr: failure.stderr,
    origin: failure.origin,
    hint: SUPPORT_BUNDLE_HINT,
  });
}

export const STDIN_LOOP_FEATURE = "transcribe.stdin_loop";
export const SERVER_FILE_ROUTE = "/api/transcribe";
/** A dictation that arrives while a file runs waits for it. */
const MAX_SERVER_FILE_BYTES = 2 * 1024 * 1024;

/** What decides a transcript besides the audio and the flags; `kesha serve` refuses a file from another one. */
export function installationIdentity(): string {
  return JSON.stringify([packageVersion, binaryIdentity(getEngineBinPath()), keshaCacheDir(), homedir()]);
}

/** The run a `kesha serve` on this machine made of the file; null for anything but a success. */
async function runOnServer(args: string[], audioPath: string, opts: TranscribeEngineOptions): Promise<EngineRun | null> {
  const socket = serveSocketPath();
  const audio = Bun.file(audioPath);
  if (!opts.server || !socket || args.includes("--speakers") || log.isDebugEnabled() || audio.size > MAX_SERVER_FILE_BYTES) return null;
  if (!(await getDescribe()).features.includes(STDIN_LOOP_FEATURE)) return null;
  const form = new FormData();
  form.append("file", audio, basename(audioPath));
  form.append("args", JSON.stringify(args.slice(1, args.indexOf("--"))));
  form.append("identity", installationIdentity());
  const answer = (await askServer(socket, SERVER_FILE_ROUTE, "POST", form)) as Answered | null;
  const interrupted = pendingInterruption();
  if (interrupted) throw interrupted;
  if (!answer) return null;
  for (const warning of answer.warnings) opts.onWarning?.(warning.message);
  if (answer.asr) opts.onAsr?.(answer.asr);
  return { stdout: answer.text.trim(), stderr: "", exitCode: 0, signalCode: null, error: null, invalid: [] };
}

async function runTranscribe(audioPath: string, opts: TranscribeEngineOptions, json: boolean): Promise<string> {
  const args = await validatedArgs(buildTranscribeArgs(audioPath, opts, json), { signal: opts.signal, onWarning: opts.onWarning });
  if (json && opts.speakers) assertSpeakerModelsInstalled();
  const run =
    (await runOnServer(args, audioPath, opts)) ??
    (await runEngine(args, { signal: opts.signal, onProgressLine: opts.onProgressLine, onWarning: opts.onWarning, onAsr: opts.onAsr }));
  if (failed(run)) throw withVirtualMacHint(transcribeFailure(args[0] ?? "", run));
  return run.stdout;
}

export async function transcribeEngine(audioPath: string, opts: TranscribeEngineOptions = {}): Promise<string> {
  return runTranscribe(audioPath, opts, false);
}

/**
 * Validate an engine-supplied `words` array, or return `undefined` when the key is
 * absent or malformed. Unlike `start`/`end`/`text`, a garbled optional enrichment
 * must not cost the caller their transcript, so this drops rather than throws (#720).
 */
function parseWordTimings(raw: unknown): WordTiming[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const words: WordTiming[] = [];
  for (const entry of raw) {
    const w = entry as Record<string, unknown> | null;
    if (typeof w?.word !== "string" || typeof w.start !== "number" || typeof w.end !== "number") {
      return undefined;
    }
    words.push({ word: w.word, start: w.start, end: w.end });
  }
  return words;
}

export function parseTranscriptionOutput(stdout: string): TranscriptionOutput {
  const parsed = JSON.parse(stdout) as { text?: unknown; segments?: unknown } | null;
  if (typeof parsed?.text !== "string" || !Array.isArray(parsed?.segments)) {
    throw new KeshaError("E_INTERNAL", "Invalid transcription JSON returned by kesha-engine");
  }

  const segments = parsed.segments.map((segment: unknown): TranscriptionSegment => {
    const s = segment as Record<string, unknown>;
    if (typeof s.start !== "number" || typeof s.end !== "number" || typeof s.text !== "string") {
      throw new KeshaError("E_INTERNAL", "Invalid transcription segment returned by kesha-engine");
    }
    const out: TranscriptionSegment = { start: s.start, end: s.end, text: s.text };
    if (typeof s.speaker === "number") out.speaker = s.speaker;
    const words = parseWordTimings(s.words);
    if (words) out.words = words;
    return out;
  });

  return { text: parsed.text, segments };
}

export async function transcribeEngineWithSegments(audioPath: string, opts: TranscribeEngineOptions = {}): Promise<TranscriptionOutput> {
  const stdout = await runTranscribe(audioPath, opts, true);
  try {
    return parseTranscriptionOutput(stdout);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new KeshaError(err instanceof KeshaError ? err.code : "E_INTERNAL", `${message}: ${quoteInvalidLine(stdout)}`, {
      hint: SUPPORT_BUNDLE_HINT,
    });
  }
}

/** Either capture to a WAV or transcribe live — the Engine rejects both at once. */
export interface LiveAutoStopOptions {
  silenceMs: number;
  threshold: number;
  minSpeechMs: number;
}

export type RecordTarget = { live: true; autoStop?: LiveAutoStopOptions } | { live?: false; out: string };

/**
 * A live session catches SIGINT/SIGTERM, prints the transcript it has and then
 * exits 128+signal, so these two codes mean the run succeeded and was cancelled
 * — not that it failed (#962). `--out` installs no handler, so a signalled
 * capture really did lose its recording and still reports as a failure.
 */
const SIGNALLED_LIVE_EXIT_CODES = new Set([130, 143]);

export function buildRecordArgs(target: RecordTarget, maxSeconds: number): string[] {
  if (!target.live) return ["record", `--out=${target.out}`, "--max-seconds", String(maxSeconds)];
  const args = ["record", "--live", "--max-seconds", String(maxSeconds)];
  if (target.autoStop) {
    args.push(
      "--auto-stop",
      "--auto-stop-silence-ms",
      String(target.autoStop.silenceMs),
      "--auto-stop-threshold",
      String(target.autoStop.threshold),
      "--auto-stop-min-speech-ms",
      String(target.autoStop.minSpeechMs),
    );
  }
  return args;
}

/** Refuses a record argv the installed engine cannot serve before anything is spawned. */
export async function validateRecordRequest(target: RecordTarget, maxSeconds: number): Promise<void> {
  validateArgv(buildRecordArgs(target, maxSeconds), await getDescribe());
}

/**
 * Relays the engine's stdout byte for byte, ending any open status row first so a transcript cannot
 * land inside it. When the reader leaves (EPIPE), `onReaderLeft` fires once and the relay keeps
 * draining without writing, so the engine never blocks on a full pipe while it is being stopped.
 */
async function forwardStdout(stream: ReadableStream<Uint8Array>, status: { clear(): void }, onReaderLeft: () => void): Promise<void> {
  const reader = stream.getReader();
  let readerLeft = false;
  // Bun reports a stdout EPIPE through the write callback, never as a throw (#1001); the global guard swallows the event.
  const onWritten = (err?: Error | null) => {
    if (readerLeft || (err as NodeJS.ErrnoException | null)?.code !== "EPIPE") return;
    readerLeft = true;
    onReaderLeft();
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    if (readerLeft) continue;
    status.clear();
    process.stdout.write(value, onWritten);
  }
}

/**
 * The elapsed-second ticker, the one record event that repeats: it repaints a row rather than
 * stacking a line per second. Every other record progress event is announced once and must stay.
 * Deliberately matched on its rendered form — record's events carry no phase to key on, so a
 * reworded ticker degrades to one line per second rather than breaking (`recordTicksInPlace`).
 */
const RECORD_TICK = /^Listening\.\.\. \d+s$/;
/** The recording's outcome arrives as progress too; it is the result, so `--quiet` must not drop it (Exploratory S3-F2). */
const RECORD_OUTCOME = /^(Recorded .+ \(\d+ Hz, \d+ channels?, \d+ frames\)|No speech detected\.)$/;

export async function recordEngine(target: RecordTarget, maxSeconds: number): Promise<void> {
  const status = createLiveStatus();
  let run: Awaited<ReturnType<typeof runEngineProcess>>;
  try {
    // stdout is piped rather than inherited so the row can be closed before the engine's transcript
    // lands: the engine owned both streams and closed its own row until #1181 deleted the painter.
    run = await runEngineProcess(getEngineBinPath(), buildRecordArgs(target, maxSeconds), {
      stdio: ["inherit", "pipe", "pipe"],
      readStdout: (stream, proc) =>
        forwardStdout(stream, status, () => {
          // Nobody is reading the transcript any more, so the microphone has no reason to stay open (#1187).
          log.debug("stdout closed by the reader; stopping the recording");
          proc.kill("SIGTERM");
        }),
      sinks: {
        onProgress: (line) => {
          if (RECORD_TICK.test(line)) {
            status.update(line);
            return;
          }
          status.clear();
          if (RECORD_OUTCOME.test(line)) log.notice(line);
          else log.progress(line);
        },
        onWarn: (line) => {
          status.clear();
          log.warn(line);
        },
      },
    });
  } finally {
    status.clear();
  }
  const { exitCode, events } = run;
  // An interrupt is how a live recording normally ends, so its status is success and its stderr is not a failure.
  const signalled = target.live && SIGNALLED_LIVE_EXIT_CODES.has(exitCode);
  // A clean interrupt delivers the transcript and exits 128+signal saying nothing (rust/src/cli/record.rs:82),
  // so an error event beside that status is a real failure the signal must not excuse.
  if (events.error || events.invalid.length > 0) throw withVirtualMacHint(engineFailure("record", events, exitCode));
  // A silent non-zero exit named nothing, so it stays the operational 1 it has been since #1167.
  if (!signalled && exitCode !== 0) {
    throw new KeshaError("E_INTERNAL", engineExitCause("record", exitCode, run.signalCode), {
      exitCode: 1,
      stderr: events.stderr.trim(),
      hint: SUPPORT_BUNDLE_HINT,
    });
  }
}

export function parseLangResult(stdout: string): LangDetectResult | null {
  try {
    const parsed = JSON.parse(stdout) as { code?: unknown; confidence?: unknown };
    if (typeof parsed.code !== "string" || typeof parsed.confidence !== "number") {
      return null;
    }
    return { code: parsed.code, confidence: parsed.confidence };
  } catch {
    return null;
  }
}

export async function detectAudioLanguageEngine(audioPath: string, opts: RunEngineOptions = {}): Promise<LangDetectResult | null> {
  if (!isEngineInstalled()) return null;
  const run = await runEngine(["detect-lang", "--", audioPath], opts);
  // The tolerant form: a noisy onnxruntime warning must not blind a best-effort guess.
  if (reportedFailure(run)) {
    const crashed = !run.error && engineSignal(run.exitCode, run.signalCode) !== null;
    const cause = run.error ? renderError(run.error) : engineExitCause("detect-lang", run.exitCode, run.signalCode);
    const fix = crashed ? SUPPORT_BUNDLE_HINT : "run `kesha install` to reinstall the engine and its language-ID model.";
    (opts.onWarning ?? log.warn)(`Audio language detection failed: ${cause}\n  Fix: ${fix}`);
    return null;
  }
  return parseLangResult(run.stdout);
}

export async function detectTextLanguageEngine(text: string, opts: RunEngineOptions = {}, fallback = "the default voice"): Promise<LangDetectResult | null> {
  if (text.trim().length === 0) return null;
  if (!isEngineInstalled()) return null;
  assertEngineSupported(getEngineBinPath());
  const run = await runEngine(["detect-text-lang"], { ...opts, stdin: text });
  if (reportedFailure(run)) {
    const warning = textLangFailureWarning(run.stderr, process.platform, fallback);
    if (warning) (opts.onWarning ?? log.warn)(warning);
    return null;
  }
  return parseLangResult(run.stdout);
}

/**
 * Null off darwin, where text detection is unsupported by design and failing is expected.
 *
 * On darwin a failure means a broken `kesha-textlang` sidecar, and swallowing it routed
 * `kesha say` to the default voice with no hint that detection had stopped working (#770).
 */
export function textLangFailureWarning(stderr: string, platform: string = process.platform, fallback = "the default voice"): string | null {
  if (platform !== "darwin") return null;
  return (
    `Text language detection failed${stderr ? `: ${stderr}` : ""}\n` +
    `  Falling back to ${fallback}. Fix: run \`kesha install\` to reinstall the kesha-textlang sidecar.`
  );
}
