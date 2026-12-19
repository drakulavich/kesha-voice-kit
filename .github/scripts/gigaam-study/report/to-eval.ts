// to-eval.ts <results> <data>: the long runs as ru-it-stt-eval transcripts.
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { simple } from "./align";
import { type Line, matchEpisode, type Piece } from "./episode";
import { jsonl, longRuns, type Run, tag, timed } from "./runs";

const [results = "", data = ""] = process.argv.slice(2);
const all = await longRuns(results);
const failed = all.filter((r) => r.error);
console.log(`${all.length} runs, ${failed.length} failed ${failed.map((r) => `${r.id} ${tag(r)}: ${r.error}`).join("; ")}\n`);
const write = (path: string, rows: object[]) => Bun.write(join(data, path), rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
const row = (chunk: number, text: string) => ({ start: chunk, end: chunk, text, speaker: null, chunk });
await rm(join(data, "transcripts"), { recursive: true });
await mkdir(join(data, "transcripts"));

// Words in transcript order, each in the bin its time falls in; a time that steps back at a seam stays in the bin before.
function bins(r: Run, bin: (t: number) => number): Map<number, string[]> {
  const out = new Map<number, string[]>();
  let last = 0;
  for (const [word, start] of timed(r)) {
    last = Math.max(last, bin(start));
    out.set(last, [...(out.get(last) ?? []), word]);
  }
  return out;
}

const of = (set: string) => all.filter((r) => r.id === set && !r.error);
// The same 15 s stretches of audio for every engine, so that what is judged missing from the reference is the same audio for all.
const pieces = new Map(of("podlodka-454").map((r): [string, Piece[]] => [tag(r), [...bins(r, (t) => Math.floor(t / 15))].map(([k, ws]) => ({ id: String(k), text: ws.join(" ") }))]));
for (const stem of ["podlodka-454-fair", "podlodka-454"]) {
  const ref = await jsonl<Line>(join(data, `reference/${stem}.ref.jsonl`));
  const m = matchEpisode(ref, pieces);
  const gone = ref.filter((l) => m.absent.has(l.seg_id));
  console.log(`- ${stem}: ${gone.length} of ${ref.length} reference lines (${gone.reduce((a, l) => a + simple(l.text).length, 0)} words) are in no transcript and are left out; ${m.extra.size} pieces of 15 s are not in the reference and are left out`);
  await write(`reference/${stem}.ref.jsonl`, m.lines);
  for (const [engine, t] of m.transcripts) await write(`transcripts/${stem}.${engine}.jsonl`, t);
}
const cuts: { index: number; start: number; end: number }[] = await Bun.file(join(data, "chunks/devzen-549.json")).json();
for (const r of of("devzen-549")) await write(`transcripts/devzen-549.${tag(r)}.jsonl`, [...bins(r, (t) => cuts.findLast((c) => c.start <= t)!.index)].map(([c, ws]) => row(c, ws.join(" "))));
await Bun.write(join(data, "reference/joined-ru.ref.jsonl"), Bun.file(join(results, "study-joined-ru-1/joined-ru.ref.jsonl")));
for (const r of of("joined-ru")) await write(`transcripts/joined-ru.${tag(r)}.jsonl`, [row(0, r.text)]);
