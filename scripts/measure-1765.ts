#!/usr/bin/env bun
// measure/1765: GigaAM, Parakeet v3 int8 and Parakeet Ultra on Common Voice Spontaneous Speech 6.0 ru.
// Usage: bun scripts/measure-1765.ts <archive.tar.gz> <kesha-engine> <out-dir> [--limit N] [--models gigaam,v3,ultra]
// Audio, references and per-clip rows stay in <out-dir>; stdout carries totals and per-speaker numbers only.
import { existsSync, mkdirSync, readFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";

const [archive, engine, out, ...rest] = process.argv.slice(2);
if (!archive || !engine || !out) {
  console.error("usage: bun scripts/measure-1765.ts <archive.tar.gz> <kesha-engine> <out-dir> [--limit N] [--models gigaam,v3,ultra]");
  process.exit(2);
}
const flag = (name: string) => {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : undefined;
};
const limit = Number(flag("--limit") ?? Infinity);
const models = (flag("--models") ?? "gigaam,v3,ultra").split(",");

const ROOT = "sps-corpus-6.0-2026-12-04-ru";
mkdirSync(out, { recursive: true });
if (!existsSync(join(out, ROOT))) {
  const tar = Bun.spawnSync(["tar", "-xzf", archive, "-C", out]);
  if (tar.exitCode !== 0) throw new Error(`tar failed: ${tar.stderr.toString()}`);
}

interface Clip {
  id: string;
  file: string;
  speaker: string;
  ms: number;
  split: string;
  ref: string;
}
const rows = readFileSync(join(out, ROOT, "ss-corpus-ru.tsv"), "utf8")
  .trimEnd()
  .split("\n");
const head = rows[0]!.split("\t");
const col = (name: string) => {
  const i = head.indexOf(name);
  if (i < 0) throw new Error(`no column ${name}`);
  return i;
};
const [cId, cFile, cSpk, cMs, cSplit, cRef] = ["audio_id", "audio_file", "client_id", "duration_ms", "split", "transcription"].map(col);
const all: Clip[] = rows.slice(1).map((line) => {
  const f = line.split("\t");
  return { id: f[cId!]!, file: f[cFile!]!, speaker: f[cSpk!]!, ms: Number(f[cMs!]), split: f[cSplit!]!, ref: f[cRef!]! };
});
const clips = all.filter((c) => c.split === "test" || c.split === "dev").slice(0, limit);

// Speakers get labels by clip count, so no client_id leaves the Mac.
const counts = new Map<string, number>();
for (const c of clips) counts.set(c.speaker, (counts.get(c.speaker) ?? 0) + 1);
const label = new Map([...counts].sort((a, b) => b[1] - a[1]).map(([s], i) => [s, `S${i + 1}`]));

export function words(text: string): string[] {
  return text
    .replace(/\[[^\]]*\]/g, " ")
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

// Word alignment: errors, and the longest run of consecutive reference words deleted.
export function align(ref: string[], hyp: string[]): { errors: number; longestDeletion: number } {
  const n = ref.length,
    m = hyp.length;
  const d = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
  let i = n,
    j = m,
    run = 0,
    longest = 0;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && d[i]![j] === d[i - 1]![j - 1]! + (ref[i - 1] === hyp[j - 1] ? 0 : 1)) {
      (i--, j--, (run = 0));
    } else if (i > 0 && d[i]![j] === d[i - 1]![j]! + 1) {
      (i--, run++, (longest = Math.max(longest, run)));
    } else {
      (j--, (run = 0));
    }
  }
  return { errors: d[n]![m]!, longestDeletion: longest };
}

const ARGS: Record<string, { args: string[]; env: Record<string, string> }> = {
  gigaam: { args: ["--asr", "auto", "--lang", "ru"], env: {} },
  v3: { args: ["--asr", "parakeet"], env: {} },
  ultra: { args: ["--asr", "parakeet"], env: { KESHA_MEASURE_ASR_VERSION: "ultra" } },
};

interface Row {
  model: string;
  id: string;
  speaker: string;
  split: string;
  long: boolean;
  refWords: number;
  errors: number;
  empty: boolean;
  longestDeletion: number;
  seconds: number;
  asr: string;
}
const results: Row[] = [];
const perClip = join(out, "per-clip.jsonl");
for (const model of models) {
  const spec = ARGS[model];
  if (!spec) throw new Error(`unknown model ${model}`);
  for (const [k, c] of clips.entries()) {
    const t0 = performance.now();
    const run = Bun.spawnSync([engine, "transcribe", ...spec.args, "--", join(out, ROOT, "audios", c.file)], {
      env: { ...process.env, ...spec.env },
    });
    const seconds = (performance.now() - t0) / 1000;
    const stderr = run.stderr.toString();
    if (run.exitCode !== 0) throw new Error(`${model} ${c.id}: exit ${run.exitCode}: ${stderr.slice(-500)}`);
    const hyp = run.stdout.toString();
    const ref = words(c.ref),
      got = words(hyp);
    const { errors, longestDeletion } = align(ref, got);
    const asr = stderr.split("\n").find((l) => l.includes('"asr"')) ?? "";
    const row: Row = {
      model,
      id: c.id,
      speaker: label.get(c.speaker)!,
      split: c.split,
      long: c.ms > 15_000,
      refWords: ref.length,
      errors,
      empty: got.length === 0 && ref.length > 0,
      longestDeletion,
      seconds,
      asr,
    };
    results.push(row);
    appendFileSync(perClip, JSON.stringify({ ...row, hyp }) + "\n");
    if (k % 50 === 0) console.error(`${model} ${k + 1}/${clips.length}`);
  }
}

const wer = (rs: Row[]) => {
  const w = rs.reduce((s, r) => s + r.refWords, 0);
  return w ? (100 * rs.reduce((s, r) => s + r.errors, 0)) / w : NaN;
};
const pct = (x: number) => `${x.toFixed(2)}%`;
const of = (model: string, keep: (r: Row) => boolean = () => true) => results.filter((r) => r.model === model && keep(r));

console.log(
  `clips: ${clips.length} (test ${clips.filter((c) => c.split === "test").length}, dev ${clips.filter((c) => c.split === "dev").length}), speakers: ${label.size}`,
);
console.log(`\n| | ${models.join(" | ")} |\n| --- |${models.map(() => " --- |").join("")}`);
const line = (name: string, f: (m: string) => string) => console.log(`| ${name} | ${models.map(f).join(" | ")} |`);
line("WER, all", (m) => pct(wer(of(m))));
line("WER, test", (m) => pct(wer(of(m, (r) => r.split === "test"))));
line("WER, ≤ 15 s", (m) => pct(wer(of(m, (r) => !r.long))));
line("WER, > 15 s", (m) => pct(wer(of(m, (r) => r.long))));
line("empty transcripts", (m) => String(of(m, (r) => r.empty).length));
line("dropped stretches (≥ 5 words)", (m) => String(of(m, (r) => r.longestDeletion >= 5).length));
line("longest deletion run", (m) => String(Math.max(0, ...of(m).map((r) => r.longestDeletion))));
line("s/clip", (m) => (of(m).reduce((s, r) => s + r.seconds, 0) / Math.max(1, of(m).length)).toFixed(2));

const speakers = [...label.values()];
console.log(`\n| speaker | clips | ${models.join(" | ")} |\n| --- | --- |${models.map(() => " --- |").join("")}`);
for (const s of speakers)
  console.log(`| ${s} | ${of(models[0]!, (r) => r.speaker === s).length} | ${models.map((m) => pct(wer(of(m, (r) => r.speaker === s)))).join(" | ")} |`);

const lower = (a: string, b: string) => speakers.filter((s) => wer(of(a, (r) => r.speaker === s)) < wer(of(b, (r) => r.speaker === s))).length;
if (models.includes("ultra") && models.includes("v3")) {
  const wins = lower("ultra", "v3");
  const fewerOrSame = (k: (r: Row) => boolean) => of("ultra", k).length <= of("v3", k).length;
  const pass = wins * 2 > speakers.length && fewerOrSame((r) => r.empty) && fewerOrSame((r) => r.longestDeletion >= 5);
  console.log(`\nRule 1: Ultra lower than v3 for ${wins} of ${speakers.length} speakers; ${pass ? "PASS" : "FAIL"}`);
  if (models.includes("gigaam")) {
    const best = wer(of("ultra")) < wer(of("v3")) ? "ultra" : "v3";
    const losses = lower(best, "gigaam");
    console.log(
      `Rule 2: GigaAM higher than ${best} for ${losses} of ${speakers.length} speakers; ${losses * 2 > speakers.length ? "file an issue" : "no issue"}`,
    );
  }
}
const routed = of("gigaam", (r) => !r.asr.toLowerCase().includes("gigaam")).length;
if (models.includes("gigaam")) console.log(`GigaAM runs whose asr event does not name GigaAM: ${routed}`);
