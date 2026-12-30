import { log } from "../log";

interface ProgressEvent {
  kind: "progress";
  phase?: string;
  message: string;
  pct?: number;
}
interface WarnEvent {
  kind: "warn";
  code: string;
  message: string;
}
export interface ErrorEvent {
  kind: "error";
  code: string;
  message: string;
  hint?: string;
}
export interface DebugEvent {
  kind: "debug";
  t_ms: number;
  event?: string;
  message: string;
  fields?: unknown;
}
const ASR_REASONS = ["asked", "lang", "audio", "text", "default"] as const;
/** Why the Engine ran a model: `--asr`, `--lang`, the detected audio language, the text of the first 10 seconds, or none of them. */
export type AsrReason = (typeof ASR_REASONS)[number];
/** The speech model `transcribe` picked, written once before it transcribes. */
export interface AsrEvent {
  kind: "asr";
  model: "parakeet" | "cohere" | "gigaam";
  /** Only when the Engine's own lang-id found a language. */
  language?: { code: string; confidence: number };
  cohere: "installed" | "missing" | "unsupported";
  /** Absent when the Engine gives one this CLI does not know. */
  reason?: AsrReason;
}
/** The voice `say --voice auto` spoke with, written once after a successful synthesis. */
interface VoiceEvent {
  kind: "voice";
  voice: string;
}
export type EngineEvent = ProgressEvent | WarnEvent | ErrorEvent | DebugEvent | AsrEvent | VoiceEvent;

export type ParsedLine = { ok: true; event: EngineEvent } | { ok: false; raw: string };

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** One stderr line of the protocol 4 event stream; anything else is reported as `raw`. */
export function parseEventLine(line: string): ParsedLine {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { ok: false, raw: line };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, raw: line };
  const o = parsed as Record<string, unknown>;
  if (o.kind === "asr") return parseAsrEvent(o, line);
  if (o.kind === "voice") return typeof o.voice === "string" ? { ok: true, event: { kind: "voice", voice: o.voice } } : { ok: false, raw: line };
  if (typeof o.message !== "string") return { ok: false, raw: line };
  const message = o.message;
  switch (o.kind) {
    case "progress": {
      if (o.pct !== undefined && (typeof o.pct !== "number" || !Number.isInteger(o.pct) || o.pct < 0 || o.pct > 100)) return { ok: false, raw: line };
      const event: ProgressEvent = { kind: "progress", message };
      const phase = optionalString(o.phase);
      if (phase !== undefined) event.phase = phase;
      if (o.pct !== undefined) event.pct = o.pct;
      return { ok: true, event };
    }
    case "warn":
      if (typeof o.code !== "string") return { ok: false, raw: line };
      return { ok: true, event: { kind: "warn", code: o.code, message } };
    case "error": {
      if (typeof o.code !== "string") return { ok: false, raw: line };
      const hint = optionalString(o.hint);
      return {
        ok: true,
        event: hint === undefined ? { kind: "error", code: o.code, message } : { kind: "error", code: o.code, message, hint },
      };
    }
    case "debug": {
      if (typeof o.t_ms !== "number") return { ok: false, raw: line };
      const event: DebugEvent = { kind: "debug", t_ms: o.t_ms, message };
      const name = optionalString(o.event);
      if (name !== undefined) event.event = name;
      if (o.fields !== undefined && o.fields !== null) event.fields = o.fields;
      return { ok: true, event };
    }
    default:
      return { ok: false, raw: line };
  }
}

function isAsrReason(value: unknown): value is AsrReason {
  return (ASR_REASONS as readonly unknown[]).includes(value);
}

function parseAsrEvent(o: Record<string, unknown>, line: string): ParsedLine {
  if (o.model !== "parakeet" && o.model !== "cohere" && o.model !== "gigaam") return { ok: false, raw: line };
  if (o.cohere !== "installed" && o.cohere !== "missing" && o.cohere !== "unsupported") return { ok: false, raw: line };
  const event: AsrEvent = { kind: "asr", model: o.model, cohere: o.cohere };
  if (o.language !== undefined) {
    const l = o.language as Record<string, unknown> | null;
    if (!l || typeof l.code !== "string" || typeof l.confidence !== "number") return { ok: false, raw: line };
    event.language = { code: l.code, confidence: l.confidence };
  }
  if (isAsrReason(o.reason)) event.reason = o.reason;
  return { ok: true, event };
}

/** The one place the human `error [CODE]: message` line is written. */
export function renderError(e: { code: string; message: string; hint?: string }): string {
  const line = `error [${e.code}]: ${e.message}`;
  return e.hint ? `${line}\n  hint: ${e.hint}` : line;
}

export function renderEvent(event: EngineEvent): string {
  switch (event.kind) {
    case "progress": {
      const line = event.phase ? `${event.phase}: ${event.message}` : event.message;
      return event.pct === undefined ? line : `${line} (${event.pct}%)`;
    }
    case "warn":
      return event.message;
    case "error":
      return renderError(event);
    case "debug":
      return `[debug/engine +${event.t_ms}ms] ${event.message}`;
    case "asr":
      return `speech model: ${event.model}`;
    case "voice":
      return `voice: ${event.voice}`;
  }
}

export type ErrorOrigin = "cli" | "engine";

export class KeshaError extends Error {
  readonly code: string;
  /** `"engine"` only through `engineFailure()`: the outcome of a spawn; everything the CLI raises itself is `"cli"`. */
  readonly origin: ErrorOrigin;
  readonly hint?: string;
  readonly exitCode?: number;
  readonly stderr?: string;
  /** True only for `protocolMismatch()`'s `E_ENGINE_PROTOCOL`: the engine answered `describe` with a coherent, wrong-version document, as opposed to nothing parseable at all. */
  readonly versionMismatch?: boolean;

  constructor(
    code: string,
    message: string,
    extra: { hint?: string; exitCode?: number; stderr?: string; versionMismatch?: boolean; origin?: ErrorOrigin } = {},
  ) {
    super(message);
    this.name = "KeshaError";
    this.code = code;
    this.origin = extra.origin ?? "cli";
    if (extra.hint !== undefined) this.hint = extra.hint;
    if (extra.exitCode !== undefined) this.exitCode = extra.exitCode;
    if (extra.stderr !== undefined) this.stderr = extra.stderr;
    if (extra.versionMismatch !== undefined) this.versionMismatch = extra.versionMismatch;
  }

  /** The coded line comes first unless the engine's transcript already renders it; the transcript follows. */
  render(): string {
    const transcript = this.stderr?.trim();
    if (!transcript) return renderError(this);
    const line = renderError(this).split("\n")[0] ?? "";
    if (!transcript.split("\n").some((l) => l === line)) return `${renderError(this)}\n${transcript}`;
    return this.hint && !transcript.includes(`  hint: ${this.hint}`) ? `${transcript}\n  hint: ${this.hint}` : transcript;
  }
}

let debugSink: ((event: DebugEvent) => void) | null = null;

/** The CLI installs its diagnostic-log session here for the life of a command; `null` falls back to `log.debug`. */
export function setEngineDebugSink(sink: ((event: DebugEvent) => void) | null): void {
  debugSink = sink;
}

export interface EventSinks {
  /** The second argument lets a caller route a percentage to a repainting row and a discrete step to the log. */
  onProgress?: (line: string, event: ProgressEvent) => void;
  /** Warnings on a minutes-long spawn are advice about what is happening now, so a sink renders them as they arrive. A warning taken this way is dropped from the returned `stderr`, so a later failure report cannot show it a second time. */
  onWarn?: (line: string, event: WarnEvent) => void;
  onAsr?: (event: AsrEvent) => void;
  onVoice?: (event: VoiceEvent) => void;
}

export interface StderrOutcome {
  /** Everything not delivered to a sink, rendered, one line each with a trailing newline. */
  stderr: string;
  error: ErrorEvent | null;
  /** Lines that were not events; the caller turns a non-empty list into `E_INTERNAL`. */
  invalid: string[];
}

/** Reads a protocol 4 stderr stream to EOF, accepting `\r\n`, delivering progress live. */
export async function readEvents(stream: ReadableStream<Uint8Array>, sinks: EventSinks = {}): Promise<StderrOutcome> {
  const outcome: StderrOutcome = { stderr: "", error: null, invalid: [] };
  const take = (raw: string) => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.length === 0) {
      // Mid-transcript, a blank line is prose to preserve; a leading/trailing one is a stray artifact.
      if (outcome.stderr.length > 0) outcome.stderr += "\n";
      return;
    }
    const parsed = parseEventLine(line);
    if (!parsed.ok) {
      outcome.invalid.push(line);
      outcome.stderr += `${line}\n`;
      return;
    }
    const event = parsed.event;
    if (event.kind === "debug") {
      if (debugSink) debugSink(event);
      else log.debug(renderEvent(event));
      return;
    }
    if (event.kind === "asr") {
      sinks.onAsr?.(event);
      return;
    }
    if (event.kind === "voice") {
      sinks.onVoice?.(event);
      return;
    }
    if (event.kind === "error") outcome.error = event;
    if (event.kind === "warn" && sinks.onWarn) {
      sinks.onWarn(renderEvent(event), event);
      return;
    }
    if (event.kind === "progress" && sinks.onProgress) {
      sinks.onProgress(renderEvent(event), event);
      return;
    }
    outcome.stderr += `${renderEvent(event)}\n`;
  };
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    let nl = pending.indexOf("\n");
    while (nl !== -1) {
      take(pending.slice(0, nl));
      pending = pending.slice(nl + 1);
      nl = pending.indexOf("\n");
    }
  }
  pending += decoder.decode();
  if (pending.length > 0) take(pending);
  return outcome;
}

/** Codes the CLI raises itself whose documented exit status is not the operational 1 (docs/errors.md). */
const CLI_EXIT_CODES: Record<string, number> = {
  E_INVALID_ARG: 2,
  E_TEXT_EMPTY: 2,
  E_TEXT_TOO_LONG: 5,
  E_INTERNAL: 4,
  E_INTERRUPTED: 130,
};

/** Process exit status for a failure: an engine-origin error exits with the subprocess's own status (4 when it left none), a CLI-origin one by its code; anything else is the uncoded 4. */
export function exitCodeFor(err: unknown): number {
  if (!(err instanceof KeshaError)) return 4;
  if (err.origin === "engine") return err.exitCode || 4;
  return err.exitCode ?? CLI_EXIT_CODES[err.code] ?? 1;
}

/** The fix for an engine that runs but is the wrong one: an override the user set is what to change (#1581). */
export function replaceEngineHint(): string {
  return process.env.KESHA_ENGINE_BIN
    ? "KESHA_ENGINE_BIN points at it; point it at a working engine, or unset it and run `kesha install`"
    : "run `kesha install` to fetch the engine this CLI expects";
}

const MAX_QUOTED_LINE_CHARS = 200;

export const SUPPORT_BUNDLE_HINT = "re-run with KESHA_DEBUG=1, then file a bug with the `kesha support-bundle` archive";

/** A library line can carry the user's whole input back, so the quote is bounded and the transcript no longer repeats it (#T1-14). */
function quoteInvalidLine(line: string): string {
  const chars = Array.from(line);
  return chars.length <= MAX_QUOTED_LINE_CHARS ? line : `${chars.slice(0, MAX_QUOTED_LINE_CHARS).join("")}…`;
}

/** One wording for an off-protocol line, whether it fails the run or only warns. */
export function offProtocolLine(command: string, line: string): string {
  return `kesha-engine ${command} wrote a line that is not a protocol event: "${quoteInvalidLine(line)}"`;
}

/** The KeshaError for a run that wrote a non-event line, reported an error event, or exited non-zero in silence; `stderr` is the transcript unless the caller substitutes one. */
export function engineFailure(command: string, outcome: StderrOutcome, exitCode: number | undefined, stderr = outcome.stderr.trim()): KeshaError {
  const extra = { exitCode, stderr, origin: "engine" as const };
  if (outcome.invalid.length > 0) {
    const rest = stderr
      .split("\n")
      .filter((line) => !outcome.invalid.includes(line))
      .join("\n")
      .trim();
    return new KeshaError("E_INTERNAL", offProtocolLine(command, outcome.invalid[0]!), {
      ...extra,
      stderr: rest,
      hint: `the engine and CLI may not match: run \`kesha install\`; if it persists, ${SUPPORT_BUNDLE_HINT}`,
    });
  }
  if (outcome.error) return new KeshaError(outcome.error.code, outcome.error.message, { ...extra, hint: outcome.error.hint });
  return new KeshaError("E_INTERNAL", `kesha-engine ${command} exited with code ${exitCode}`, {
    ...extra,
    hint: SUPPORT_BUNDLE_HINT,
  });
}
