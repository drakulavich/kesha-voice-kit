#!/usr/bin/env bun
// to-transcripts.ts <results> <data>: our rows as ru-it-stt-eval transcripts, and references for the two clip sets and for the feed's episode 454.
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { simple } from "./align";
import { type Line, matchEpisode, type Piece } from "./episode";
import { readShards } from "./rows";

const [results = "", data = ""] = process.argv.slice(2);
const rows = (await readShards(results)).flatMap((s) => s.rows).map((r) => ({ ...r, hyp: r.hyp.replaceAll("<unk>", " ") }));
const jsonl = (xs: object[]) => `${xs.map((x) => JSON.stringify(x)).join("\n")}\n`;
const lines = async <T>(path: string): Promise<T[]> => (await Bun.file(join(data, path)).text()).trim().split("\n").map((l) => JSON.parse(l));
const published = await lines<{ chunk: number; text: string }>("transcripts/podlodka-454.or-parakeet-v3+plain.jsonl");
const references = { "podlodka-454": await lines<Line>("reference/podlodka-454.ref.jsonl"), "podlodka-454-fair": await lines<Line>("reference/podlodka-454-fair.ref.jsonl") };
await rm(join(data, "transcripts"), { recursive: true });
await mkdir(join(data, "transcripts"));

const byStart = <T extends { start?: number }>(rs: T[]) => rs.toSorted((a, b) => (a.start ?? 0) - (b.start ?? 0));
const own = rows.filter((r) => r.set === "podlodka-454" || r.set === "podlodka-454-whole");
const ours = new Map(Object.entries(Object.groupBy(own, (r) => r.engine)).map(([engine, rs]): [string, Piece[]] => [engine, byStart(rs!).map((r) => ({ id: `${r.set} ${r.id}`, text: r.hyp }))]));
// The author's transcript has the YouTube edit, so matching has to give back the published WER.
const words = published.toSorted((a, b) => a.chunk - b.chunk).flatMap((r) => r.text.split(/\s+/));
const check = new Map([["or-parakeet-v3-matched", Array.from({ length: Math.ceil(words.length / 60) }, (_, i): Piece => ({ id: String(i), text: words.slice(i * 60, i * 60 + 60).join(" ") }))]]);
for (const [stem, ref] of Object.entries(references))
  for (const [name, engines] of [[stem, ours], [`${stem}-check`, check]] as const) {
    const m = matchEpisode(ref, engines);
    const gone = ref.filter((l) => m.absent.has(l.seg_id));
    console.log(`- ${name}: ${gone.length} of ${ref.length} reference lines (${gone.reduce((a, l) => a + simple(l.text).length, 0)} words) are in no transcript and are left out; ${m.extra.size} pieces of audio are not in the reference and are left out`);
    if (name === stem) console.log(`  - lines left out start at: ${gone.map((l) => l.start).join(", ")} s\n  - pieces left out start at: ${[...m.extra].map((id) => id.split(" ")[1]).join(", ")} s`);
    await Bun.write(join(data, "reference", `${name}.ref.jsonl`), jsonl(m.lines));
    for (const [engine, t] of m.transcripts) await Bun.write(join(data, "transcripts", `${name}.${engine}.jsonl`), jsonl(t));
  }

for (const set of ["devzen-549", "podlodka-clips", "cs-fleurs"]) {
  const mine = rows.filter((r) => r.set === set || r.set === `${set}-whole`);
  const ids = [...new Set(mine.map((r) => r.id))];
  const clips = set !== "devzen-549";
  if (clips) {
    const refs = new Map(mine.map((r) => [r.id, r.ref.replace(/<tag ([^>]*)>/g, "$1")]));
    await Bun.write(join(data, "reference", `${set}.ref.jsonl`), jsonl(ids.map((id, i) => ({ start: 0, text: refs.get(id), status: "final", seg_id: i, chunk: i }))));
  }
  for (const [engine, rs] of Object.entries(Object.groupBy(mine, (r) => r.engine)))
    await Bun.write(join(data, "transcripts", `${set}.${engine}.jsonl`), jsonl(byStart(rs!).map((r) => ({ start: r.start ?? 0, end: r.start ?? 0, text: r.hyp, speaker: null, chunk: clips ? ids.indexOf(r.id) : r.chunk }))));
}
