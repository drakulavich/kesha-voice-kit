import { chmodSync, lstatSync, mkdirSync, rmSync } from "node:fs";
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
export async function askServer(path: string, route: string, method: "GET" | "POST" = "GET"): Promise<unknown> {
  try {
    const res = await fetch(`http://kesha${route}`, { unix: path, method });
    return await res.json();
  } catch {
    return null;
  }
}

/** Listens on `path`: a live socket there is another server, a dead one is removed, anything else is left alone. */
export async function listenOnSocket(path: string, fetchHandler: (req: Request) => Response | Promise<Response>): Promise<Bun.Server<undefined>> {
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH_BYTES) {
    throw new KeshaError("E_INVALID_ARG", `the socket path ${path} is over ${MAX_SOCKET_PATH_BYTES} bytes`, { hint: "set KESHA_HOME to a shorter directory" });
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  const bind = () => {
    const previous = process.umask(0o177);
    try {
      return Bun.serve({ unix: path, fetch: fetchHandler });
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
  if ((await askServer(path, "/api/ps")) !== null) {
    throw new KeshaError("E_INVALID_ARG", `another kesha serve listens on ${path}`, { hint: "stop it first, or run `kesha ps` to see it" });
  }
  rmSync(path, { force: true });
  return bind();
}
