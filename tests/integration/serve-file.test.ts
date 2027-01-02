import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, truncateSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { wav } from "../helpers/loop-engine";
import { pidIsAlive, trackPid, waitForPidExit, waitForPidFile } from "../helpers/process";
import {
  answeredBy,
  calls,
  canListenOnLoopback,
  cliEnv,
  firstSpawn,
  kesha,
  killServers,
  post,
  ps,
  release,
  REPO,
  runKesha,
  type Serve,
  spawned,
  startServe,
  uploadsHeld,
} from "../helpers/serve";

afterEach(killServers);

async function audioFile(serve: Serve, tag: string, seconds = 1): Promise<string> {
  const path = join(serve.dir, `${tag}.wav`);
  await Bun.write(path, wav(seconds, tag));
  return path;
}

const cold = (serve: Serve) => calls(serve.dir).filter((line) => line.startsWith("cold "));

/** The run without what differs between any two runs. */
function comparable(run: { code: number; out: string; err: string }) {
  return { ...run, out: run.out.replace(/"sttTimeMs": \d+/, "") };
}

async function sameAsOwnEngine(serve: Serve, args: string[]): Promise<{ code: number; out: string; err: string }> {
  const served = await runKesha(args, serve.env);
  expect(cold(serve)).toEqual([]);
  expect(answeredBy(serve.dir)).toHaveLength(1);
  const own = await runKesha(["--no-server", ...args], serve.env);
  expect(cold(serve)).toHaveLength(1);
  expect(comparable(served)).toEqual(comparable(own));
  return served;
}

/** Starts `kesha <file>` and waits until the Resident Engine runs it. */
async function fileRuns(serve: Serve, tag: "held" | "hang") {
  const proc = Bun.spawn([process.execPath, "run", join(REPO, "src/cli-entry.ts"), await audioFile(serve, tag)], {
    cwd: REPO,
    env: serve.env,
    stdout: "pipe",
    stderr: "ignore",
  });
  trackPid(proc.pid);
  const pid = await firstSpawn(serve);
  await waitForPidFile(join(serve.dir, `${pid}.${tag}`));
  return { proc, pid, text: async () => (await new Response(proc.stdout).text()).trim() };
}

/** Uploads audio that keeps its Engine busy, and waits until that Engine, the second one, runs it. */
async function uploadRuns(serve: Serve, tag: "parting" | "hang", init: RequestInit = {}) {
  const answer = post(serve, wav(1, tag), init);
  const pid = await spawnNumber(serve, 2);
  await waitForPidFile(join(serve.dir, `${pid}.${tag}`));
  return { answer, pid };
}

async function spawnNumber(serve: Serve, n: number): Promise<number> {
  for (let i = 0; i < 200; i++) {
    const pid = spawned(serve.dir)[n - 1];
    if (pid) return pid;
    await Bun.sleep(25);
  }
  throw new Error(`Engine ${n} never spawned`);
}

/** Sends a file as `kesha <file>` does, but holds back the end of its body until `finish`. */
async function openFileRequest(serve: Serve, tag: string) {
  const script = 'import { installationIdentity } from "./src/engine"; console.log(installationIdentity());';
  const identity = Bun.spawnSync([process.execPath, "-e", script], { cwd: REPO, env: serve.env }).stdout.toString().trim();
  const form = new FormData();
  form.append("file", wav(1, tag), `${tag}.wav`);
  form.append("args", "[]");
  form.append("identity", identity);
  const encoded = new Response(form);
  const body = Buffer.from(await encoded.arrayBuffer());
  const socket = connect(serve.socket);
  const head = ["POST /api/transcribe HTTP/1.1", "Host: kesha", "Connection: close", `Content-Type: ${encoded.headers.get("content-type")}`];
  socket.write(`${[...head, `Content-Length: ${body.length}`].join("\r\n")}\r\n\r\n`);
  socket.write(body.subarray(0, 100));
  // The server has read those bytes by the time it answers requests sent after them.
  for (let i = 0; i < 2; i++) await ps(serve);
  return {
    finish: () => {
      socket.write(body.subarray(100));
      return text(socket);
    },
  };
}

type Row = [input: string, check: () => Promise<void>];

// The rows of the Examples tables in design.md of the changes file-over-serve-socket and serve-any-length.
const rows: Row[] = [
  [
    "kesha <file> twice",
    async () => {
      const serve = await startServe();
      const file = await audioFile(serve, "note");
      for (let i = 0; i < 2; i++) expect(await runKesha([file], serve.env)).toMatchObject({ code: 0, out: "текст note" });
      const [pid] = spawned(serve.dir);
      expect(calls(serve.dir)).toEqual([`spawn ${pid}`, `req ${pid} note`, `req ${pid} note`]);
      expect(serve.stderr()).toMatch(/serve: file model=gigaam reason=audio lang=ru audio=1\.0s/);
    },
  ],
  [
    "kesha <file> <file>",
    async () => {
      const serve = await startServe();
      const files = [await audioFile(serve, "one"), await audioFile(serve, "two")];
      expect((await runKesha(files, serve.env)).code).toBe(0);
      const [pid] = spawned(serve.dir);
      expect(calls(serve.dir)).toEqual([`spawn ${pid}`, `req ${pid} one`, `req ${pid} two`]);
    },
  ],
  ...[
    { flags: ["--json"], sent: "--asr auto" },
    { flags: ["--json", "--itn", "--vad", "--asr", "parakeet", "--lang", "ru"], sent: "--vad --itn --asr parakeet --lang ru" },
  ].map(({ flags, sent }): Row => [
    `kesha ${flags.join(" ")} <file>`,
    async () => {
      const serve = await startServe();
      const { out } = await sameAsOwnEngine(serve, [...flags, await audioFile(serve, "flags")]);
      expect(JSON.parse(out)[0].text).toBe(sent);
    },
  ]),
  [
    "an upload asks for no audio language",
    async () => {
      const serve = await startServe();
      expect(await post(serve, wav(1, "flags"))).toEqual({ status: 200, json: { text: "--asr auto" } });
    },
  ],
  [
    "KESHA_ASR=gigaam kesha serve, an upload, then kesha <file> without the variable",
    async () => {
      const serve = await startServe([], { KESHA_ASR: "gigaam" });
      expect(await post(serve, wav(1, "flags"))).toEqual({ status: 200, json: { text: "--asr gigaam" } });
      expect(serve.stderr()).toMatch(/serve: http model=gigaam reason=asked audio=1\.0s/);
      expect(await ps(serve)).toMatch(/\ngigaam {2}/);
      expect((await runKesha([await audioFile(serve, "flags")], { ...serve.env, KESHA_ASR: undefined })).out).toBe("--asr auto");
      expect(cold(serve)).toEqual([]);
    },
  ],
  [
    "an answer that carries a warning",
    async () => {
      const serve = await startServe();
      const { out, err } = await sameAsOwnEngine(serve, ["--json", await audioFile(serve, "warns")]);
      expect(err).toContain("the audio is quiet");
      expect(JSON.parse(out)[0].warnings).toContain("the audio is quiet");
    },
  ],
  [
    "--no-server and --debug",
    async () => {
      const serve = await startServe();
      const file = await audioFile(serve, "note");
      expect((await runKesha(["--no-server", file], serve.env)).out).toBe("текст note");
      expect((await runKesha(["--noServer", file], serve.env)).out).toBe("текст note");
      expect((await runKesha(["--debug", file], serve.env)).out).toBe("текст note");
      expect(calls(serve.dir)).toEqual(["cold note", "cold note", "cold note"]);
    },
  ],
  [
    "a file of 2,097,153 bytes",
    async () => {
      const serve = await startServe();
      const file = await audioFile(serve, "large", 66);
      truncateSync(file, 2_097_153);
      expect(await runKesha([file], serve.env)).toMatchObject({ code: 0, out: "текст large" });
      const [pid] = spawned(serve.dir);
      expect(calls(serve.dir)).toEqual([`spawn ${pid}`, `req ${pid} large`]);
    },
  ],
  [
    "a file of 128 MB and 1 byte is not sent",
    async () => {
      const serve = await startServe();
      serve.proc.kill("SIGINT");
      await serve.proc.exited;
      const sent: string[] = [];
      const server = Bun.serve({
        unix: serve.socket,
        maxRequestBodySize: 1024 ** 3,
        fetch: (req) => {
          sent.push(new URL(req.url).pathname);
          return new Response(null, { status: 409 });
        },
      });
      try {
        const file = await audioFile(serve, "note");
        truncateSync(file, 128 * 1024 * 1024 + 1);
        expect(await runKesha([file], serve.env)).toMatchObject({ code: 0, out: "текст note" });
        expect(sent).toEqual([]);
        truncateSync(file, 128 * 1024 * 1024);
        await runKesha([file], serve.env);
        expect(sent).toEqual(["/api/transcribe"]);
        expect(calls(serve.dir)).toEqual(["cold note", "cold note"]);
      } finally {
        await server.stop(true);
      }
    },
  ],
  [
    "an upload while kesha <file> runs",
    async () => {
      const serve = await startServe();
      const file = await fileRuns(serve, "held");
      expect(await post(serve, wav(1, "note"))).toEqual({ status: 200, json: { text: "текст note" } });
      const second = await spawnNumber(serve, 2);
      expect(answeredBy(serve.dir)).toEqual([file.pid, second]);
      expect(await waitForPidExit(second)).toBe(true);
      expect(pidIsAlive(file.pid)).toBe(true);
      release(serve);
      expect(await file.text()).toBe("текст held");
      expect(cold(serve)).toEqual([]);
    },
  ],
  [
    "an upload while the file is still being received",
    async () => {
      const serve = await startServe();
      const file = await openFileRequest(serve, "note");
      expect(await post(serve, wav(1, "flags"))).toEqual({ status: 200, json: { text: "--asr auto" } });
      const [second] = spawned(serve.dir);
      expect(await waitForPidExit(second!)).toBe(true);
      const answer = await file.finish();
      expect(answer).toStartWith("HTTP/1.1 200 ");
      expect(answer).toContain("текст note");
      const resident = await spawnNumber(serve, 2);
      expect(answeredBy(serve.dir)).toEqual([second!, resident]);
      expect(pidIsAlive(resident)).toBe(true);
    },
  ],
  [
    "two uploads at once while kesha <file> runs",
    async () => {
      const serve = await startServe();
      const file = await fileRuns(serve, "held");
      const uploads = await Promise.all([post(serve, wav(1, "slow")), post(serve, wav(1, "slow"))]);
      expect(uploads.map(({ json }) => json)).toEqual([{ text: "текст slow" }, { text: "текст slow" }]);
      const second = await spawnNumber(serve, 2);
      expect(answeredBy(serve.dir)).toEqual([file.pid, second, second]);
      release(serve);
      expect(await file.text()).toBe("текст held");
    },
  ],
  [
    "kesha <file> ends while an upload runs in the second Engine, then another upload",
    async () => {
      const serve = await startServe();
      const file = await fileRuns(serve, "held");
      const first = await uploadRuns(serve, "parting");
      release(serve);
      expect(await file.text()).toBe("текст held");
      const next = post(serve, wav(1, "note"));
      await uploadsHeld(serve, 2);
      process.kill(first.pid, "SIGTERM");
      expect(await first.answer).toEqual({ status: 200, json: { text: "текст parting" } });
      expect(await next).toEqual({ status: 200, json: { text: "текст note" } });
      expect(answeredBy(serve.dir)).toEqual([file.pid, first.pid, file.pid]);
    },
  ],
  [
    "Ctrl-C on kesha <file> beside an upload",
    async () => {
      const serve = await startServe();
      const file = await fileRuns(serve, "hang");
      const upload = await uploadRuns(serve, "parting");
      file.proc.kill("SIGINT");
      expect(await waitForPidExit(file.pid)).toBe(true);
      process.kill(upload.pid, "SIGTERM");
      expect(await upload.answer).toEqual({ status: 200, json: { text: "текст parting" } });
    },
  ],
  [
    "an upload's client disconnects beside kesha <file>",
    async () => {
      const serve = await startServe();
      const file = await fileRuns(serve, "held");
      const client = new AbortController();
      const upload = await uploadRuns(serve, "hang", { signal: client.signal });
      client.abort();
      await expect(upload.answer).rejects.toThrow();
      expect(await waitForPidExit(upload.pid)).toBe(true);
      release(serve);
      expect(await file.text()).toBe("текст held");
      expect(cold(serve)).toEqual([]);
    },
  ],
  [
    "kesha stop while kesha <file> and an upload run and another upload waits",
    async () => {
      const serve = await startServe();
      const file = await fileRuns(serve, "held");
      const first = await uploadRuns(serve, "parting");
      const waiting = post(serve, wav(1, "note"));
      await uploadsHeld(serve, 3);
      expect(await kesha("stop", serve.env)).toEqual({ code: 0, out: "stopped" });
      process.kill(first.pid, "SIGTERM");
      expect(await first.answer).toEqual({ status: 200, json: { text: "текст parting" } });
      expect(await waiting).toEqual({ status: 200, json: { text: "текст note" } });
      const third = await spawnNumber(serve, 3);
      expect(answeredBy(serve.dir)).toEqual([file.pid, first.pid, third]);
      release(serve);
      expect(await file.text()).toBe("текст held");
      expect(await waitForPidExit(file.pid)).toBe(true);
    },
  ],
  [
    "kesha stop when only the second Engine is loaded",
    async () => {
      const serve = await startServe();
      const file = await fileRuns(serve, "hang");
      const upload = await uploadRuns(serve, "parting");
      file.proc.kill("SIGINT");
      expect(await waitForPidExit(file.pid)).toBe(true);
      expect(await kesha("stop", serve.env)).toEqual({ code: 0, out: "stopped" });
      process.kill(upload.pid, "SIGTERM");
      expect(await upload.answer).toEqual({ status: 200, json: { text: "текст parting" } });
    },
  ],
  [
    "kesha <file> while an upload runs",
    async () => {
      const serve = await startServe();
      const upload = post(serve, wav(1, "parting"));
      const pid = await firstSpawn(serve);
      await waitForPidFile(join(serve.dir, `${pid}.parting`));
      expect(await runKesha([await audioFile(serve, "note")], serve.env)).toMatchObject({ code: 0, out: "текст note" });
      expect(cold(serve)).toEqual(["cold note"]);
      process.kill(pid, "SIGTERM");
      expect(await upload).toEqual({ status: 200, json: { text: "текст parting" } });
    },
  ],
  [
    "another KESHA_CACHE_DIR than the server's",
    async () => {
      const serve = await startServe();
      const other = join(serve.dir, "other");
      mkdirSync(other);
      expect((await runKesha([await audioFile(serve, "note")], { ...serve.env, KESHA_CACHE_DIR: other })).out).toBe("текст note");
      expect(calls(serve.dir)).toEqual(["cold note"]);
    },
  ],
  [
    "a file that is not audio",
    async () => {
      const serve = await startServe();
      const file = join(serve.dir, "notes.txt");
      writeFileSync(file, "just some notes");
      const run = await runKesha([file], serve.env);
      expect(run).toEqual(await runKesha(["--no-server", file], serve.env));
      expect(run.code).toBe(1);
      expect(run.err).toContain("E_BAD_AUDIO");
      expect(run.err).toContain(file);
    },
  ],
  [
    "the Resident Engine is killed by SIGKILL mid-run",
    async () => {
      const serve = await startServe();
      const running = runKesha([await audioFile(serve, "hang")], serve.env);
      const pid = await firstSpawn(serve);
      await waitForPidFile(join(serve.dir, `${pid}.hang`));
      process.kill(pid, "SIGKILL");
      expect(await running).toMatchObject({ code: 0, out: "текст hang" });
      expect(cold(serve)).toEqual(["cold hang"]);
    },
  ],
  [
    "Ctrl-C mid-run",
    async () => {
      const serve = await startServe();
      const file = await audioFile(serve, "hang");
      const proc = Bun.spawn([process.execPath, "run", join(REPO, "src/cli-entry.ts"), file], {
        cwd: REPO,
        env: serve.env,
        stdout: "ignore",
        stderr: "ignore",
      });
      trackPid(proc.pid);
      const pid = await firstSpawn(serve);
      await waitForPidFile(join(serve.dir, `${pid}.hang`));
      proc.kill("SIGINT");
      expect(await proc.exited).toBe(130);
      expect(await waitForPidExit(pid)).toBe(true);
      expect(cold(serve)).toEqual([]);
      expect(pidIsAlive(serve.proc.pid)).toBe(true);
      expect(await post(serve, wav(1, "next"))).toEqual({ status: 200, json: { text: "текст next" } });
    },
  ],
  [
    "POST /api/transcribe over TCP",
    async () => {
      const serve = await startServe();
      expect((await fetch(`${serve.url}/api/transcribe`, { method: "POST", body: new FormData() })).status).toBe(404);
    },
  ],
  [
    "no kesha serve",
    async () => {
      const serve = await startServe();
      const env = cliEnv(serve.dir, { KESHA_ENGINE_BIN: serve.env.KESHA_ENGINE_BIN });
      serve.proc.kill("SIGINT");
      await serve.proc.exited;
      expect(await runKesha([await audioFile(serve, "note")], env)).toMatchObject({ code: 0, out: "текст note" });
      expect(calls(serve.dir)).toEqual(["cold note"]);
    },
  ],
];

describe.skipIf(process.platform === "win32" || !canListenOnLoopback)(
  "kesha <file> with kesha serve running (needs a port on 127.0.0.1 and a Unix socket)",
  () => {
    test.each(rows)("%s", async (_input, check) => check(), 30_000);
  },
);
