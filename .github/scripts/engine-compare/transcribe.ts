#!/usr/bin/env bun
// One process per clip for every engine, in turn on the same runner, so the times compare (#1767).
import { Glob } from "bun";
import { basename, join } from "node:path";

const env = (name: string) => process.env[name] ?? (() => { throw new Error(`${name} is not set`); })();
const [SHARD, SHARDS] = [Number(env("SHARD")), Number(env("SHARDS"))];
const [INPUTS, CLI] = [env("INPUTS_DIR"), env("AUDIOCPP_CLI")];
const giga = (file: string) => (wav: string) => audiocpp("gigaam_asr", file, wav);
const audiocpp = (family: string, file: string, wav: string) =>
  [CLI, "--task", "asr", "--family", family, "--model", join(INPUTS, "models", file), "--backend", "cpu", "--threads", "4", "--audio", wav];
const engines: Record<string, (wav: string) => string[]> = {
  "kesha ultra onnx": (wav) => ["kesha", wav],
  "audio.cpp parakeet-v3 q8": (wav) => audiocpp("parakeet_tdt", "parakeet-tdt-0.6b-v3-q8_0.gguf", wav),
  "audio.cpp gigaam-v3-e2e f16": giga("gigaam-v3-e2e-rnnt-f16.gguf"),
  "audio.cpp gigaam-ml-v2 q8": giga("gigaam-multilingual-v2-rnnt-q8_0.gguf"),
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
  for (const [engine, argv] of Object.entries(engines)) {
    const start = performance.now();
    const proc = Bun.spawnSync(["/usr/bin/time", "-f", "PEAK_KB=%M", ...argv(item.path)], { stdout: "pipe", stderr: "pipe" });
    const seconds = (performance.now() - start) / 1000;
    const [stdout, stderr] = [proc.stdout.toString(), proc.stderr.toString()];
    const line = stdout.split("\n").find((l) => l.startsWith("text_output="));
    const hyp = engine.startsWith("audio.cpp") ? line?.slice("text_output=".length) : stdout.trim();
    const ok = proc.exitCode === 0 && hyp !== undefined;
    if (!ok) console.error(`${engine} ${item.id}: exit ${proc.exitCode}: ${stderr.slice(-400)}`);
    out.push({ engine, ...item, hyp: hyp ?? "", seconds, peakKb: Number(stderr.match(/PEAK_KB=(\d+)/)?.[1] ?? NaN), ok });
  }
await Bun.write(`engine-${SHARD}.json`, JSON.stringify(out));
console.log(`shard ${SHARD}: ${out.length} runs, ${out.filter((r) => !r.ok).length} failed`);
