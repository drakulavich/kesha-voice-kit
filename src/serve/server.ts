import { lstatSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { type AsrModel, wantsAudioLanguage } from "../asr-routing";
import { getDescribe, installationIdentity, SERVER_FILE_ROUTE, STDIN_LOOP_FEATURE } from "../engine";
import { KeshaError, SUPPORT_BUNDLE_HINT } from "../engine/events";
import { errorMessage } from "../error-utils";
import { engineAbortError } from "../process-tree";
import { transcribeWithSegments, wavSeconds } from "../transcribe";
import { type Answered, ResidentEngine, uploadFlags } from "./resident";
import { listenOnSocket } from "./socket";

export const DEFAULT_PORT = 9950;
/** OpenAI's own upload limit. */
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const FORM_OVERHEAD_BYTES = 64 * 1024;
const ENDPOINT = "/v1/audio/transcriptions";
const NO_FILE = "POST a form with the audio in `file`";

type InTurn = <T>(signal: AbortSignal, run: () => Promise<T>) => Promise<T>;

interface Serving {
  inTurn: InTurn;
  resident: ResidentEngine;
  /** The model uploads run on; undefined picks it by language. */
  asr?: AsrModel;
  /** Requests that have arrived and have no answer yet, those still sending their audio included. */
  open: number;
}

/** The Resident Engine when the Engine has the loop; an older Engine gets a cold Engine per request, as before. */
async function transcribeOnce(path: string, signal: AbortSignal, { resident, asr }: Serving, flags = uploadFlags(asr)): Promise<Answered> {
  const doc = await getDescribe({ signal });
  if (doc.features.includes(STDIN_LOOP_FEATURE)) return resident.transcribe(path, signal, flags);
  await resident.shutdown();
  const warnings: Answered["warnings"] = [];
  const onWarning = (message: string) => void warnings.push({ code: "W_GENERIC", message });
  const out = await transcribeWithSegments(path, { asr, langId: wantsAudioLanguage(asr), signal, onProgressLine: () => {}, onWarning });
  return { text: out.text, warnings, asr: { kind: "asr", ...out.asr, language: out.audioLanguage, cohere: out.cohere ?? "unsupported" } };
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

function logLine(source: "http" | "file", fields: string[], audio: number | null, waitMs: number, runMs: number): void {
  const length = audio === null ? "?" : `${audio.toFixed(1)}s`;
  process.stderr.write(`serve: ${source} ${fields.join(" ")} audio=${length} wait=${Math.round(waitMs)}ms run=${Math.round(runMs)}ms\n`);
}

/** `flags` come with a file from `kesha <file>`, which gets the Engine's whole answer; an upload gets OpenAI's. */
async function transcribeUpload(file: Blob & { name?: string }, signal: AbortSignal, serving: Serving, flags?: string[]): Promise<Response> {
  const source = flags ? "file" : "http";
  const dir = mkdtempSync(join(tmpdir(), "kesha-serve-"));
  const path = join(dir, `upload${audioExtension(file.name ?? "")}`);
  const queuedAt = performance.now();
  let startedAt: number | undefined;
  let audio: number | null = null;
  try {
    await Bun.write(path, file);
    audio = wavSeconds(path);
    const out = await serving.inTurn(signal, () => {
      startedAt = performance.now();
      return transcribeOnce(path, signal, serving, flags);
    });
    const fields = [`model=${out.asr?.model ?? "parakeet"}`];
    if (out.asr?.reason) fields.push(`reason=${out.asr.reason}`);
    if (out.asr?.language) fields.push(`lang=${out.asr.language.code}`);
    if (out.warnings.length > 0) fields.push(`warnings=${out.warnings.length}`);
    logLine(source, fields, audio, startedAt! - queuedAt, performance.now() - startedAt!);
    return Response.json(flags ? out : { text: out.text });
  } catch (err) {
    const coded = err instanceof KeshaError ? err : new KeshaError("E_INTERNAL", errorMessage(err), { hint: SUPPORT_BUNDLE_HINT });
    const end = performance.now();
    logLine(source, [`error=${coded.code}`], audio, (startedAt ?? end) - queuedAt, end - (startedAt ?? end));
    return errorResponse(coded.code === "E_BAD_AUDIO" ? 400 : 500, coded.message, coded.code);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `port` is null on the Unix socket, which has no host name to rebind and answers the `/api/` routes too. */
async function handle(req: Request, port: number | null, serving: Serving): Promise<Response> {
  if (req.headers.has("origin")) return errorResponse(403, "kesha serve refuses requests from web pages");
  const host = req.headers.get("host");
  if (port !== null && host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
    return errorResponse(403, `kesha serve answers Host 127.0.0.1:${port} or localhost:${port} only`);
  const pathname = new URL(req.url).pathname;
  if (port === null && req.method === "GET" && pathname === "/api/ps") return Response.json({ engine: serving.resident.ps() });
  if (port === null && req.method === "POST" && pathname === "/api/stop") return Response.json({ result: serving.resident.stop() });
  const fromCli = port === null && pathname === SERVER_FILE_ROUTE;
  if (req.method !== "POST" || !(fromCli || pathname === ENDPOINT)) return errorResponse(404, `kesha serve answers POST ${ENDPOINT} only`);
  if (fromCli && serving.open > 0) return errorResponse(409, "kesha serve is busy");
  serving.open++;
  try {
    return await (fromCli ? transcribeFile(req, serving) : transcribeRequest(req, serving));
  } finally {
    if (--serving.open === 0) serving.resident.idle();
  }
}

async function transcribeFile(req: Request, serving: Serving): Promise<Response> {
  const form = await req.formData();
  if (form.get("identity") !== installationIdentity()) return errorResponse(409, "kesha serve runs another Kesha, Engine or Model cache");
  return transcribeUpload(form.get("file") as File, req.signal, serving, JSON.parse(form.get("args") as string) as string[]);
}

async function transcribeRequest(req: Request, serving: Serving): Promise<Response> {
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
  asr?: AsrModel;
}

/** Listens on 127.0.0.1:`port` (0 picks a free one) and on the socket; throws what `Bun.serve` throws when it cannot bind. */
export async function startServer(port: number, opts: ServeOptions): Promise<Bun.Server<undefined>> {
  const resident = new ResidentEngine(opts.keepAliveMs);
  const serving: Serving = { resident, asr: opts.asr, inTurn: oneAtATime(), open: 0 };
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
