#!/usr/bin/env bun
import { join } from "node:path";
import { readShards, type Row } from "./rows";

const dir = process.argv[2] ?? "results";
const shards = await readShards(dir);
const rows = shards.flatMap((s) => s.rows);
const BASE = "kesha-engine-parakeet-ultra-fp32";
const sets = [...new Set(rows.map((r) => r.set))];
const of = (set: string, engine: string) => rows.filter((r) => r.set === set && r.engine === engine);
const enginesOf = (set: string) => [...new Set(rows.filter((r) => r.set === set).map((r) => r.engine))];

// ru and en as in #1767. The other languages write one letter with several apostrophes, put marks inside words and need their own lower case.
const split = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
const simple = (s: string) => split(s.toLowerCase().replaceAll("ё", "е"));
function words(text: string, set: string): string[] {
  if (["ru_ru", "en_us"].includes(set)) return simple(text);
  const nfc = text.normalize("NFC");
  const lower = (set === "az_az" ? nfc.toLocaleLowerCase("az") : nfc.toLowerCase()).normalize("NFC");
  return split(lower.replaceAll("ё", "е").replaceAll("և", "եւ").replace(/[\p{M}'’‘`´ʻʼ՚-՟]/gu, ""));
}

function align(ref: string[], hyp: string[]): { errors: number; hit: boolean[] } {
  const cost = Array.from({ length: ref.length + 1 }, (_, i) => Array.from({ length: hyp.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= ref.length; i++)
    for (let j = 1; j <= hyp.length; j++)
      cost[i]![j] = Math.min(cost[i - 1]![j]! + 1, cost[i]![j - 1]! + 1, cost[i - 1]![j - 1]! + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
  const hit = ref.map(() => false);
  for (let [i, j] = [ref.length, hyp.length]; i > 0 && j > 0; ) {
    const same = ref[i - 1] === hyp[j - 1];
    if (cost[i]![j] === cost[i - 1]![j - 1]! + (same ? 0 : 1)) {
      hit[--i] = same;
      j--;
    } else if (cost[i]![j] === cost[i - 1]![j]! + 1) i--;
    else j--;
  }
  return { errors: cost[ref.length]![hyp.length]!, hit };
}

const median = (xs: number[]) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)] ?? NaN;
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(2)}%` : "—");
type Unit = [words: number, errors: number];
const sum = (us: Unit[], k: 0 | 1) => us.reduce((a, u) => a + u[k], 0);
const units = (rs: Row[]) => new Map(rs.map((r): [string, Unit] => [r.id, [words(r.ref, r.set).length, align(words(r.ref, r.set), words(r.hyp, r.set)).errors]]));
const wer = (rs: Row[]) => {
  const us = [...units(rs).values()];
  return pct(sum(us, 1), sum(us, 0));
};

// How many fewer errors than the baseline, resampling the same clips or reference lines for both.
function fewer(mine: Map<string, Unit>, theirs: Map<string, Unit>): string {
  const pairs = [...mine].map(([id, u]) => [u[1], theirs.get(id)![1]] as const);
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const ratio = (ps: (readonly [number, number])[]) => (1 - ps.reduce((a, p) => a + p[0], 0) / ps.reduce((a, p) => a + p[1], 0)) * 100;
  const draws = Array.from({ length: 2000 }, () => ratio(pairs.map(() => pairs[Math.floor(random() * pairs.length)]!))).sort((a, b) => a - b);
  return `${ratio(pairs).toFixed(1)}% [${draws[50]!.toFixed(1)}, ${draws[1949]!.toFixed(1)}]`;
}

console.log(`${shards.length} shards, ${rows.length} runs, ${rows.filter((r) => !r.ok).length} failed\n`);

console.log("### Fewer errors than Parakeet Ultra on the mixed sets, lenient WER, 95% interval over reference lines\n");
console.log("| Set | Engine | Lenient WER | Fewer errors |\n| --- | --- | --- | --- |");
for (const stem of ["podlodka-454-fair", "podlodka-454", "devzen-549", "podlodka-clips"]) {
  const scores = await Bun.file(join(dir, "scores", `${stem}.scores.json`)).json();
  const lines = (tag: string) => new Map<string, Unit>(Object.entries(scores[tag].per_segment));
  for (const tag of Object.keys(scores).filter((t) => !t.startsWith("_")))
    console.log(`| ${stem} | ${tag} | ${(scores[tag].wer_lenient * 100).toFixed(2)}% | ${tag === BASE ? "—" : fewer(lines(tag), lines(BASE))} |`);
}

console.log("\n### Audio against the reference's start times\n");
console.log("First four words of a reference line, when they occur once; seconds are the place in our audio minus the line's start.\n");
console.log("| Set | Chunk | Lines found | Median shift, s | Smallest | Largest |\n| --- | --- | --- | --- | --- | --- |");
for (const stem of ["podlodka-454", "devzen-549"]) {
  const starts = new Map<string, number[]>();
  for (const line of (await Bun.file(join(dir, "scores", `${stem}.ref.jsonl`)).text()).trim().split("\n")) {
    const { text, start } = JSON.parse(line);
    const w = simple(text);
    const phrase = w.slice(0, 4).join(" ");
    if (w.length >= 4) starts.set(phrase, [...(starts.get(phrase) ?? []), start]);
  }
  const shifts = new Map<number, number[]>();
  for (const r of of(stem, "gigaam-raw-int8-auto")) {
    const w = simple(r.hyp);
    for (let i = 0; i + 4 <= w.length; i++) {
      const at = starts.get(w.slice(i, i + 4).join(" "));
      if (at?.length === 1) shifts.set(r.chunk!, [...(shifts.get(r.chunk!) ?? []), r.start! + (i / w.length) * r.audioSeconds! - at[0]!]);
    }
  }
  for (const [chunk, by] of [...shifts].toSorted((a, b) => a[0] - b[0]))
    console.log(`| ${stem} | ${chunk} | ${by.length} | ${median(by).toFixed(1)} | ${Math.min(...by).toFixed(1)} | ${Math.max(...by).toFixed(1)} |`);
}

console.log("\n### FLEURS\n");
console.log("| Set | Engine | Clips | Failed | Empty | Ref words | WER | WER, no digits in reference | Fewer errors than Parakeet Ultra |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const set of sets.filter((s) => /^.._..$/.test(s))) {
  const base = units(of(set, BASE));
  for (const engine of enginesOf(set)) {
    const rs = of(set, engine);
    console.log(`| ${set} | ${engine} | ${rs.length} | ${rs.filter((r) => !r.ok).length} | ${rs.filter((r) => !r.hyp.trim()).length} | ${sum([...units(rs).values()], 0)} | ${wer(rs)} | ${wer(rs.filter((r) => !/\d/.test(r.ref)))} | ${base.size === 0 || engine === BASE ? "—" : fewer(units(rs), base)} |`);
  }
}

console.log("\n### CS-FLEURS: the tagged English words and the Russian words around them\n");
console.log("A word is right when the word alignment matches it to the same spelling.\n");
console.log("| Engine | English words | Right | Russian words | Right |\n| --- | --- | --- | --- | --- |");
for (const engine of enginesOf("cs-fleurs")) {
  const count = { en: 0, enHit: 0, ru: 0, ruHit: 0 };
  for (const r of of("cs-fleurs", engine)) {
    const parts = r.ref.split(/(<tag [^>]*>)/).flatMap((p) => {
      const tag = p.match(/^<tag (.*)>$/)?.[1];
      return simple(tag ?? p).map((w) => ({ w, en: tag !== undefined }));
    });
    align(parts.map((p) => p.w), simple(r.hyp)).hit.forEach((hit, i) => {
      const kind = parts[i]!.en ? "en" : "ru";
      count[kind]++;
      if (hit) count[`${kind}Hit`]++;
    });
  }
  console.log(`| ${engine} | ${count.en} | ${pct(count.enHit, count.en)} | ${count.ru} | ${pct(count.ruHit, count.ru)} |`);
}

console.log("\n### Time and memory\n");
console.log("kesha's seconds include starting a process and loading the model on every clip; onnx-asr's are transcription alone, with the model loaded once. Compare only rows of one kind.\n");
console.log("| Set | Engine | Kind | Failed | Empty | Median s/clip | Audio seconds per second | Peak MB, median |\n| --- | --- | --- | --- | --- | --- | --- | --- |");
for (const set of sets)
  for (const engine of enginesOf(set)) {
    const rs = of(set, engine);
    const ok = rs.filter((r) => r.ok);
    const audio = ok.reduce((a, r) => a + (r.audioSeconds ?? 0), 0);
    console.log(`| ${set} | ${engine} | ${engine.startsWith("kesha") ? "process per clip" : "loaded model"} | ${rs.length - ok.length} | ${rs.filter((r) => !r.hyp.trim()).length} of ${rs.length} | ${median(ok.map((r) => r.seconds)).toFixed(2)} | ${audio ? (audio / ok.reduce((a, r) => a + r.seconds, 0)).toFixed(1) : "—"} | ${(median(ok.map((r) => r.peakKb)) / 1024).toFixed(0)} |`);
  }
console.log("\n| Model in onnx-asr | Loads | Median load, s | Slowest |\n| --- | --- | --- | --- |");
for (const [model, ls] of Object.entries(Object.groupBy(shards.flatMap((s) => s.loads), (l) => l.model))) {
  const seconds = ls!.map((l) => l.loadSeconds);
  console.log(`| ${model} | ${seconds.length} | ${median(seconds).toFixed(1)} | ${Math.max(...seconds).toFixed(1)} |`);
}

console.log("\n### By CPU\n");
console.log("| CPU | AVX-512 | VNNI | Engine | Clips, all sets | Empty, all sets | WER ru_ru | WER en_us |\n| --- | --- | --- | --- | --- | --- | --- | --- |");
for (const cpu of new Set(rows.map((r) => r.cpuModel)))
  for (const engine of [BASE, "gigaam-e2e-fp32-auto", "gigaam-e2e-int8-auto", "gigaam-raw-int8-auto"]) {
    const rs = rows.filter((r) => r.cpuModel === cpu && r.engine === engine);
    console.log(`| ${cpu} | ${rs[0]!.avx512 ? "yes" : "no"} | ${rs[0]!.vnni ? "yes" : "no"} | ${engine} | ${rs.length} | ${rs.filter((r) => !r.hyp.trim()).length} | ${wer(rs.filter((r) => r.set === "ru_ru"))} | ${wer(rs.filter((r) => r.set === "en_us"))} |`);
  }
