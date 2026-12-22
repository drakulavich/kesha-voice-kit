import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { wav } from "../helpers/loop-engine";
import { pidIsAlive, trackPid, waitForPidExit, waitForPidFile } from "../helpers/process";
import {
  answeredBy,
  calls,
  canListenOnLoopback,
  cliEnv,
  firstSpawn,
  killServers,
  post,
  ps,
  REPO,
  runKesha,
  type Serve,
  spawned,
  startServe,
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

type Row = [input: string, check: () => Promise<void>];

// The rows of the Examples table in openspec/changes/archive/2026-12-22-file-over-serve-socket/design.md.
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
  ...[
    { flags: ["--json", "--timestamps"], sent: "--json --asr auto --lang-id" },
    { flags: ["--json", "--itn", "--vad", "--asr", "parakeet", "--lang", "ru"], sent: "--vad --itn --asr parakeet --lang ru --lang-id" },
  ].map(({ flags, sent }): Row => [
    `kesha ${flags.join(" ")} <file>`,
    async () => {
      const serve = await startServe();
      const { out } = await sameAsOwnEngine(serve, [...flags, await audioFile(serve, "flags")]);
      expect(JSON.parse(out)[0].text).toBe(sent);
    },
  ]),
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
    "an unknown model in KESHA_ASR with kesha serve and kesha <file>, and in --asr",
    async () => {
      const serve = await startServe();
      const file = await audioFile(serve, "note");
      for (const { args, KESHA_ASR, source } of [
        { args: ["serve", "--port", "0"], KESHA_ASR: "whisper", source: "KESHA_ASR" },
        { args: [file], KESHA_ASR: "whisper", source: "KESHA_ASR" },
        { args: ["--asr", "whisper", file], KESHA_ASR: undefined, source: "--asr" },
      ]) {
        const run = await runKesha(args, { ...serve.env, KESHA_ASR });
        expect(run).toMatchObject({ code: 2, out: "" });
        expect(run.err).toContain(`error [E_INVALID_ARG]: ${source} "whisper" is not a speech model; use parakeet, cohere or gigaam.`);
      }
      expect(calls(serve.dir)).toEqual([]);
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
    "--no-server, --debug and a file of 2,097,153 bytes",
    async () => {
      const serve = await startServe();
      const file = await audioFile(serve, "note");
      const limit = join(serve.dir, "limit.wav");
      const large = join(serve.dir, "large.wav");
      const bytes = Buffer.from(await wav(66, "large").arrayBuffer());
      writeFileSync(large, bytes.subarray(0, 2_097_153));
      writeFileSync(limit, bytes.subarray(0, 2_097_152));
      expect((await runKesha(["--no-server", file], serve.env)).out).toBe("текст note");
      expect((await runKesha(["--noServer", file], serve.env)).out).toBe("текст note");
      expect((await runKesha(["--debug", file], serve.env)).out).toBe("текст note");
      expect((await runKesha([large], serve.env)).out).toBe("текст large");
      expect(calls(serve.dir)).toEqual(["cold note", "cold note", "cold note", "cold large"]);
      await runKesha([limit], serve.env);
      expect(answeredBy(serve.dir)).toHaveLength(1);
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
