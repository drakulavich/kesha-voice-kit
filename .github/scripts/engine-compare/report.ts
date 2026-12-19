#!/usr/bin/env bun
import { Glob } from "bun";
import { join } from "node:path";

type Row = { engine: string; set: string; ref: string; hyp: string; seconds: number; cpuSeconds: number; peakKb: number; ok: boolean };
const dir = process.argv[2] ?? "results";
const rows: Row[] = [];
const files = [...new Glob("engine-*.json").scanSync(dir)];
for (const f of files) rows.push(...(await Bun.file(join(dir, f)).json()));

const words = (s: string) =>
  s.toLowerCase().replaceAll("ё", "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
function edits(ref: string[], hyp: string[]): number {
  let prev = Array.from({ length: hyp.length + 1 }, (_, j) => j);
  for (let i = 1; i <= ref.length; i++) {
    const cur = [i];
    for (let j = 1; j <= hyp.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[hyp.length]!;
}
const median = (xs: number[]) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)] ?? NaN;

console.log(`${files.length} shards, ${rows.length} runs\n`);
console.log("| Set | Engine | Clips | Failed | Ref words | WER | WER, no digits in reference | Ukrainian letters | median s/clip | median CPU s/clip | median peak MB |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
const wer = (rs: Row[]) => {
  const n = rs.reduce((a, r) => a + words(r.ref).length, 0);
  return `${((rs.reduce((a, r) => a + edits(words(r.ref), words(r.hyp)), 0) / n) * 100).toFixed(1)}%`;
};
for (const set of ["ru_ru", "en_us"])
  for (const engine of new Set(rows.map((r) => r.engine))) {
    const rs = rows.filter((r) => r.set === set && r.engine === engine);
    const ukr = set === "ru_ru" ? rs.reduce((a, r) => a + (r.hyp.match(/[іїєґІЇЄҐ]/g) ?? []).length, 0) : "—";
    console.log(`| ${set} | ${engine} | ${rs.length} | ${rs.filter((r) => !r.ok).length} | ${rs.reduce((a, r) => a + words(r.ref).length, 0)} | ${wer(rs)} | ${wer(rs.filter((r) => !/\d/.test(r.ref)))} | ${ukr} | ${median(rs.map((r) => r.seconds)).toFixed(2)} | ${median(rs.map((r) => r.cpuSeconds)).toFixed(2)} | ${(median(rs.map((r) => r.peakKb)) / 1024).toFixed(0)} |`);
  }
