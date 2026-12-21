#!/usr/bin/env bun
/**
 * Latency of `kesha serve` (openspec kesha-serve, task 3): posts 10 s and 60 s dictations built from a
 * fixture directory and prints p50 and p95 from the end of the upload to the answer, as a Markdown table.
 *
 * usage: bun scripts/serve-latency.ts <fixture-dir> [--runs 20]
 */

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LENGTHS = [10, 60];
const REPO = resolve(import.meta.dir, "..");

const [fixtureDir, ...rest] = process.argv.slice(2);
const runsIndex = rest.indexOf("--runs");
const runs = runsIndex === -1 ? 20 : Number(rest[runsIndex + 1]);
if (!fixtureDir || !Number.isInteger(runs) || runs < 1) {
  console.error("usage: bun scripts/serve-latency.ts <fixture-dir> [--runs 20]");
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
const server = Bun.spawn([process.execPath, "run", join(REPO, "src/cli-entry.ts"), "serve", "--port", "0"], { stderr: "pipe", stdout: "inherit" });
try {
  const stderr = server.stderr.getReader();
  const decoder = new TextDecoder();
  let log = "";
  /** The next stderr text matching `pattern`, from where the last read stopped. */
  async function next(pattern: RegExp): Promise<RegExpExecArray> {
    for (;;) {
      const match = pattern.exec(log);
      if (match) {
        log = log.slice(match.index + match[0].length);
        return match;
      }
      const { value, done } = await stderr.read();
      if (done) throw new Error(`kesha serve stopped:\n${log}`);
      log += decoder.decode(value, { stream: true });
    }
  }
  const url = `${(await next(/(http:\/\/127\.0\.0\.1:\d+\/v1)\n/))[1]}/audio/transcriptions`;

  console.log("| Audio | Model | Runs | p50 | p95 |\n|---|---|---|---|---|");
  for (const seconds of LENGTHS) {
    const audio = Bun.file(dictation(work, list, seconds));
    const post = async (): Promise<{ ms: number; model: string }> => {
      const body = new FormData();
      body.append("file", audio, "dictation.wav");
      // The body is in memory and the server is local, so sending it takes well under a millisecond of the total.
      const started = performance.now();
      const res = await fetch(url, { method: "POST", body });
      if (!res.ok) throw new Error(`${seconds} s dictation: HTTP ${res.status} ${await res.text()}`);
      await res.json();
      const ms = performance.now() - started;
      return { ms, model: (await next(/serve: http model=(\w+)[^\n]*\n/))[1]! };
    };
    // The first run also pays the OS's first load of the model files, which no later request does.
    await post();
    const results: Array<{ ms: number; model: string }> = [];
    for (let i = 0; i < runs; i++) results.push(await post());
    const sorted = results.map((r) => r.ms).sort((a, b) => a - b);
    const models = [...new Set(results.map((r) => r.model))].join(", ");
    console.log(`| ${seconds} s | ${models} | ${runs} | ${Math.round(percentile(sorted, 50))} ms | ${Math.round(percentile(sorted, 95))} ms |`);
  }
} finally {
  server.kill("SIGTERM");
  await server.exited;
  rmSync(work, { recursive: true, force: true });
}
