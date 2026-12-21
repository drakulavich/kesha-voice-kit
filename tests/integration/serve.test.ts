import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { AsrEvent, EngineEvent, ErrorEvent } from "../../src/engine/events";
import { describeJson } from "../helpers/fake-engine";
import { trackPid, waitForPidExit, waitForPidFile } from "../helpers/process";
import { tempDir } from "../helpers/temp-dir";

const REPO = join(import.meta.dir, "..", "..");
const ENDPOINT = "/v1/audio/transcriptions";

const RUSSIAN_PICK = {
  kind: "asr",
  model: "gigaam",
  language: { code: "ru", confidence: 0.97 },
  cohere: "unsupported",
  reason: "audio",
} satisfies AsrEvent;

const BAD_AUDIO = {
  kind: "error",
  code: "E_BAD_AUDIO",
  message: "unsupported audio format: upload.txt; Kesha reads WAV, MP3, OGG, FLAC, M4A",
} satisfies ErrorEvent;

const ENGINE_WARNING = { kind: "warn", code: "W_TEST", message: "an Engine warning that must stay out of the log" } satisfies EngineEvent;

/** A body that is not a form: a check that reads the body first answers it 400, not 403. */
const NOT_A_FORM = { method: "POST", body: "not a form", headers: { "Content-Type": "text/plain" } };

/**
 * Behaves by the tag the test writes into the WAV's data: `hang` and `slow` write their pid to `<tag>.pid`, then
 * `hang` waits to be killed and `slow` takes 400 ms; every WAV that finishes gets the text `текст <tag>`. Anything that is not RIFF fails
 * as the real Engine does on a text file. Each transcribe appends `start`/`end` lines to `calls.log`.
 */
function writeEngine(dir: string): string {
  const path = join(dir, "kesha-engine");
  const calls = join(dir, "calls.log");
  writeFileSync(
    path,
    `#!${process.execPath}
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ features: ["transcribe.gigaam", "transcribe.lang_id"] }))});
  process.exit(0);
}
if (args[0] !== "transcribe") process.exit(2);
const audio = readFileSync(args[args.length - 1]);
appendFileSync(${JSON.stringify(calls)}, "start " + JSON.stringify(args.slice(1, -2)) + "\\n");
if (audio.toString("latin1", 0, 4) !== "RIFF") {
  console.error(${JSON.stringify(JSON.stringify(BAD_AUDIO))});
  process.exit(1);
}
const tag = /tag=(\\w+);/.exec(audio.toString("latin1", 44, 80))?.[1] ?? "none";
if (tag === "hang" || tag === "slow") writeFileSync(${JSON.stringify(dir)} + "/" + tag + ".pid", String(process.pid));
if (tag === "hang") await Bun.sleep(2 ** 31 - 1);
if (tag === "slow") await Bun.sleep(400);
console.error(${JSON.stringify(JSON.stringify(ENGINE_WARNING))});
console.error(${JSON.stringify(JSON.stringify(RUSSIAN_PICK))});
console.log("текст " + tag);
appendFileSync(${JSON.stringify(calls)}, "end " + tag + "\\n");
`,
  );
  chmodSync(path, 0o755);
  return path;
}

/** 16 kHz mono 16-bit PCM of `seconds`, its data opening with `tag=<tag>;`. */
function wav(seconds: number, tag: string): Blob {
  const dataBytes = Math.round(seconds * 32_000);
  const bytes = new Uint8Array(44 + dataBytes);
  const buf = Buffer.from(bytes.buffer);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVEfmt ", 8, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16_000, 24);
  buf.writeUInt32LE(32_000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  buf.write(`tag=${tag};`, 44, "latin1");
  return new Blob([bytes]);
}

function form(fields: Record<string, string | Blob>): FormData {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value === "string") body.append(name, value);
    else body.append(name, value, "audio.wav");
  }
  return body;
}

interface Running {
  proc: Bun.Subprocess<"ignore", "ignore", "pipe">;
  dir: string;
  /** Reads stderr until it holds `pattern`, and resolves with all of it; one caller at a time. */
  waitFor: (pattern: RegExp) => Promise<string>;
}

const running: Running[] = [];

afterEach(async () => {
  for (const server of running.splice(0)) {
    server.proc.kill("SIGKILL");
    await server.proc.exited;
  }
});

function spawnServe(args: string[], env: Record<string, string | undefined>, dir: string): Running {
  const proc = Bun.spawn([process.execPath, "run", join(REPO, "src/cli-entry.ts"), "serve", ...args], {
    cwd: REPO,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", HOME: dir, KESHA_CACHE_DIR: join(dir, "cache"), ...env },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  trackPid(proc.pid);
  const reader = proc.stderr.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const server: Running = {
    proc,
    dir,
    waitFor: async (pattern) => {
      while (!pattern.test(text)) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`kesha serve exited ${await proc.exited} before printing ${pattern}:\n${text}`);
        text += decoder.decode(value, { stream: true });
      }
      return text;
    },
  };
  running.push(server);
  return server;
}

/** A `kesha serve --port 0` on the fake Engine, ready to take requests. */
async function startServe(): Promise<Running & { url: string; port: number }> {
  const dir = tempDir("kesha-serve-");
  mkdirSync(join(dir, "tmp"));
  const server = spawnServe(["--port", "0"], { KESHA_ENGINE_BIN: writeEngine(dir), TMPDIR: join(dir, "tmp") }, dir);
  const port = Number(/http:\/\/127\.0\.0\.1:(\d+)\/v1\n/.exec(await server.waitFor(/http:\/\/127\.0\.0\.1:\d+\/v1\n/))![1]);
  return { ...server, port, url: `http://127.0.0.1:${port}` };
}

/** Resolves once the server holds `count` upload directories, or after 5 s with however many it holds. */
async function uploadDirs(dir: string, count: number): Promise<number> {
  const held = () => readdirSync(join(dir, "tmp")).filter((name) => name.startsWith("kesha-serve-")).length;
  for (let i = 0; i < 200 && held() !== count; i++) await Bun.sleep(25);
  return held();
}

function engineCalls(dir: string): string[] {
  const path = join(dir, "calls.log");
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : [];
}

async function post(url: string, body: FormData, init: RequestInit = {}): Promise<{ status: number; json: unknown }> {
  const res = await fetch(`${url}${ENDPOINT}`, { method: "POST", body, ...init });
  return { status: res.status, json: await res.json().catch(() => null) };
}

type Row = [input: string, check: () => Promise<void>];

// The rows of the Examples table in openspec/changes/kesha-serve/design.md, one for one.
const rows: Row[] = [
  [
    "POST /v1/audio/transcriptions, file = 3 s Russian WAV",
    async () => {
      const serve = await startServe();
      const res = await fetch(`${serve.url}${ENDPOINT}?api_key=query-secret-xyz`, {
        method: "POST",
        body: form({ file: wav(3, "ru"), model: "kesha", language: "en" }),
        headers: { Authorization: "Bearer sk-secret-token" },
      });
      expect({ status: res.status, json: await res.json() }).toEqual({ status: 200, json: { text: "текст ru" } });
      expect(engineCalls(serve.dir)).toEqual(['start ["--asr","auto","--lang-id"]', "end ru"]);
      const log = await serve.waitFor(/serve: http .*\n/);
      const lines = log.split("\n").filter((line) => line !== "" && !line.startsWith("kesha serve: listening"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^serve: http model=gigaam reason=audio lang=ru warnings=1 audio=3\.0s wait=\d+ms run=\d+ms$/);
      for (const secret of ["sk-secret-token", "query-secret-xyz", "текст"]) expect(log).not.toContain(secret);
    },
  ],
  [
    "same with response_format=text",
    async () => {
      const serve = await startServe();
      const res = await post(serve.url, form({ file: wav(3, "ru"), response_format: "text" }));
      expect(res).toEqual({ status: 400, json: { error: { message: "response_format text is not supported; use json" } } });
      expect(engineCalls(serve.dir)).toEqual([]);
    },
  ],
  [
    "no file field",
    async () => {
      const serve = await startServe();
      const res = await post(serve.url, form({ model: "kesha" }));
      expect(res).toEqual({ status: 400, json: { error: { message: "POST a form with the audio in `file`" } } });
      expect(engineCalls(serve.dir)).toEqual([]);
    },
  ],
  [
    "file of 26 MB",
    async () => {
      const serve = await startServe();
      const res = await post(serve.url, form({ file: wav((26 * 1024 * 1024) / 32_000, "big") }));
      expect(res.status).toBe(413);
      expect(engineCalls(serve.dir)).toEqual([]);
    },
  ],
  [
    "file of exactly 25 MiB, and of 25 MiB and one byte",
    async () => {
      const serve = await startServe();
      const limit = 25 * 1024 * 1024;
      expect(await post(serve.url, form({ file: wav((limit - 44) / 32_000, "edge") }))).toEqual({ status: 200, json: { text: "текст edge" } });
      expect((await post(serve.url, form({ file: wav((limit + 1 - 44) / 32_000, "over") }))).status).toBe(413);
      expect(engineCalls(serve.dir)).toEqual(['start ["--asr","auto","--lang-id"]', "end edge"]);
    },
  ],
  [
    "file that is not audio",
    async () => {
      const serve = await startServe();
      const res = await post(serve.url, form({ file: new Blob(["just some notes"]) }));
      expect(res).toEqual({ status: 400, json: { error: { message: BAD_AUDIO.message, code: "E_BAD_AUDIO" } } });
      expect(await serve.waitFor(/serve: http .*\n/)).toMatch(/serve: http error=E_BAD_AUDIO audio=\? wait=\d+ms run=\d+ms\n/);
    },
  ],
  [
    "any request with Origin: https://example.com",
    async () => {
      const serve = await startServe();
      const res = await post(serve.url, form({ file: wav(3, "ru") }), { headers: { Origin: "https://example.com" } });
      expect(res.status).toBe(403);
      const unread = await fetch(`${serve.url}${ENDPOINT}`, { ...NOT_A_FORM, headers: { ...NOT_A_FORM.headers, Origin: "https://example.com" } });
      expect(unread.status).toBe(403);
      expect(engineCalls(serve.dir)).toEqual([]);
    },
  ],
  [
    "Host: evil.example:9950",
    async () => {
      const serve = await startServe();
      const res = await post(serve.url, form({ file: wav(3, "ru") }), { headers: { Host: `evil.example:${serve.port}` } });
      expect(res.status).toBe(403);
      const unread = await fetch(`${serve.url}${ENDPOINT}`, { ...NOT_A_FORM, headers: { ...NOT_A_FORM.headers, Host: `evil.example:${serve.port}` } });
      expect(unread.status).toBe(403);
      expect(engineCalls(serve.dir)).toEqual([]);
      const local = await post(`http://localhost:${serve.port}`, form({ file: wav(1, "local") }));
      expect(local).toEqual({ status: 200, json: { text: "текст local" } });
    },
  ],
  [
    "GET /v1/models",
    async () => {
      const serve = await startServe();
      expect((await fetch(`${serve.url}/v1/models`)).status).toBe(404);
    },
  ],
  [
    "GET on the endpoint, and POST elsewhere",
    async () => {
      const serve = await startServe();
      expect((await fetch(`${serve.url}${ENDPOINT}`)).status).toBe(404);
      expect((await fetch(`${serve.url}/v1/models`, { method: "POST", body: form({ file: wav(1, "elsewhere") }) })).status).toBe(404);
      expect(engineCalls(serve.dir)).toEqual([]);
    },
  ],
  [
    "second upload while one runs",
    async () => {
      const serve = await startServe();
      const first = post(serve.url, form({ file: wav(1, "slow") }));
      await waitForPidFile(join(serve.dir, "slow.pid"));
      const second = post(serve.url, form({ file: wav(1, "fast") }));
      expect(await Promise.all([first, second])).toEqual([
        { status: 200, json: { text: "текст slow" } },
        { status: 200, json: { text: "текст fast" } },
      ]);
      expect(engineCalls(serve.dir).map((line) => line.replace(/^start .*/, "start"))).toEqual(["start", "end slow", "start", "end fast"]);
    },
  ],
  [
    "client closes while it waits",
    async () => {
      const serve = await startServe();
      const running = post(serve.url, form({ file: wav(1, "hang") })).catch(() => null);
      const enginePid = await waitForPidFile(join(serve.dir, "hang.pid"));
      const controller = new AbortController();
      const gone = post(serve.url, form({ file: wav(1, "gone") }), { signal: controller.signal }).catch(() => null);
      expect(await uploadDirs(serve.dir, 2)).toBe(2);
      controller.abort();
      await gone;
      expect(await uploadDirs(serve.dir, 1)).toBe(1);
      const next = post(serve.url, form({ file: wav(1, "next") }));
      process.kill(enginePid, "SIGKILL");
      await running;
      expect(await next).toEqual({ status: 200, json: { text: "текст next" } });
      expect(engineCalls(serve.dir).filter((line) => line.startsWith("start"))).toHaveLength(2);
    },
  ],
  [
    "client closes while its Engine runs",
    async () => {
      const serve = await startServe();
      const controller = new AbortController();
      const first = post(serve.url, form({ file: wav(1, "hang") }), { signal: controller.signal });
      const enginePid = await waitForPidFile(join(serve.dir, "hang.pid"));
      const second = post(serve.url, form({ file: wav(1, "next") }));
      controller.abort();
      await first.catch(() => {});
      expect(await waitForPidExit(enginePid)).toBe(true);
      expect(await second).toEqual({ status: 200, json: { text: "текст next" } });
    },
  ],
  [
    "Engine missing when kesha serve starts",
    async () => {
      const dir = tempDir("kesha-serve-missing-");
      const serve = spawnServe(["--port", "0"], { KESHA_ENGINE_BIN: undefined }, dir);
      expect(await serve.proc.exited).toBe(1);
      const stderr = await serve.waitFor(/E_ENGINE_SPAWN[\s\S]*\n$/);
      expect(stderr).toContain("kesha install");
      expect(stderr).not.toContain("http://127.0.0.1");
    },
  ],
  [
    "port 9950 already taken",
    async () => {
      const taken = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
      try {
        const dir = tempDir("kesha-serve-taken-");
        const serve = spawnServe(["--port", String(taken.port)], { KESHA_ENGINE_BIN: writeEngine(dir) }, dir);
        expect(await serve.proc.exited).toBe(2);
        expect(await serve.waitFor(/E_INVALID_ARG.*--port/)).not.toContain("/v1\n");
      } finally {
        taken.stop(true);
      }
    },
  ],
  [
    "Ctrl-C during a Transcription",
    async () => {
      const serve = await startServe();
      const pending = post(serve.url, form({ file: wav(1, "hang") })).catch(() => null);
      const enginePid = await waitForPidFile(join(serve.dir, "hang.pid"));
      serve.proc.kill("SIGINT");
      expect(await serve.proc.exited).toBe(130);
      expect(await waitForPidExit(enginePid)).toBe(true);
      await pending;
      expect(readdirSync(join(serve.dir, "tmp"))).toEqual([]);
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

describe.skipIf(process.platform === "win32" || !canListenOnLoopback)("kesha serve, the Examples of design.md (needs a port on 127.0.0.1)", () => {
  test.each(rows)("%s", async (_input, check) => check(), 30_000);

  const external = Object.values(networkInterfaces())
    .flat()
    .find((address) => address?.family === "IPv4" && !address.internal)?.address;
  test.skipIf(!external)(
    "nothing listens beyond 127.0.0.1 (needs a non-loopback IPv4 address)",
    async () => {
      const serve = await startServe();
      const outcome = await fetch(`http://${external}:${serve.port}/v1/models`).then(
        (res) => `answered ${res.status}`,
        (err: { code?: string }) => err.code,
      );
      expect(outcome).toBe("ECONNREFUSED");
    },
    30_000,
  );
});
