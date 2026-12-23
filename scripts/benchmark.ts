#!/usr/bin/env bun
/**
 * The public-set speech-to-text benchmark, by the rules of #1830.
 *
 *   bun scripts/benchmark.ts --work <dir> --fleurs <dir> --sps-ru <dir> --sps-en <dir> --kesha <bin> [--smoke]
 *
 * <dir>/stock and <dir>/gigaam are KESHA_HOME directories installed beforehand; FLEURS audio is unpacked
 * next to each test.tsv into audio/test. Per-clip results hold transcripts and stay in <dir>, never in the repository.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, parse, resolve } from "node:path";
import { parseArgs } from "node:util";
import { alive, cleanEnv, run } from "./benchmark-run";
import { score, speedTables, type Clip, type Timing } from "./benchmark-score";
import { fleursClips, speedSample, spsClips, type SetClip } from "./benchmark-sets";

const { values: args } = parseArgs({
  options: {
    work: { type: "string" },
    fleurs: { type: "string" },
    "sps-ru": { type: "string" },
    "sps-en": { type: "string" },
    kesha: { type: "string" },
    smoke: { type: "boolean", default: false },
  },
});
const need = (name: keyof typeof args) => {
  const value = args[name];
  if (typeof value !== "string") throw new Error(`--${name} is required`);
  return resolve(value);
};
const work = need("work");
const keshaBin = need("kesha");
const outDir = join(work, args.smoke ? "smoke" : "run");
mkdirSync(outDir, { recursive: true });

const fleurs = (lang: string) => fleursClips(join(need("fleurs"), "data", lang), join(need("fleurs"), "data", lang, "audio", "test"));
const SPEED_SETS: Record<string, SetClip[]> = {
  "FLEURS ru": fleurs("ru_ru"),
  "FLEURS en": fleurs("en_us"),
  "Spontaneous ru": spsClips(need("sps-ru"), "ru", "test"),
  "Spontaneous en": spsClips(need("sps-en"), "en", "test"),
};
const SETS: Record<string, SetClip[]> = {
  ...SPEED_SETS,
  "Spontaneous ru dev": spsClips(need("sps-ru"), "ru", "dev"),
  "Spontaneous en dev": spsClips(need("sps-en"), "en", "dev"),
};
const SIZES = args.smoke ? { accuracy: 3, resident: 3, fresh: 2, rounds: 1 } : { accuracy: Infinity, resident: 100, fresh: 20, rounds: 3 };

type Answer = { text: string } | { error: string };
type Resident = { transcribe(path: string, timeoutMs: number): Promise<Answer>; alive(): boolean; stop(): Promise<void> };
type System = {
  resident(): Promise<Resident>;
  accuracy?(path: string, timeoutMs: number): Promise<Answer>;
  fresh(path: string): string[];
  /** The file a fresh run must leave: the Whisper CLIs exit 0 on a file they could not read. */
  output?(path: string): string;
  env: Record<string, string>;
  /** Asked of the program that is measured: another copy on the machine may differ. */
  version?(): string;
};

const timeoutMs = (clip: SetClip) => Math.ceil(Math.max(clip.seconds * 10, 120) * 1000);
const timed = (command: string[]) => ["/usr/bin/time", "-l", ...command];

function kesha(home: string): System {
  const env = { KESHA_HOME: join(work, home) };
  const command = (path: string) => [keshaBin, "--no-server", path];
  return {
    env,
    fresh: command,
    async accuracy(path, timeout) {
      const done = await run(timed(command(path)), env, timeout);
      return done.code === 0 ? { text: done.stdout.trim() } : { error: `exit ${done.code}: ${done.stderr.slice(0, 500)}` };
    },
    async resident() {
      const child = Bun.spawn([keshaBin, "serve", "--port", "0"], { env: cleanEnv(env), stdout: "ignore", stderr: "pipe" });
      const url = await firstMatch(child.stderr, /listening on (http:\/\/\S+)/);
      return {
        alive: () => alive(child),
        async stop() {
          child.kill();
          await child.exited;
        },
        async transcribe(path, timeout) {
          const form = new FormData();
          form.set("file", Bun.file(path));
          try {
            const response = await fetch(`${url}/audio/transcriptions`, { method: "POST", body: form, signal: AbortSignal.timeout(timeout) });
            const body = await response.text();
            return response.ok ? { text: (JSON.parse(body) as { text: string }).text } : { error: `HTTP ${response.status}: ${body.slice(0, 500)}` };
          } catch (error) {
            return { error: String(error) };
          }
        },
      };
    },
  };
}

function textReader(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  return async () => {
    const { value, done } = await reader.read();
    return done ? undefined : decoder.decode(value, { stream: true });
  };
}

/** Reads lines until one matches, then keeps draining so the child never blocks on a full pipe. */
async function firstMatch(stream: ReadableStream<Uint8Array>, pattern: RegExp): Promise<string> {
  const read = textReader(stream);
  let seen = "";
  for (;;) {
    const value = await read();
    if (value === undefined) throw new Error(`the process ended before it was ready: ${seen.slice(-500)}`);
    seen += value;
    const match = pattern.exec(seen);
    if (!match) continue;
    void (async () => {
      while ((await read()) !== undefined);
    })();
    return match[1]!;
  }
}

function whisper(tool: "mlx_whisper" | "whisper", flags: string[], outputFlags: [dir: string, format: string]): System {
  const bin = Bun.which(tool);
  if (!bin) throw new Error(`${tool} is not on PATH`);
  const python = /^#!(.+)$/m.exec(readFileSync(bin, "utf8").split("\n")[0]!)?.[1];
  if (!python) throw new Error(`${bin} names no Python interpreter`);
  const kind = tool === "mlx_whisper" ? "mlx" : "openai";
  return {
    env: {},
    version: () => output([python, join(import.meta.dir, "benchmark-whisper.py"), kind, "version"]),
    fresh: (path) => [bin, path, ...flags, outputFlags[0], join(outDir, "whisper-txt", kind), outputFlags[1], "txt"],
    output: (path) => join(outDir, "whisper-txt", kind, `${parse(path).name}.txt`),
    async resident() {
      const child = Bun.spawn([python, join(import.meta.dir, "benchmark-whisper.py"), kind], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
      const read = textReader(child.stdout);
      let buffer = "";
      const line = async (): Promise<Answer> => {
        for (;;) {
          const match = /^@@(.*)\n/m.exec(buffer);
          if (match) {
            buffer = buffer.slice(match.index + match[0].length);
            return JSON.parse(match[1]!) as Answer;
          }
          const value = await read();
          if (value === undefined) return { error: "the process died" };
          buffer += value;
        }
      };
      return {
        alive: () => alive(child),
        async stop() {
          child.kill();
          await child.exited;
        },
        async transcribe(path, timeout) {
          await child.stdin.write(`${path}\n`);
          await child.stdin.flush();
          const timer = setTimeout(() => child.kill(9), timeout);
          const answer = await line();
          clearTimeout(timer);
          if ("error" in answer && answer.error === "the process died") await child.exited;
          return answer;
        },
      };
    },
  };
}

const SYSTEMS: Record<string, System> = {
  kesha: kesha("stock"),
  "kesha gigaam": kesha("gigaam"),
  "mlx-whisper": whisper("mlx_whisper", ["--model", "mlx-community/whisper-large-v3-turbo"], ["--output-dir", "--output-format"]),
  "openai-whisper": whisper("whisper", ["--model", "turbo", "--device", "cpu", "--fp16", "False"], ["--output_dir", "--output_format"]),
};

/** A dead process is restarted and warmed up again, uncounted; a failed warm-up voids the run. */
async function warmed(system: System, first: SetClip): Promise<Resident> {
  const resident = await system.resident();
  const warmup = await resident.transcribe(first.path, timeoutMs(first));
  if ("error" in warmup) throw new Error(`warm-up failed on ${first.id}: ${warmup.error}`);
  return resident;
}

const jsonl = <T>(path: string): T[] =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as T)
    : [];

/** Accuracy is the long part, so it resumes from what <dir> already holds. */
async function accuracy() {
  const path = join(outDir, "accuracy.jsonl");
  type Row = { system: string; set: string; id: string } & Answer;
  const done = new Set(jsonl<Row>(path).map((r) => `${r.system}/${r.set}/${r.id}`));
  for (const [set, clips] of Object.entries(SETS)) {
    for (const [name, system] of Object.entries(SYSTEMS)) {
      const todo = clips.slice(0, SIZES.accuracy).filter((c) => !done.has(`${name}/${set}/${c.id}`));
      if (todo.length === 0) continue;
      console.error(`accuracy: ${set}, ${name}, ${todo.length} clips`);
      // No warm-up: nothing is timed here, and a clip that fails counts against its system like any other.
      let resident = system.accuracy ? undefined : await system.resident();
      for (const clip of todo) {
        const answer = system.accuracy ? await system.accuracy(clip.path, timeoutMs(clip)) : await resident!.transcribe(clip.path, timeoutMs(clip));
        appendFileSync(path, `${JSON.stringify({ system: name, set, id: clip.id, ...answer })}\n`);
        if (resident && !resident.alive()) resident = await system.resident();
      }
      await resident?.stop();
    }
  }
  const rows = jsonl<Row>(path);
  return Object.entries(SETS).flatMap(([set, clips]) => {
    const speakers = [...new Set(clips.map((c) => c.speaker).filter(Boolean))].sort();
    return Object.keys(SYSTEMS).map((name) => {
      const answers = new Map(rows.filter((r) => r.system === name && r.set === set).map((r) => [r.id, r]));
      const scored: Clip[] = clips.slice(0, SIZES.accuracy).map((c) => {
        const answer = answers.get(c.id)!;
        const speaker = c.speaker === undefined ? undefined : `s${speakers.indexOf(c.speaker) + 1}`;
        return { id: c.id, reference: c.reference, speaker, ...("error" in answer ? { error: answer.error } : { text: answer.text }) };
      });
      return { set, system: name, ...score(scored) };
    });
  });
}

const therm = () => Bun.spawnSync(["pmset", "-g", "therm"]).stdout.toString().trim();

async function speed() {
  type Row = Timing & { set: string; mode: "fresh" | "resident"; maxRss?: number };
  const rows: Row[] = [];
  const coldStarts: { set: string; system: string; round: number; seconds: number }[] = [];
  const thermal: { round: number; before: string; after: string }[] = [];
  const names = Object.keys(SYSTEMS);
  for (let round = 1; round <= SIZES.rounds; round++) {
    const before = therm();
    for (const [set, clips] of Object.entries(SPEED_SETS)) {
      for (const name of [...names.slice(round - 1), ...names.slice(0, round - 1)]) {
        const system = SYSTEMS[name]!;
        console.error(`speed: round ${round}, ${set}, ${name}`);
        const row = (clip: SetClip, mode: Row["mode"], seconds: number, failed: boolean, maxRss?: number) =>
          rows.push({ set, mode, system: name, round, id: clip.id, audio: clip.seconds, seconds, failed, maxRss });
        for (const clip of speedSample(clips, SIZES.fresh)) {
          const wrote = system.output?.(clip.path);
          if (wrote) rmSync(wrote, { force: true });
          const done = await run(timed(system.fresh(clip.path)), system.env, timeoutMs(clip));
          row(clip, "fresh", done.seconds, done.code !== 0 || (wrote !== undefined && !existsSync(wrote)), done.maxRss);
        }
        const sample = speedSample(clips, SIZES.resident);
        const started = performance.now();
        let resident = await warmed(system, sample[0]!);
        coldStarts.push({ set, system: name, round, seconds: (performance.now() - started) / 1000 });
        for (const clip of sample) {
          const at = performance.now();
          const answer = await resident.transcribe(clip.path, timeoutMs(clip));
          row(clip, "resident", (performance.now() - at) / 1000, "error" in answer);
          if (!resident.alive()) resident = await warmed(system, sample[0]!);
        }
        await resident.stop();
      }
    }
    thermal.push({ round, before, after: therm() });
    writeFileSync(join(outDir, "timings.json"), JSON.stringify({ rows, coldStarts, thermal }));
  }
  const failed = rows.filter((r) => r.failed);
  if (args.smoke && failed.length > 0)
    throw new Error(`${failed.length} speed runs failed, the first: ${failed[0]!.system}, ${failed[0]!.mode}, ${failed[0]!.id}`);
  const tables = speedTables(rows, Object.keys(SPEED_SETS));
  const peakRss = Object.fromEntries(names.map((name) => [name, Math.max(...rows.filter((r) => r.system === name).map((r) => r.maxRss ?? 0))]));
  return { tables, coldStarts, peakRss, thermal };
}

const output = (command: string[], env: Record<string, string> = {}) =>
  Bun.spawnSync(command, { env: { ...process.env, ...env } })
    .stdout.toString()
    .trim();

const speedPath = join(outDir, "speed.json");
const measured = existsSync(speedPath);
const cached = (path: string) => join(homedir(), ".cache", path);
const models = {
  kesha: "Parakeet TDT v3, Core ML: int8 encoder, fp16 decoder and joint",
  "kesha gigaam": "as kesha, plus GigaAM Multilingual v2 for its languages: Core ML encoder with int8 weights, int8 ONNX decoder and joint",
  "mlx-whisper": `mlx-community/whisper-large-v3-turbo@${readdirSync(cached("huggingface/hub/models--mlx-community--whisper-large-v3-turbo/snapshots")).join(",")}, fp16`,
  "openai-whisper": `large-v3-turbo.pt sha256 ${output(["shasum", "-a", "256", cached("whisper/large-v3-turbo.pt")]).split(" ")[0]}, fp32 on the CPU`,
};

const versions = {
  // The timing pass dates the results: a rerun that reuses it keeps its date.
  date: (measured ? statSync(speedPath).mtime : new Date()).toISOString(),
  chip: output(["sysctl", "-n", "machdep.cpu.brand_string"]),
  memoryBytes: Number(output(["sysctl", "-n", "hw.memsize"])),
  macos: output(["sw_vers", "-productVersion"]),
  kesha: output([keshaBin, "--version"]),
  whisperTools: Object.values(SYSTEMS).flatMap((system) => system.version?.() ?? []),
  keshaStatus: output([keshaBin, "status"], { KESHA_HOME: join(work, "gigaam") }).replaceAll(work, "<work>"),
  models,
};

// Saved timings and transcripts are resumed only under the versions and sets that produced them.
const stampPath = join(outDir, "stamp.json");
const stamp = JSON.stringify([versions.chip, versions.macos, versions.kesha, versions.whisperTools, models, String(Bun.hash(JSON.stringify(SETS)))]);
if ((measured || existsSync(join(outDir, "accuracy.jsonl"))) && (!existsSync(stampPath) || readFileSync(stampPath, "utf8") !== stamp))
  throw new Error(`${outDir} holds results of other versions; move it away to measure again`);
writeFileSync(stampPath, stamp);
// A rerun after a failure in the accuracy pass keeps the timings it already measured.
const timings = measured ? (JSON.parse(readFileSync(speedPath, "utf8")) as Awaited<ReturnType<typeof speed>>) : await speed();
if (!measured) writeFileSync(speedPath, JSON.stringify(timings));
const scores = await accuracy();
const results = { versions, accuracy: scores, speed: timings };
writeFileSync(join(outDir, "benchmark-results.json"), `${JSON.stringify(results, null, 2)}\n`);

const percent = (value: number) => `${(value * 100).toFixed(2)}%`;
console.log("| Set | System | Clips | WER | WER, no digits | Empty | Dropped stretches | Failures |");
console.log("|---|---|---|---|---|---|---|---|");
for (const s of scores) {
  console.log(
    `| ${s.set} | ${s.system} | ${s.clips} | ${percent(s.wer)} | ${percent(s.werWithoutDigits)} | ${s.empty} | ${s.droppedStretch} | ${s.failures.length} |`,
  );
}
console.log("\n| Set | Mode | System | RTF | Excluded clips |");
console.log("|---|---|---|---|---|");
for (const t of timings.tables) {
  for (const [system, value] of Object.entries(t.rtf)) console.log(`| ${t.set} | ${t.mode} | ${system} | ${value.toFixed(4)} | ${t.excluded.length} |`);
}
