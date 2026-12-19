#!/usr/bin/env bun
// One process per clip for every engine, in turn on the same runner, so the times compare (#1767).
import { Glob } from "bun";
import { cpus } from "node:os";
import { basename, join } from "node:path";

const env = (name: string) => process.env[name] ?? (() => { throw new Error(`${name} is not set`); })();
const [SHARD, SHARDS] = [Number(env("SHARD")), Number(env("SHARDS"))];
const [INPUTS, CLI] = [env("INPUTS_DIR"), env("AUDIOCPP_CLI")];
const [ENGINE, THREADS] = [env("KESHA_ENGINE"), env("THREADS")];
const audiocpp = (file: string) => (wav: string) =>
  [CLI, "--task", "asr", "--family", "parakeet_tdt", "--model", join(INPUTS, "models", file), "--backend", "cpu", "--threads", THREADS, "--audio", wav];
const engines: Record<string, { argv: (wav: string) => string[]; cache?: string }> = {
  "onnx ultra fp32": { argv: (wav) => [ENGINE, "transcribe", wav] },
  "audio.cpp ultra f32": { argv: audiocpp("parakeet-ultra-f32.gguf") },
  "onnx ultra int8, MatMul per channel": { argv: (wav) => [ENGINE, "transcribe", wav], cache: join(INPUTS, "int8-matmul") },
  "onnx ultra int8, 29 convs fp32": { argv: (wav) => [ENGINE, "transcribe", wav], cache: join(INPUTS, "int8-conv29") },
  "audio.cpp ultra q8": { argv: audiocpp("parakeet-ultra-q8_0.gguf") },
};

const items: { set: string; id: string; path: string; ref: string }[] = [];
for (const lang of ["ru_ru", "en_us"]) {
  const wavs = new Map([...new Glob("**/*.wav").scanSync(join(INPUTS, lang))].map((p) => [basename(p), join(INPUTS, lang, p)]));
  for (const row of (await Bun.file(join(INPUTS, lang, "test.tsv")).text()).trim().split("\n")) {
    const [, file = "", raw = ""] = row.split("\t");
    const path = wavs.get(file);
    if (!path) throw new Error(`${lang} ${file} is in test.tsv but not in the archive`);
    items.push({ set: lang, id: file, path, ref: raw });
  }
}

const out = [];
for (const item of items.filter((_, i) => i % SHARDS === SHARD))
  for (const [engine, { argv, cache }] of Object.entries(engines)) {
    const start = performance.now();
    const proc = Bun.spawnSync(["/usr/bin/time", "-f", "PEAK_KB=%M CPU_S=%U+%S", ...argv(item.path)], { stdout: "pipe", stderr: "pipe", env: cache ? { ...process.env, KESHA_CACHE_DIR: cache } : process.env });
    const seconds = (performance.now() - start) / 1000;
    const [stdout, stderr] = [proc.stdout.toString(), proc.stderr.toString()];
    const line = stdout.split("\n").find((l) => l.startsWith("text_output="));
    const hyp = engine.startsWith("audio.cpp") ? line?.slice("text_output=".length) : stdout.trim();
    const ok = proc.exitCode === 0 && hyp !== undefined;
    const cpu = stderr.match(/CPU_S=([\d.]+)\+([\d.]+)/);
    if (!ok) console.error(`${engine} ${item.id}: exit ${proc.exitCode}: ${stderr.slice(-400)}`);
    if (!ok && out.length < Object.keys(engines).length) throw new Error(`${engine} fails on the first clip`);
    out.push({ cpuModel: cpus()[0]?.model, cpuSeconds: cpu ? Number(cpu[1]) + Number(cpu[2]) : NaN, engine, ...item, hyp: hyp ?? "", seconds, peakKb: Number(stderr.match(/PEAK_KB=(\d+)/)?.[1] ?? NaN), ok });
  }
await Bun.write(`engine-${SHARD}.json`, JSON.stringify(out));
console.log(`shard ${SHARD}: ${out.length} runs, ${out.filter((r) => !r.ok).length} failed`);
