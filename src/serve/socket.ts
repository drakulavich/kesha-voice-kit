import { lstatSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { KeshaError } from "../engine/events";
import { resolveStatePaths } from "../state-paths";

/** macOS `sun_path` holds 104 bytes with its terminator. */
const MAX_SOCKET_PATH_BYTES = 103;

export function serveSocketPath(): string | null {
  if (process.platform === "win32") return null;
  const stats = resolveStatePaths({ ...process.env, KESHA_STATS_DB: undefined }).statsDbPath.path;
  return `${dirname(stats)}/serve.sock`;
}

/** GET or POST to the running server's socket; null when nothing answers there. */
export async function askServer(path: string, route: string, method: "GET" | "POST" = "GET", body?: FormData): Promise<unknown> {
  try {
    // Bun gives up after 300 s by default, and a long file would then be transcribed twice.
    const init: BunFetchRequestInit & { timeout: false } = { unix: path, method, body, timeout: false };
    const res = await fetch(`http://kesha${route}`, init);
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** Whether a program accepts connections on the socket, whatever it speaks. */
async function isLive(path: string): Promise<boolean> {
  try {
    (await Bun.connect({ unix: path, socket: { data() {} } })).end();
    return true;
  } catch (err) {
    return (err as { code?: string }).code !== "ECONNREFUSED";
  }
}

/** Listens on `path`: a live socket there is another server, a dead one is removed, anything else is left alone. */
export async function listenOnSocket(path: string, fetchHandler: (req: Request) => Response | Promise<Response>): Promise<Bun.Server<undefined>> {
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH_BYTES) {
    throw new KeshaError("E_INVALID_ARG", `the socket path ${path} is over ${MAX_SOCKET_PATH_BYTES} bytes`, { hint: "set KESHA_HOME to a shorter directory" });
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const bind = () => {
    const previous = process.umask(0o177);
    try {
      return Bun.serve({
        unix: path,
        fetch: (req, server) => {
          // A cold model load outlasts Bun's 10 s default.
          server.timeout(req, 0);
          return fetchHandler(req);
        },
      });
    } finally {
      process.umask(previous);
    }
  };
  try {
    return bind();
  } catch (err) {
    if ((err as { code?: string }).code !== "EADDRINUSE") throw err;
  }
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (!found) return bind();
  if (!found.isSocket()) {
    throw new KeshaError("E_INVALID_ARG", `${path} is not a socket`, { hint: "move that file away, or set KESHA_HOME to another directory" });
  }
  const taken = () =>
    new KeshaError("E_INVALID_ARG", `another server listens on ${path}`, { hint: "stop it first; `kesha ps` shows whether it is kesha serve" });
  if (await isLive(path)) throw taken();
  rmSync(path, { force: true });
  try {
    return bind();
  } catch (err) {
    throw (err as { code?: string }).code === "EADDRINUSE" ? taken() : err;
  }
}
