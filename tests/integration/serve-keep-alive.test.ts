import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { wav, writeLoopEngine } from "../helpers/loop-engine";
import { pidIsAlive, trackPid, waitForPidExit, waitForPidFile } from "../helpers/process";
import { tempDir } from "../helpers/temp-dir";

const REPO = join(import.meta.dir, "..", "..");
const ENDPOINT = "/v1/audio/transcriptions";

function upload(blob: Blob): FormData {
  const body = new FormData();
  body.append("file", blob, "audio.wav");
  return body;
}

interface Serve {
  proc: Bun.Subprocess<"ignore", "ignore", "pipe">;
  dir: string;
  env: Record<string, string | undefined>;
  url: string;
  /** What the server has written to stderr so far. */
  stderr: () => string;
}

const servers: Serve[] = [];

afterEach(async () => {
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
});

function cliEnv(dir: string, extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    ...process.env,
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    HOME: dir,
    KESHA_HOME: dir,
    KESHA_CACHE_DIR: join(dir, "cache"),
    KESHA_KEEP_ALIVE: undefined,
    ...extra,
  };
}

function launch(args: string[], env: Record<string, string | undefined>): Bun.Subprocess<"ignore", "ignore", "pipe"> {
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

async function startServe(args: string[] = [], extra: Record<string, string | undefined> = {}, dir = tempDir("kesha-keep-")): Promise<Serve> {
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
  const serve: Serve = { proc, dir, env, url: `http://127.0.0.1:${port}`, stderr: () => text };
  servers.push(serve);
  return serve;
}

async function post(serve: Serve, blob: Blob, init: RequestInit = {}): Promise<{ status: number; json: unknown }> {
  const res = await fetch(`${serve.url}${ENDPOINT}`, { method: "POST", body: upload(blob), ...init });
  return { status: res.status, json: await res.json().catch(() => null) };
}

function calls(dir: string): string[] {
  const path = join(dir, "calls.log");
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : [];
}

function spawned(dir: string): number[] {
  return calls(dir)
    .filter((line) => line.startsWith("spawn "))
    .map((line) => Number(line.slice(6)));
}

/** The pid that answered each request, in order. */
function answeredBy(dir: string): number[] {
  return calls(dir)
    .filter((line) => line.startsWith("req "))
    .map((line) => Number(line.split(" ")[1]));
}

async function firstSpawn(serve: Serve): Promise<number> {
  for (let i = 0; i < 200; i++) {
    const [pid] = spawned(serve.dir);
    if (pid) return pid;
    await Bun.sleep(25);
  }
  throw new Error("no Engine spawned");
}

/** The server's stderr once it holds `text`, or after 2 s: the debug line travels on another pipe than the answer. */
async function stderrHas(serve: Serve, text: string): Promise<string> {
  for (const end = Date.now() + 2_000; !serve.stderr().includes(text) && Date.now() < end;) await Bun.sleep(10);
  return serve.stderr();
}

type Row = [input: string, check: () => Promise<void>];

// The rows of the Examples table in openspec/changes/serve-keep-alive/design.md that need no socket; the late-abort row and the clock are in tests/unit/serve-resident.test.ts.
const rows: Row[] = [
  [
    "kesha serve, then a 3 s Russian upload",
    async () => {
      const serve = await startServe();
      expect(await post(serve, wav(3, "ru"))).toEqual({ status: 200, json: { text: "текст ru" } });
    },
  ],
  [
    "a second upload within 5 min",
    async () => {
      const serve = await startServe();
      await post(serve, wav(1, "one"));
      expect(await post(serve, wav(1, "two"))).toEqual({ status: 200, json: { text: "текст two" } });
      expect(spawned(serve.dir)).toHaveLength(1);
    },
  ],
  [
    "no request for the keep-alive (KESHA_KEEP_ALIVE=1s)",
    async () => {
      const serve = await startServe([], { KESHA_KEEP_ALIVE: "1s" });
      await post(serve, wav(1, "one"));
      const [pid] = spawned(serve.dir);
      expect(await waitForPidExit(pid!)).toBe(true);
      expect(await post(serve, wav(1, "again"))).toEqual({ status: 200, json: { text: "текст again" } });
    },
  ],
  [
    "kesha serve --keep-alive 0, one upload",
    async () => {
      const serve = await startServe(["--keep-alive", "0"]);
      await post(serve, wav(1, "one"));
      expect(await waitForPidExit(spawned(serve.dir)[0]!)).toBe(true);
    },
  ],
  [
    "kesha serve --keep-alive 0, a second upload while the first runs",
    async () => {
      const serve = await startServe(["--keep-alive", "0"]);
      const first = post(serve, wav(1, "slow"));
      await waitForPidFile(join(serve.dir, `${await firstSpawn(serve)}.slow`));
      const second = post(serve, wav(1, "fast"));
      expect(await Promise.all([first, second])).toEqual([
        { status: 200, json: { text: "текст slow" } },
        { status: 200, json: { text: "текст fast" } },
      ]);
      const pids = answeredBy(serve.dir);
      expect(pids[0]).toBe(pids[1]);
      expect(await waitForPidExit(pids[0]!)).toBe(true);
    },
  ],
  [
    "kesha serve --keep-alive 5x",
    async () => {
      const dir = tempDir("kesha-keep-bad-");
      const proc = launch(["--keep-alive", "5x"], cliEnv(dir, { KESHA_ENGINE_BIN: writeLoopEngine(dir) }));
      expect(await proc.exited).toBe(2);
      const err = await new Response(proc.stderr).text();
      expect(err).toContain("E_INVALID_ARG");
      expect(err).toContain("--keep-alive 5x");
      expect(err).not.toContain("/v1\n");
    },
  ],
  [
    "a client disconnects while its request runs, another waits",
    async () => {
      const serve = await startServe();
      const controller = new AbortController();
      const first = post(serve, wav(1, "hang"), { signal: controller.signal }).catch(() => null);
      const pid = await firstSpawn(serve);
      await waitForPidFile(join(serve.dir, `${pid}.hang`));
      const second = post(serve, wav(1, "next"));
      controller.abort();
      await first;
      expect(await waitForPidExit(pid)).toBe(true);
      expect(await second).toEqual({ status: 200, json: { text: "текст next" } });
      expect(answeredBy(serve.dir).at(-1)).not.toBe(pid);
    },
  ],
  [
    "a client disconnects while waiting",
    async () => {
      const serve = await startServe();
      const first = post(serve, wav(1, "slow"));
      const pid = await firstSpawn(serve);
      await waitForPidFile(join(serve.dir, `${pid}.slow`));
      const controller = new AbortController();
      const gone = post(serve, wav(1, "gone"), { signal: controller.signal }).catch(() => null);
      controller.abort();
      await gone;
      expect(await first).toEqual({ status: 200, json: { text: "текст slow" } });
      expect(pidIsAlive(pid)).toBe(true);
      expect(calls(serve.dir)).not.toContain(`req ${pid} gone`);
    },
  ],
  [
    "the Engine is killed by SIGKILL mid-request",
    async () => {
      const serve = await startServe();
      const running = post(serve, wav(1, "hang"));
      const pid = await firstSpawn(serve);
      await waitForPidFile(join(serve.dir, `${pid}.hang`));
      process.kill(pid, "SIGKILL");
      const failed = await running;
      expect(failed.status).toBe(500);
      expect(failed.json).toEqual({ error: { code: "E_INTERNAL", message: expect.stringContaining("SIGKILL") } });
      expect(await post(serve, wav(1, "next"))).toEqual({ status: 200, json: { text: "текст next" } });
      expect(spawned(serve.dir)).toHaveLength(2);
    },
  ],
  [
    "the Engine dies while idle",
    async () => {
      const serve = await startServe();
      await post(serve, wav(1, "one"));
      const [pid] = spawned(serve.dir);
      process.kill(pid!, "SIGKILL");
      expect(await waitForPidExit(pid!)).toBe(true);
      expect(await post(serve, wav(1, "next"))).toEqual({ status: 200, json: { text: "текст next" } });
      expect(spawned(serve.dir)).toHaveLength(2);
    },
  ],
  [
    "kesha install replaces the Engine binary while an Engine is idle",
    async () => {
      const serve = await startServe();
      await post(serve, wav(1, "one"));
      const [old] = spawned(serve.dir);
      const bin = serve.env.KESHA_ENGINE_BIN!;
      writeFileSync(`${bin}.new`, readFileSync(bin));
      chmodSync(`${bin}.new`, 0o755);
      renameSync(`${bin}.new`, bin);
      expect(await post(serve, wav(1, "next"))).toEqual({ status: 200, json: { text: "текст next" } });
      expect(await waitForPidExit(old!)).toBe(true);
      expect(spawned(serve.dir)).toHaveLength(2);
    },
  ],
  [
    "the binary is overwritten in place and its mtime restored, Engine idle",
    async () => {
      const serve = await startServe();
      await post(serve, wav(1, "one"));
      const bin = serve.env.KESHA_ENGINE_BIN!;
      const before = statSync(bin);
      writeFileSync(bin, readFileSync(bin, "utf8").replace("process.exit(2)", "process.exit(3)"));
      utimesSync(bin, before.atime, before.mtime);
      expect(statSync(bin)).toMatchObject({ ino: before.ino, size: before.size });
      expect(await post(serve, wav(1, "next"))).toEqual({ status: 200, json: { text: "текст next" } });
      expect(spawned(serve.dir)).toHaveLength(2);
    },
  ],
  [
    "an Engine without transcribe.stdin_loop replaces the binary under an idle Engine, --keep-alive -1",
    async () => {
      const serve = await startServe(["--keep-alive", "-1"]);
      await post(serve, wav(1, "one"));
      const [old] = spawned(serve.dir);
      rmSync(serve.env.KESHA_ENGINE_BIN!);
      writeLoopEngine(serve.dir, ["transcribe.gigaam", "transcribe.lang_id"]);
      expect(await post(serve, wav(1, "next"))).toEqual({ status: 200, json: { text: "текст next" } });
      expect(calls(serve.dir)).toEqual([`spawn ${old}`, `req ${old} one`, `exit ${old}`, "cold next"]);
    },
  ],
  [
    "an upload that is not audio, then a valid one",
    async () => {
      const serve = await startServe();
      expect(await post(serve, new Blob(["just some notes"]))).toEqual({
        status: 400,
        json: { error: { code: "E_BAD_AUDIO", message: "unsupported audio format" } },
      });
      expect(await post(serve, wav(1, "next"))).toEqual({ status: 200, json: { text: "текст next" } });
      expect(spawned(serve.dir)).toHaveLength(1);
    },
  ],
  [
    "KESHA_DEBUG=1, one upload",
    async () => {
      const serve = await startServe([], { KESHA_DEBUG: "1" });
      expect(await post(serve, wav(1, "one"))).toEqual({ status: 200, json: { text: "текст one" } });
      const err = await stderrHas(serve, "library one");
      expect(err).toContain("[debug/engine +7ms] loop one");
      expect(err).toMatch(/\[debug \+\d+ms\] library one/);
      expect(err).not.toContain("warnings=");
    },
  ],
  [
    "an Engine without transcribe.stdin_loop",
    async () => {
      const dir = tempDir("kesha-keep-old-");
      const old = join(dir, "old");
      mkdirSync(old);
      const serve = await startServe([], { KESHA_ENGINE_BIN: writeLoopEngine(old, ["transcribe.gigaam", "transcribe.lang_id"]) }, dir);
      expect(await post(serve, wav(1, "old"))).toEqual({ status: 200, json: { text: "текст old" } });
      expect(calls(old)).toEqual(["cold old"]);
    },
  ],
  [
    "Ctrl-C with an idle Resident Engine",
    async () => {
      const serve = await startServe();
      await post(serve, wav(1, "one"));
      const [pid] = spawned(serve.dir);
      serve.proc.kill("SIGINT");
      expect(await serve.proc.exited).toBe(130);
      expect(await waitForPidExit(pid!)).toBe(true);
    },
  ],
];

const canListenOnLoopback = (() => {
  try {
    Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }).stop(true);
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(process.platform === "win32" || !canListenOnLoopback)("kesha serve keeps one Resident Engine (needs a port on 127.0.0.1)", () => {
  test.each(rows)("%s", async (_input, check) => check(), 30_000);
});
