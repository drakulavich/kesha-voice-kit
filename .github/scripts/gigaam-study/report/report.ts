// report.ts <results> <scores>: the tables of the three questions.
import { join } from "node:path";
import { align, simple } from "./align";
import { jsonl, longRuns, type Run, timed, type Word } from "./runs";

const [results = "", scoresDir = ""] = process.argv.slice(2);
const pct = (x: number, digits = 2) => `${(x * 100).toFixed(digits)}%`;
const total = (xs: number[]) => xs.reduce((a, x) => a + x, 0);
const mean = (xs: number[]) => total(xs) / xs.length;

// [reference words, errors of a, errors of b] per unit: the WER difference a - b in points, with a 95% interval over the units.
type Pair = [number, number, number];
function difference(pairs: Pair[]): { at: number; low: number; high: number; text: string } {
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const diff = (ps: Pair[]) => (total(ps.map((p) => p[1] - p[2])) / total(ps.map((p) => p[0]))) * 100;
  const draws = Array.from({ length: 4000 }, () => diff(pairs.map(() => pairs[Math.floor(random() * pairs.length)]!))).sort((a, b) => a - b);
  const [at, low, high] = [diff(pairs), draws[100]!, draws[3899]!];
  const sign = (x: number) => (x > 0 ? "+" : "") + x.toFixed(2);
  return { at, low, high, text: `${sign(at)} [${sign(low)}, ${sign(high)}]${low <= 0 && high >= 0 ? " inside" : ""}` };
}

function words(text: string, set: string): string[] {
  if (["ru_ru", "en_us"].includes(set)) return simple(text);
  return text.normalize("NFC").toLowerCase().normalize("NFC").replaceAll("ё", "е").replace(/[\p{M}'’‘`´ʻʼ]/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
}

type Item = { id: string; ref: string; split: string; audioSeconds: number };
type Clip = { edge: Record<string, number>; edgeWords: Record<string, number>; set: string; split: string; s: number; n: number; whole: number; vad: number; wholeWords: number; vadWords: number; vadPasses: number; longest: number };
const clips: Clip[] = [];
for (const set of ["ru_ru", "kk_kz", "be_by", "en_us"]) {
  const items = await jsonl<Item>(join(results, `study-${set}-1/${set}.items.jsonl`));
  const runs = new Map((await jsonl<Run>(join(results, `study-${set}-1/${set}.clips.jsonl`))).map((r) => [`${r.id} ${r.mode}`, r]));
  for (const r of await jsonl<Run>(join(results, `study-${set}-3/${set}.clips.jsonl`))) runs.set(`${r.id} ${r.mode}`, r);
  let failed = 0;
  for (const i of items) {
    const [whole, vad] = [runs.get(`${i.id} plain`), runs.get(`${i.id} vad:10`)];
    if (!whole || !vad || whole.error || vad.error) { failed++; continue; }
    const [ref, a, b] = [words(i.ref, set), words(whole.text, set), words(vad.text, set)];
    const edges = ["vadedge:10", "vadedge:20"].map((m) => [m, words(runs.get(`${i.id} ${m}`)!.text, set)] as const);
    clips.push({ edge: Object.fromEntries(edges.map(([m, w]) => [m, align(ref, w).errors])), edgeWords: Object.fromEntries(edges.map(([m, w]) => [m, w.length])), set, split: i.split, s: i.audioSeconds, n: ref.length, whole: align(ref, a).errors, vad: align(ref, b).errors, wholeWords: a.length, vadWords: b.length, vadPasses: vad.passes.length, longest: Math.max(0, ...vad.passes.map((p) => p.seconds)) });
  }
  console.log(`- ${set}: ${items.length} clips, ${failed} failed`);
}
const head = "| Set | Length, s | Clips | Ref words | Whole: errors | Whole: words | Whole: WER | VAD 10 s: errors | VAD: words | VAD: WER | Whole − VAD, points |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |";
const line = (name: string, label: string, cs: Clip[]) => {
  if (!cs.length) return `| ${name} | ${label} | 0 | | | | | | | | |`;
  const sum = (k: "n" | "whole" | "vad" | "wholeWords" | "vadWords") => total(cs.map((c) => c[k]));
  return `| ${name} | ${label} | ${cs.length} | ${sum("n")} | ${sum("whole")} | ${sum("wholeWords")} | ${pct(sum("whole") / sum("n"))} | ${sum("vad")} | ${sum("vadWords")} | ${pct(sum("vad") / sum("n"))} | ${difference(cs.map((c) => [c.n, c.whole, c.vad])).text} |`;
};
const buckets = [[0, 15], [15, 20], [20, 25], [25, 30], [30, 999]] as const;
const label = ([a, b]: readonly [number, number]) => (a === 0 ? "<15" : b === 999 ? "30+" : `${a}–${b}`);
console.log(`\n### 1. Natural clips, test split\n\n${head}`);
const test = clips.filter((c) => c.split === "test");
for (const set of ["ru_ru", "kk_kz", "be_by", "en_us", "all"])
  for (const b of buckets) console.log(line(set, label(b), test.filter((c) => (set === "all" || c.set === set) && c.s >= b[0] && c.s < b[1])));
console.log(`\n### 1b. The same from 20 s on with the dev split added, in finer steps\n\n${head}`);
for (const b of [[20, 22.5], [22.5, 25], [25, 27.5], [27.5, 30], [30, 35], [35, 999]] as const) console.log(line("all", b[1] === 999 ? "35+" : `${b[0]}–${b[1]}`, clips.filter((c) => c.s >= b[0] && c.s < b[1])));
console.log("\n### 1c. Clips at least this long, test and dev\n\nBelow 20 s only the test split was run.\n");
console.log(head);
for (const t of [10, 12, 15, 18, 20, 22, 25, 28, 30, 35]) console.log(line("all", `≥${t}`, clips.filter((c) => c.s >= t)));
console.log("\n### 1d. VAD whose first and last window keep up to 0.5 s of the silence around the speech, test split\n\n| Set | Length, s | Clips | Whole: WER | VAD 10 s | VAD 10 s, edges | VAD 20 s, edges | VAD 10: − with edges | Whole − VAD 10 with edges | Whole − VAD 20 with edges |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const set of ["ru_ru", "kk_kz", "be_by", "en_us", "all"])
  for (const b of buckets) {
    const cs = test.filter((c) => (set === "all" || c.set === set) && c.s >= b[0] && c.s < b[1]);
    if (!cs.length) continue;
    const n = total(cs.map((c) => c.n));
    const wer = (f: (c: Clip) => number) => pct(total(cs.map(f)) / n);
    const [e10, e20] = [(c: Clip) => c.edge["vadedge:10"]!, (c: Clip) => c.edge["vadedge:20"]!];
    const diff = (f: (c: Clip) => number, g: (c: Clip) => number) => difference(cs.map((c) => [c.n, f(c), g(c)])).text;
    console.log(`| ${set} | ${label(b)} | ${cs.length} | ${wer((c) => c.whole)} | ${wer((c) => c.vad)} | ${wer(e10)} | ${wer(e20)} | ${diff((c) => c.vad, e10)} | ${diff((c) => c.whole, e10)} | ${diff((c) => c.whole, e20)} |`);
  }
console.log("\nClips where a whole pass returns under 80% of the reference words, against VAD\n\n| Length, s | Clips | Whole pass | VAD 10 s | Longest VAD window, s |\n| --- | --- | --- | --- | --- |");
for (const b of buckets) {
  const cs = clips.filter((c) => c.s >= b[0] && c.s < b[1]);
  console.log(`| ${label(b)} | ${cs.length} | ${cs.filter((c) => c.wholeWords < 0.8 * c.n).length} | ${cs.filter((c) => c.vadWords < 0.8 * c.n).length} | ${Math.max(...cs.map((c) => c.longest)).toFixed(1)} |`);
}

const all = await longRuns(results);
for (const r of all.filter((r) => r.error)) console.log(`\n- failed: ${r.id}, ${r.asr} ${r.mode}, runner ${r.runner}: ${r.error!.slice(0, 200)}`);
const runs = all.filter((r) => !r.error);
const name = (r: { asr: string; mode: string }) => `${r.asr} ${r.mode}`;
type Score = { per_segment: Record<string, [number, number]>; sub: number; del: number; ins: number; ref_words: number };
const stems = { "joined-ru": ["joined-ru"], "podlodka-454": ["podlodka-454-fair", "podlodka-454"], "devzen-549": ["devzen-549"] } as const;
const perSetting = new Map<string, Map<string, Map<string, [number, number]>>>();
for (const [set, ofSet] of Object.entries(stems))
  for (const stem of ofSet) {
    const scores: Record<string, Score> = await Bun.file(join(scoresDir, `${stem}.scores.json`)).json();
    const mine = Object.groupBy(runs.filter((r) => r.id === set), name);
    const scoreOf = (r: Run) => scores[`${r.asr}+${r.mode.replaceAll(":", "-")}+r${r.runner}`]!;
    // Errors of a reference line, averaged over the two runners.
    const lines = new Map(Object.entries(mine).map(([k, rs]) => {
      const each = rs!.map((r) => scoreOf(r).per_segment);
      return [k, new Map(Object.keys(each[0]!).map((id): [string, [number, number]] => [id, [each[0]![id]![0], mean(each.map((e) => e[id]![1]))]]))];
    }));
    perSetting.set(stem, lines);
    const versus = (a: string, b: string) => (a === b ? "—" : difference([...lines.get(a)!].map(([id, [n, e]]) => [n, e, lines.get(b)!.get(id)![1]])).text);
    console.log(`\n### 2 and 3. ${stem}\n\nMeans over ${mine["gigaam vad:10"]!.length} runners; seconds and memory of each runner. Hypothesis words are of the whole transcript. WER is ru-it-stt-eval's lenient one.\n`);
    console.log("| Setting | Ref words | Errors (S/D/I) | WER | WER by runner | Hyp words | Passes | Seconds | Peak MB | − VAD 10 s, points | − windows 15/5, points |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const [k, rs] of Object.entries(mine)) {
      const ss = rs!.map(scoreOf);
      const m = (f: (s: Score) => number) => mean(ss.map(f));
      const wer = (s: Score) => (s.sub + s.del + s.ins) / s.ref_words;
      console.log(`| ${k} | ${ss[0]!.ref_words} | ${m((s) => s.sub + s.del + s.ins).toFixed(0)} (${m((s) => s.sub).toFixed(0)}/${m((s) => s.del).toFixed(0)}/${m((s) => s.ins).toFixed(0)}) | ${pct(m(wer))} | ${ss.map((s) => pct(wer(s))).join(", ")} | ${mean(rs!.map((r) => simple(r.text).length)).toFixed(0)} | ${rs![0]!.passes.length} | ${rs!.map((r) => r.seconds.toFixed(0)).join(", ")} | ${rs!.map((r) => (r.peakKb / 1024).toFixed(0)).join(", ")} | ${versus(k, "gigaam vad:10")} | ${versus(k, "gigaam fixed:15:5")} |`);
    }
  }

console.log("\n### All recordings together (joined-ru, podlodka-454, devzen-549), WER difference in points\n");
const pooled = (k: string) => ["joined-ru", "podlodka-454", "devzen-549"].flatMap((stem) => [...perSetting.get(stem)!.get(k)!].map(([id, u]) => [`${stem} ${id}`, u] as const));
const settings = [...perSetting.get("devzen-549")!.keys()].filter((k) => k !== "parakeet novad");
const podcasts = (k: string) => pooled(k).filter(([id]) => !id.startsWith("joined"));
const against = ["gigaam vad:10", "gigaam vad:28", "gigaam fixed:15:3", "gigaam bytime:15:3", "gigaam bytime:25:3", "gigaam bytime:25:5"];
for (const [title, of] of [["all three", pooled], ["the two podcasts", podcasts]] as const) {
console.log(`\n${title}, row minus column\n\n| Setting | WER | ${against.map((s) => `− ${s.slice(7)}`).join(" | ")} |\n| --- | --- | ${against.map(() => "---").join(" | ")} |`);
for (const a of settings) {
  const mine = of(a);
  const cells = against.map((b) => { if (a === b) return "—"; const theirs = new Map(of(b)); return difference(mine.map(([id, [n, e]]) => [n, e, theirs.get(id)![1]])).text; });
  console.log(`| ${a} | ${pct(total(mine.map(([, u]) => u[1])) / total(mine.map(([, u]) => u[0])))} | ${cells.join(" | ")} |`);
}
}

const key = (w: string) => simple(w).join(" ");
function seams(r: Run) {
  const [, window, overlap] = r.mode.split(":").map(Number) as [number, number, number];
  const out = { seams: 0, cut: 0, repeated: 0, doubled: 0, dropped: 0, untimed: 0, trimmed: 0, badSeams: 0 };
  const step = window - overlap;
  const absolute = (k: number): Word[] | null => r.passes[k]?.words?.map(([w, a, b]): Word => [w, a + k * step, b + k * step]) ?? null;
  for (let k = 1; k < r.passes.length; k++) {
    const pass = r.passes[k]!;
    const [before, now] = [absolute(k - 1), absolute(k)];
    if (!pass.text.trim() || !r.passes[k - 1]!.text.trim()) continue;
    out.seams++;
    if (!before || !now) { out.untimed++; continue; }
    const at = k * step + overlap;
    const segment = r.segments.find((s) => Math.abs(s.start - at) < 0.01);
    const kept = segment ? segment.text.split(/\s+/).filter(Boolean).length : 0;
    const cut = now.length - kept;
    if (cut > 0) out.cut++;
    out.trimmed += cut;
    const end = before.at(-1)![1];
    const same = (w: Word, near: number) => before.some((b) => key(b[0]) === key(w[0]) && Math.abs(b[1] - w[1]) <= near);
    const repeated = now.slice(cut).filter((w) => same(w, 0.5)).length;
    const doubled = now.slice(cut).filter((w) => !same(w, 0.5) && w[1] < end - 0.2).length;
    const dropped = now.slice(0, cut).filter((w) => !before.some((b) => Math.abs(b[1] - w[1]) <= 0.5)).length;
    out.repeated += repeated;
    out.doubled += doubled;
    out.dropped += dropped;
    if (repeated + doubled + dropped) out.badSeams++;
  }
  return out;
}
// Words of a phrase of two to twelve words that follows itself at once.
function echoes(ws: string[]): number {
  let count = 0;
  for (let i = 0; i < ws.length; i++)
    for (let n = 12; n >= 2; n--)
      if (i + 2 * n <= ws.length && ws.slice(i, i + n).join(" ") === ws.slice(i + n, i + 2 * n).join(" ")) { count += n; i += n - 1; break; }
  return count;
}
console.log("\n### Seams of the fixed windows\n");
console.log("From the word times of the two passes over the same audio. Repeated: kept by the second pass although the first wrote the same word within 0.5 s. Doubled otherwise: kept, earlier than the first pass's last word, spelled differently. Dropped: cut from the second pass although the first has no word within 0.5 s. Echo: words in a phrase of 2–12 words that follows itself at once, in the final text; the VAD row shows what speech itself has.\n");
console.log("| Recording | Setting | Runner | Seams | With a cut | Words cut | Repeated | Doubled otherwise | Dropped | Seams with any | Without times | Echo words | All words |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const r of runs.filter((r) => r.asr === "gigaam" && (r.mode.startsWith("fixed") || r.mode.startsWith("bytime") || r.mode === "vad:10"))) {
  const ws = simple(r.text);
  const s = r.mode.startsWith("fixed") ? seams(r) : null;
  console.log(`| ${r.id} | ${r.mode} | ${r.runner} | ${s ? [s.seams, s.cut, s.trimmed, s.repeated, s.doubled, s.dropped, s.badSeams, s.untimed].join(" | ") : "— | — | — | — | — | — | — | —"} | ${echoes(ws)} | ${ws.length} |`);
}
console.log("\n### Examples of seams\n");
for (const r of runs.filter((r) => r.asr === "gigaam" && r.mode.startsWith("fixed") && r.runner === "1" && r.id === "devzen-549")) {
  const ws = timed(r).map((w) => w[0]);
  const at = ws.findIndex((_, i) => i > 200 && simple(ws.slice(i, i + 3).join(" ")).join(" ") === simple(ws.slice(i + 3, i + 6).join(" ")).join(" "));
  if (at > 0) console.log(`- ${r.mode}: … ${ws.slice(at - 3, at + 12).join(" ")} …`);
}
console.log("\n### Longest VAD windows, s\n");
for (const r of runs.filter((r) => r.mode.startsWith("vad") && r.runner === "1")) console.log(`- ${r.id} ${r.mode}: ${Math.max(...r.passes.map((p) => p.seconds)).toFixed(1)}, median ${r.passes.map((p) => p.seconds).toSorted((a, b) => a - b)[Math.floor(r.passes.length / 2)]!.toFixed(1)}, over 15 s: ${r.passes.filter((p) => p.seconds > 15).length}`);
