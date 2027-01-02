import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeLoopEngine } from "./loop-engine";
import { pidIsAlive, trackPid } from "./process";
import { tempDir } from "./temp-dir";

export const REPO = join(import.meta.dir, "..", "..");
const ENDPOINT = "/v1/audio/transcriptions";

function upload(blob: Blob): FormData {
  const body = new FormData();
  body.append("file", blob, "audio.wav");
  return body;
}

export interface Serve {
  proc: Bun.Subprocess<"ignore", "ignore", "pipe">;
  dir: string;
  env: Record<string, string | undefined>;
  url: string;
  socket: string;
  /** What the server has written to stderr so far. */
  stderr: () => string;
}

const servers: Serve[] = [];

/** For `afterEach`: kills every server the test started, and their Engines. */
export async function killServers(): Promise<void> {
  for (const serve of servers.splice(0)) {
    serve.proc.kill("SIGKILL");
    await serve.proc.exited;
    for (const pid of spawned(serve.dir).filter(pidIsAlive)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Exited between the check and the kill.
      }
    }
  }
}

export function cliEnv(dir: string, extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    ...process.env,
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    HOME: dir,
    KESHA_HOME: dir,
    KESHA_CACHE_DIR: join(dir, "cache"),
    KESHA_KEEP_ALIVE: undefined,
    KESHA_ASR: undefined,
    ...extra,
  };
}

export function launch(args: string[], env: Record<string, string | undefined>): Bun.Subprocess<"ignore", "ignore", "pipe"> {
  const proc = Bun.spawn([process.execPath, "run", join(REPO, "src/cli-entry.ts"), "serve", "--port", "0", ...args], {
    cwd: REPO,
    env,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  trackPid(proc.pid);
  return proc;
}

export async function startServe(args: string[] = [], extra: Record<string, string | undefined> = {}, dir = tempDir("kesha-keep-")): Promise<Serve> {
  mkdirSync(join(dir, "tmp"), { recursive: true });
  const env = cliEnv(dir, { KESHA_ENGINE_BIN: writeLoopEngine(dir), TMPDIR: join(dir, "tmp"), ...extra });
  const proc = launch(args, env);
  const reader = proc.stderr.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!/http:\/\/127\.0\.0\.1:\d+\/v1\n/.test(text)) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`kesha serve exited ${await proc.exited}:\n${text}`);
    text += decoder.decode(value, { stream: true });
  }
  const port = /127\.0\.0\.1:(\d+)\/v1/.exec(text)![1];
  // Keep reading, so a server that logs a line per request never blocks on a full pipe.
  void (async () => {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) text += decoder.decode(chunk.value, { stream: true });
  })();
  const serve: Serve = { proc, dir, env, url: `http://127.0.0.1:${port}`, socket: join(dir, "serve.sock"), stderr: () => text };
  servers.push(serve);
  return serve;
}

export async function post(serve: Serve, blob: Blob, init: RequestInit = {}): Promise<{ status: number; json: unknown }> {
  const res = await fetch(`${serve.url}${ENDPOINT}`, { method: "POST", body: upload(blob), ...init });
  return { status: res.status, json: await res.json().catch(() => null) };
}

export async function runKesha(args: string[], env: Record<string, string | undefined>): Promise<{ code: number; out: string; err: string }> {
  const proc = Bun.spawn([process.execPath, "run", join(REPO, "src/cli-entry.ts"), ...args], { cwd: REPO, env, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, out: out.trim(), err };
}

export async function kesha(command: string, env: Record<string, string | undefined>): Promise<{ code: number; out: string }> {
  const { code, out } = await runKesha([command], env);
  return { code, out };
}

export function calls(dir: string): string[] {
  const path = join(dir, "calls.log");
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : [];
}

export function spawned(dir: string): number[] {
  return calls(dir)
    .filter((line) => line.startsWith("spawn "))
    .map((line) => Number(line.slice(6)));
}

/** The pid that answered each request, in order. */
export function answeredBy(dir: string): number[] {
  return calls(dir)
    .filter((line) => line.startsWith("req "))
    .map((line) => Number(line.split(" ")[1]));
}

/** The pid of the `n`-th Engine the server starts, once it has. */
export async function spawnNumber(serve: Serve, n: number): Promise<number> {
  for (let i = 0; i < 200; i++) {
    const pid = spawned(serve.dir)[n - 1];
    if (pid) return pid;
    await Bun.sleep(25);
  }
  throw new Error(`Engine ${n} never spawned`);
}

export const firstSpawn = (serve: Serve) => spawnNumber(serve, 1);

/** Lets the `held` request answer. */
export function release(serve: Serve): void {
  writeFileSync(join(serve.dir, "release"), "");
}

/** Waits until the server holds `count` uploads, running or waiting: each has a temp directory while it is served. */
export async function uploadsHeld(serve: Serve, count: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (readdirSync(join(serve.dir, "tmp")).filter((name) => name.startsWith("kesha-serve-")).length === count) return;
    await Bun.sleep(25);
  }
  throw new Error(`the server never held ${count} uploads`);
}

/** The server's stderr once it holds `text`, or after 2 s: the debug line travels on another pipe than the answer. */
export async function stderrHas(serve: Serve, text: string): Promise<string> {
  for (const end = Date.now() + 2_000; !serve.stderr().includes(text) && Date.now() < end;) await Bun.sleep(10);
  return serve.stderr();
}

export async function ps(serve: Serve): Promise<string> {
  return (await kesha("ps", serve.env)).out;
}

export const canListenOnLoopback = (() => {
  try {
    Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }).stop(true);
    return true;
  } catch {
    return false;
  }
})();
