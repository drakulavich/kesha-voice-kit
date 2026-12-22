import { lstatSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { getDescribe } from "../engine";
import { KeshaError, SUPPORT_BUNDLE_HINT } from "../engine/events";
import { errorMessage } from "../error-utils";
import { engineAbortError } from "../process-tree";
import { transcribeWithSegments, wavSeconds } from "../transcribe";
import { ResidentEngine } from "./resident";
import { listenOnSocket } from "./socket";

export const DEFAULT_PORT = 9950;
/** OpenAI's own upload limit. */
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const FORM_OVERHEAD_BYTES = 64 * 1024;
const ENDPOINT = "/v1/audio/transcriptions";
const NO_FILE = "POST a form with the audio in `file`";
const STDIN_LOOP_FEATURE = "transcribe.stdin_loop";

type InTurn = <T>(signal: AbortSignal, run: () => Promise<T>) => Promise<T>;

interface Serving {
  inTurn: InTurn;
  resident: ResidentEngine;
}

function counted(inTurn: InTurn, onEmpty: () => void): InTurn {
  let inFlight = 0;
  return async (signal, run) => {
    inFlight++;
    try {
      return await inTurn(signal, run);
    } finally {
      if (--inFlight === 0) onEmpty();
    }
  };
}

/** The Resident Engine when the Engine has the loop; an older Engine gets a cold Engine per request, as before. */
async function transcribeOnce(
  path: string,
  signal: AbortSignal,
  resident: ResidentEngine,
): Promise<{ text: string; warnings: number; model: string; reason?: string; lang?: string }> {
  const doc = await getDescribe({ signal });
  if (doc.features.includes(STDIN_LOOP_FEATURE)) {
    const { text, warnings, asr } = await resident.transcribe(path, signal);
    return { text, warnings: warnings.length, model: asr?.model ?? "parakeet", reason: asr?.reason, lang: asr?.language?.code };
  }
  await resident.shutdown();
  let warnings = 0;
  const out = await transcribeWithSegments(path, { langId: true, signal, onProgressLine: () => {}, onWarning: () => void warnings++ });
  return { text: out.text, warnings, model: out.asr.model, reason: out.asr.reason, lang: out.audioLanguage?.code };
}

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
  return Response.json({ error: { message, code } }, { status });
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

async function transcribeUpload(file: Blob & { name?: string }, signal: AbortSignal, { inTurn, resident }: Serving): Promise<Response> {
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
      return transcribeOnce(path, signal, resident);
    });
    const fields = [`model=${out.model}`];
    if (out.reason) fields.push(`reason=${out.reason}`);
    if (out.lang) fields.push(`lang=${out.lang}`);
    if (out.warnings > 0) fields.push(`warnings=${out.warnings}`);
    logLine(fields, audio, startedAt! - queuedAt, performance.now() - startedAt!);
    return Response.json({ text: out.text });
  } catch (err) {
    const coded = err instanceof KeshaError ? err : new KeshaError("E_INTERNAL", errorMessage(err), { hint: SUPPORT_BUNDLE_HINT });
    const end = performance.now();
    logLine([`error=${coded.code}`], audio, (startedAt ?? end) - queuedAt, end - (startedAt ?? end));
    return errorResponse(coded.code === "E_BAD_AUDIO" ? 400 : 500, coded.message, coded.code);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `port` is null on the Unix socket, which has no host name to rebind and answers `/api/ps` and `/api/stop` too. */
async function handle(req: Request, port: number | null, serving: Serving): Promise<Response> {
  if (req.headers.has("origin")) return errorResponse(403, "kesha serve refuses requests from web pages");
  const host = req.headers.get("host");
  if (port !== null && host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
    return errorResponse(403, `kesha serve answers Host 127.0.0.1:${port} or localhost:${port} only`);
  const pathname = new URL(req.url).pathname;
  if (port === null && req.method === "GET" && pathname === "/api/ps") return Response.json({ engine: serving.resident.ps() });
  if (port === null && req.method === "POST" && pathname === "/api/stop") return Response.json({ result: serving.resident.stop() });
  if (req.method !== "POST" || pathname !== ENDPOINT) return errorResponse(404, `kesha serve answers POST ${ENDPOINT} only`);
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
  return transcribeUpload(file, req.signal, serving);
}

export interface ServeOptions {
  keepAliveMs: number;
  socketPath: string | null;
}

/** Listens on 127.0.0.1:`port` (0 picks a free one) and on the socket; throws what `Bun.serve` throws when it cannot bind. */
export async function startServer(port: number, opts: ServeOptions): Promise<Bun.Server<undefined>> {
  const resident = new ResidentEngine(opts.keepAliveMs);
  const serving: Serving = { resident, inTurn: counted(oneAtATime(), () => resident.idle()) };
  const tcp = startTcp(port, serving);
  const socketPath = opts.socketPath;
  let bound: number | null = null;
  try {
    if (socketPath !== null) {
      await listenOnSocket(socketPath, (req) => handle(req, null, serving));
      bound = lstatSync(socketPath).ino;
    }
  } catch (err) {
    void tcp.stop(true);
    throw err;
  }
  // The startup describe installed process-tree's SIGINT/SIGTERM handlers, which end in process.exit, so "exit" fires.
  // Only the socket this server bound: another server may have replaced it at the same path.
  const removeSocket = () => {
    if (socketPath && bound !== null && lstatSync(socketPath, { throwIfNoEntry: false })?.ino === bound) rmSync(socketPath, { force: true });
  };
  process.once("exit", removeSocket);
  return tcp;
}

function startTcp(port: number, serving: Serving): Bun.Server<undefined> {
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    // A cold Core ML load takes up to 35 s with nothing sent; Bun's default 10 s would drop the connection.
    idleTimeout: 0,
    maxRequestBodySize: MAX_AUDIO_BYTES + FORM_OVERHEAD_BYTES,
    fetch: (req, server) => handle(req, server.port!, serving),
  });
}
