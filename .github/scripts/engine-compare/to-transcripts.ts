#!/usr/bin/env bun
// to-transcripts.ts <results> <data>: our rows as ru-it-stt-eval transcripts, and references for the two clip sets.
import { join } from "node:path";
import { readShards } from "./rows";

const [results = "", data = ""] = process.argv.slice(2);
const rows = (await readShards(results)).flatMap((s) => s.rows);
const jsonl = (xs: object[]) => `${xs.map((x) => JSON.stringify(x)).join("\n")}\n`;
for (const set of ["podlodka-454", "devzen-549", "podlodka-clips", "cs-fleurs"]) {
  const own = rows.filter((r) => r.set === set || r.set === `${set}-whole`);
  const ids = [...new Set(own.map((r) => r.id))];
  const clips = own[0]?.chunk === undefined;
  if (clips) {
    const refs = new Map(own.map((r) => [r.id, r.ref.replace(/<tag ([^>]*)>/g, "$1")]));
    await Bun.write(join(data, "reference", `${set}.ref.jsonl`), jsonl(ids.map((id, i) => ({ start: 0, text: refs.get(id), status: "final", seg_id: i, chunk: i }))));
  }
  for (const [engine, rs] of Object.entries(Object.groupBy(own, (r) => r.engine)))
    await Bun.write(
      join(data, "transcripts", `${set}.${engine}.jsonl`),
      jsonl(rs!.toSorted((a, b) => (a.start ?? 0) - (b.start ?? 0)).map((r) => ({ start: r.start ?? 0, end: r.start ?? 0, text: r.hyp, speaker: null, chunk: clips ? ids.indexOf(r.id) : r.chunk }))),
    );
}
