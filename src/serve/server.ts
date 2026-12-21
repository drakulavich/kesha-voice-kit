import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { KeshaError, SUPPORT_BUNDLE_HINT } from "../engine/events";
import { errorMessage } from "../error-utils";
import { engineAbortError } from "../process-tree";
import { transcribeWithSegments, wavSeconds } from "../transcribe";

export const DEFAULT_PORT = 9950;
/** OpenAI's own upload limit. */
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const FORM_OVERHEAD_BYTES = 64 * 1024;
const ENDPOINT = "/v1/audio/transcriptions";
const NO_FILE = "POST a form with the audio in `file`";
const CLIENT_ERRORS = new Set(["E_BAD_AUDIO", "E_INVALID_ARG", "E_INPUT_NOT_FOUND"]);

type InTurn = <T>(signal: AbortSignal, run: () => Promise<T>) => Promise<T>;

/** Runs one job at a time in arrival order; a job whose signal aborts while it waits leaves the line. */
function oneAtATime(): InTurn {
  let last: Promise<void> = Promise.resolve();
  return async (signal, run) => {
    const previous = last;
    let release!: () => void;
    last = new Promise<void>((resolve) => (release = resolve));
    try {
      await untilTurn(previous, signal);
      return await run();
    } finally {
      void previous.then(release);
    }
  };
}

function untilTurn(previous: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(engineAbortError());
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    void previous.then(() => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) abort();
      else resolve();
    });
  });
}

function errorResponse(status: number, message: string, code?: string): Response {
  return Response.json({ error: code === undefined ? { message } : { message, code } }, { status });
}

/** Only an extension of a few letters reaches the temp file's name, which the Engine reads the container from. */
function audioExtension(name: string): string {
  const ext = extname(name);
  return /^\.[a-z0-9]{1,5}$/i.test(ext) ? ext : "";
}

function logLine(fields: string[], audio: number | null, waitMs: number, runMs: number): void {
  const length = audio === null ? "?" : `${audio.toFixed(1)}s`;
  process.stderr.write(`serve: http ${fields.join(" ")} audio=${length} wait=${Math.round(waitMs)}ms run=${Math.round(runMs)}ms\n`);
}

async function transcribeUpload(file: Blob & { name?: string }, signal: AbortSignal, inTurn: InTurn): Promise<Response> {
  const dir = mkdtempSync(join(tmpdir(), "kesha-serve-"));
  const path = join(dir, `upload${audioExtension(file.name ?? "")}`);
  const queuedAt = performance.now();
  let startedAt: number | undefined;
  let audio: number | null = null;
  try {
    await Bun.write(path, file);
    audio = wavSeconds(path);
    const out = await inTurn(signal, () => {
      startedAt = performance.now();
      return transcribeWithSegments(path, { langId: true, signal, onProgressLine: () => {} });
    });
    const fields = [`model=${out.asr.model}`];
    if (out.asr.reason) fields.push(`reason=${out.asr.reason}`);
    if (out.audioLanguage) fields.push(`lang=${out.audioLanguage.code}`);
    logLine(fields, audio, startedAt! - queuedAt, performance.now() - startedAt!);
    return Response.json({ text: out.text });
  } catch (err) {
    const coded = err instanceof KeshaError ? err : new KeshaError("E_INTERNAL", errorMessage(err), { hint: SUPPORT_BUNDLE_HINT });
    const end = performance.now();
    logLine([`error=${coded.code}`], audio, (startedAt ?? end) - queuedAt, end - (startedAt ?? end));
    return errorResponse(CLIENT_ERRORS.has(coded.code) ? 400 : 500, coded.message, coded.code);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function handle(req: Request, port: number, inTurn: InTurn): Promise<Response> {
  // A web page always sends Origin; a Host other than ours is DNS rebinding.
  if (req.headers.has("origin")) return errorResponse(403, "kesha serve refuses requests from web pages");
  const host = req.headers.get("host");
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return errorResponse(403, `kesha serve answers Host 127.0.0.1:${port} only`);
  if (req.method !== "POST" || new URL(req.url).pathname !== ENDPOINT) return errorResponse(404, `kesha serve answers POST ${ENDPOINT} only`);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return errorResponse(400, NO_FILE);
  }
  const format = form.get("response_format");
  if (format !== null && format !== "json") return errorResponse(400, `response_format ${String(format)} is not supported; use json`);
  const file = form.get("file");
  if (!(file instanceof Blob)) return errorResponse(400, NO_FILE);
  if (file.size > MAX_AUDIO_BYTES) return errorResponse(413, `the audio is over ${MAX_AUDIO_BYTES / 1024 / 1024} MB`);
  return transcribeUpload(file, req.signal, inTurn);
}

/** Listens on 127.0.0.1:`port` (0 picks a free one); throws what `Bun.serve` throws when it cannot bind. */
export function startServer(port: number): Bun.Server<undefined> {
  const inTurn = oneAtATime();
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    // A cold Core ML load takes up to 35 s with nothing sent; Bun's default 10 s would drop the connection.
    idleTimeout: 0,
    maxRequestBodySize: MAX_AUDIO_BYTES + FORM_OVERHEAD_BYTES,
    fetch: (req, server) => handle(req, server.port!, inTurn),
  });
}
