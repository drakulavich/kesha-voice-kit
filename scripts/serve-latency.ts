#!/usr/bin/env bun
/**
 * Latency of `kesha serve` (openspec kesha-serve, task 3): posts 10 s and 60 s dictations built from a
 * fixture directory and prints p50 and p95 from the start of sending the file to the answer, as a Markdown table.
 * `--stages` adds a traced pass on a server of its own: where the Engine spends a request, mean ms per stage.
 * `--limit` exits 1 when the 10 s p95 is over it.
 *
 * usage: bun scripts/serve-latency.ts <fixture-dir> [--runs 20] [--limit <ms>] [--stages]
 */

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const LENGTHS = [10, 60];
const LIMITED_SECONDS = 10;
const TRACED_RUNS = 5;
const STAGES = ["audio", "lang-id", "mel", "encoder", "decoder"];
const REPO = resolve(import.meta.dir, "..");
const USAGE = "usage: bun scripts/serve-latency.ts <fixture-dir> [--runs 20] [--limit <ms>] [--stages]";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { runs: { type: "string", default: "20" }, limit: { type: "string" }, stages: { type: "boolean", default: false } },
});
const fixtureDir = positionals[0];
const runs = Number(values.runs);
const limit = values.limit === undefined ? Infinity : Number(values.limit);
if (!fixtureDir || !Number.isInteger(runs) || runs < 1 || !(limit > 0)) {
  console.error(USAGE);
  process.exit(2);
}

/** The fixtures in `list` joined end to end, looped when short, cut to `seconds`, as the 16 kHz mono WAV Orca sends. */
function dictation(dir: string, list: string, seconds: number): string {
  const out = join(dir, `${seconds}s.wav`);
  const ffmpeg = Bun.spawnSync(
    ["ffmpeg", "-v", "error", "-y", "-stream_loop", "-1", "-f", "concat", "-safe", "0", "-i", list, "-t", String(seconds), "-ar", "16000", "-ac", "1", out],
    { stderr: "inherit" },
  );
  if (ffmpeg.exitCode !== 0) throw new Error(`ffmpeg failed to build the ${seconds} s dictation`);
  return out;
}

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

/** Starts `kesha serve`, hands `use` its endpoint and stderr, and stops it. `take` waits for every pattern and returns the text read since the last call. */
async function withServer(env: Record<string, string>, use: (url: string, take: (...patterns: RegExp[]) => Promise<string>) => Promise<void>): Promise<void> {
  const server = Bun.spawn([process.execPath, "run", join(REPO, "src/cli-entry.ts"), "serve", "--port", "0"], {
    env: { ...process.env, ...env },
    stderr: "pipe",
    stdout: "inherit",
  });
  try {
    const stderr = server.stderr.getReader();
    const decoder = new TextDecoder();
    let log = "";
    const take = async (...patterns: RegExp[]): Promise<string> => {
      while (!patterns.every((pattern) => pattern.test(log))) {
        const { value, done } = await stderr.read();
        if (done) throw new Error(`kesha serve stopped:\n${log}`);
        log += decoder.decode(value, { stream: true });
      }
      const taken = log;
      log = "";
      return taken;
    };
    const listening = /(http:\/\/127\.0\.0\.1:\d+\/v1)\n/;
    await use(`${listening.exec(await take(listening))![1]}/audio/transcriptions`, take);
  } finally {
    server.kill("SIGTERM");
    await server.exited;
  }
}

const SERVED = /serve: http model=(\w+)[^\n]*\n/;

async function post(url: string, audio: Bun.BunFile): Promise<number> {
  const body = new FormData();
  body.append("file", audio, "dictation.wav");
  const started = performance.now();
  const res = await fetch(url, { method: "POST", body });
  if (!res.ok) throw new Error(`${audio.name}: HTTP ${res.status} ${await res.text()}`);
  await res.json();
  return performance.now() - started;
}

const work = mkdtempSync(join(tmpdir(), "kesha-serve-latency-"));
const list = join(work, "list.txt");
writeFileSync(
  list,
  readdirSync(fixtureDir)
    .filter((name) => /\.(ogg|wav|mp3|m4a|flac)$/.test(name))
    .sort()
    .map((name) => `file '${resolve(fixtureDir, name)}'\n`)
    .join(""),
);
try {
  const dictations = LENGTHS.map((seconds) => ({ seconds, audio: Bun.file(dictation(work, list, seconds)) }));

  await withServer({ KESHA_DEBUG: "0" }, async (url, take) => {
    console.log("| Audio | Model | Runs | p50 | p95 |\n|---|---|---|---|---|");
    for (const { seconds, audio } of dictations) {
      // The first run also pays the OS's first load of the model files, which no later request does.
      await post(url, audio);
      await take(SERVED);
      const times: number[] = [];
      const models = new Set<string>();
      for (let i = 0; i < runs; i++) {
        times.push(await post(url, audio));
        models.add(SERVED.exec(await take(SERVED))![1]!);
      }
      times.sort((a, b) => a - b);
      const p95 = percentile(times, 95);
      console.log(`| ${seconds} s | ${[...models].join(", ")} | ${runs} | ${Math.round(percentile(times, 50))} ms | ${Math.round(p95)} ms |`);
      if (seconds === LIMITED_SECONDS && p95 > limit) {
        console.error(`the ${seconds} s p95, ${Math.round(p95)} ms, is over the limit of ${limit} ms`);
        process.exitCode = 1;
      }
    }
  });

  if (values.stages) {
    await withServer({ KESHA_DEBUG: "1" }, async (url, take) => {
      console.log(`\n| Audio | ${STAGES.join(" | ")} | rest of the Engine | outside the Engine |\n|---|${"---|".repeat(STAGES.length + 2)}`);
      const traced = /stage::request dt=[\d.]+ms\n/;
      for (const { seconds, audio } of dictations) {
        await post(url, audio);
        await take(SERVED, traced);
        const spent = new Map<string, number>();
        let total = 0;
        for (let i = 0; i < TRACED_RUNS; i++) {
          total += await post(url, audio);
          for (const [, stage, ms] of (await take(SERVED, traced)).matchAll(/stage::([\w-]+) dt=([\d.]+)ms/g)) {
            spent.set(stage!, (spent.get(stage!) ?? 0) + Number(ms));
          }
        }
        const stages = STAGES.map((stage) => spent.get(stage) ?? 0);
        const request = spent.get("request")!;
        const cells = [...stages, request - stages.reduce((a, b) => a + b, 0), total - request];
        console.log(`| ${seconds} s | ${cells.map((ms) => `${Math.round(ms / TRACED_RUNS)} ms`).join(" | ")} |`);
      }
    });
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
