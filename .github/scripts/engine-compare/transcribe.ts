#!/usr/bin/env bun
// Every engine in turn on each clip, on the same runner. kesha-engine starts a process per clip, onnx-asr keeps its model loaded (#1762).
import { Glob } from "bun";
import { cpus } from "node:os";
import { basename, join } from "node:path";

const env = (name: string) => process.env[name] ?? (() => { throw new Error(`${name} is not set`); })();
const [SHARD, SHARDS, CLIPS] = [Number(env("SHARD")), Number(env("SHARDS")), Number(env("CLIPS_PER_SET"))];
const [INPUTS, ENGINE, THREADS, PYTHON] = [env("INPUTS_DIR"), env("KESHA_ENGINE"), env("THREADS"), env("PYTHON")];

type Item = { set: string; id: string; path: string; ref: string; chunk?: number; start?: number };
type Reply = { hyp: string; seconds: number; peakKb: number; audioSeconds?: number };
type Run = (item: Item) => Promise<Reply>;

const loads: { model: string; loadSeconds: number }[] = [];
const workers: { kill: () => void }[] = [];
async function worker(label: string, name: string, dir: string, quantization: string) {
  const proc = Bun.spawn([PYTHON, join(import.meta.dir, "worker.py"), name, join(INPUTS, dir), quantization, THREADS], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  workers.push(proc);
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const line = async () => {
    while (!buffer.includes("\n")) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`${label} worker exited: ${await proc.exited}`);
      buffer += decoder.decode(value, { stream: true });
    }
    const end = buffer.indexOf("\n");
    const text = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    return JSON.parse(text);
  };
  loads.push({ model: label, ...(await line()) });
  console.log(label, loads.at(-1));
  return (language: string): Run => async (item) => {
    proc.stdin.write(`${JSON.stringify({ path: item.path, language })}\n`);
    await proc.stdin.flush();
    return line();
  };
}
const kesha = (argv: string[], debug: boolean): Run => async (item) => {
  const start = performance.now();
  const proc = Bun.spawnSync(["/usr/bin/time", "-f", "PEAK_KB=%M", ...argv, item.path], { stdout: "pipe", stderr: "pipe", env: debug ? { ...process.env, KESHA_DEBUG: "1" } : process.env });
  const seconds = (performance.now() - start) / 1000;
  const stderr = proc.stderr.toString();
  if (proc.exitCode !== 0) throw new Error(`exit ${proc.exitCode}: ${stderr.slice(-400)}`);
  if (debug) console.log(item.set, item.id, stderr.split("\n").filter((l) => /asr::mode|vad::detect/.test(l)).join(" | "));
  return { hyp: proc.stdout.toString().trim(), seconds, peakKb: Number(stderr.match(/PEAK_KB=(\d+)/)?.[1] ?? NaN) };
};

const e2eInt8 = await worker("gigaam-e2e-int8", "gigaam-multilingual-v2-e2e-rnnt", "gigaam", "int8");
const e2eFp32 = await worker("gigaam-e2e-fp32", "gigaam-multilingual-v2-e2e-rnnt", "gigaam", "fp32");
const rawInt8 = await worker("gigaam-raw-int8", "gigaam-multilingual-v2-rnnt", "gigaam", "int8");
const parakeet = await worker("parakeet-ultra-fp32", "nemo-parakeet-tdt-0.6b-v3", "parakeet", "fp32");

const mixed = ["podlodka-454", "devzen-549", "podlodka-clips", "cs-fleurs"];
const baseline = [...mixed, "ru_ru", "en_us"];
const added = ["be_by", "kk_kz", "ky_kg", "uz_uz", "tg_tj", "az_az", "ka_ge", "hy_am"];
const engines: { name: string; sets: string[]; run: Run }[] = [
  { name: "kesha-engine-parakeet-ultra-fp32", sets: baseline, run: kesha([ENGINE, "transcribe"], false) },
  { name: "kesha-cli-own-vad", sets: ["podlodka-454-whole", "devzen-549-whole"], run: kesha(["kesha"], true) },
  { name: "onnx-asr-parakeet-ultra-fp32", sets: ["ru_ru"], run: parakeet("") },
  { name: "gigaam-e2e-int8-auto", sets: [...baseline, ...added], run: e2eInt8("auto") },
  { name: "gigaam-e2e-fp32-auto", sets: [...baseline, ...added], run: e2eFp32("auto") },
  { name: "gigaam-raw-int8-auto", sets: [...mixed, "ru_ru"], run: rawInt8("auto") },
  ...["ru", "ru-en"].flatMap((language) => [
    { name: `gigaam-e2e-int8-${language}`, sets: mixed, run: e2eInt8(language) },
    { name: `gigaam-e2e-fp32-${language}`, sets: mixed, run: e2eFp32(language) },
  ]),
];

const items: Item[] = await Bun.file(join(INPUTS, "mixed.json")).json();
for (const lang of ["ru_ru", "en_us", ...added]) {
  const wavs = new Map([...new Glob("**/*.wav").scanSync(join(INPUTS, lang))].map((p) => [basename(p), join(INPUTS, lang, p)]));
  for (const row of (await Bun.file(join(INPUTS, lang, "test.tsv")).text()).trim().split("\n")) {
    const [, file = "", ref = ""] = row.split("\t");
    const path = wavs.get(file);
    if (!path) throw new Error(`${lang} ${file} is in test.tsv but not in the archive`);
    items.push({ set: lang, id: file, path, ref });
  }
}
// CLIPS_PER_SET=n takes n clips spread evenly over each set, 0 takes all.
const selected = Object.values(Object.groupBy(items, (i) => i.set)).flatMap((group) =>
  CLIPS === 0 ? group! : Array.from({ length: CLIPS }, (_, k) => group![Math.floor((k * (group!.length - 1)) / (CLIPS - 1))]!),
);

const cpuFlags = (await Bun.file("/proc/cpuinfo").text()).match(/^flags.*$/m)?.[0] ?? "";
const cpu = { cpuModel: cpus()[0]?.model, vnni: / (avx512_vnni|avx_vnni)\b/.test(cpuFlags), avx512: / avx512f\b/.test(cpuFlags) };
console.log(cpu);
const out: object[] = [];
const save = () => Bun.write(`engine-${SHARD}.json`, JSON.stringify({ loads, rows: out }));
const proven = new Set<string>();
let failed = 0;
for (const [i, item] of selected.filter((_, i) => i % SHARDS === SHARD).entries()) {
  for (const { name, sets, run } of engines) {
    if (!sets.includes(item.set)) continue;
    const { path: _, ...known } = item;
    const row = { ...cpu, engine: name, ...known };
    try {
      out.push({ ...row, ...(await run(item)), ok: true });
      proven.add(name);
    } catch (error) {
      if (!proven.has(name)) throw new Error(`${name} fails on its first clip ${item.set} ${item.id}`, { cause: error });
      failed++;
      console.error(`${name} ${item.set} ${item.id}: ${error}`);
      out.push({ ...row, hyp: "", seconds: null, peakKb: null, ok: false });
    }
  }
  if (i % 50 === 0) {
    await save();
    console.log(new Date().toISOString(), i, item.set);
  }
}
await save();
for (const w of workers) w.kill();
console.log(`shard ${SHARD}: ${out.length} runs, ${failed} failed`);
