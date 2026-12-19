import { Glob } from "bun";
import { join } from "node:path";
import { simple } from "./align";

export type Word = [string, number, number];
export type Pass = { seconds: number; text: string; words: Word[] | null };
export type Run = { id: string; asr: string; mode: string; seconds: number; peakKb: number; passes: Pass[]; text: string; error?: string; segments: { start: number; end: number; text: string; words: Word[] | null }[]; runner: string };
export const LONG = ["joined-ru", "podlodka-454", "devzen-549"];
export const tag = (r: Run) => `${r.asr}+${r.mode.replaceAll(":", "-")}+r${r.runner}`;
export const jsonl = async <T>(path: string): Promise<T[]> => (await Bun.file(path).text()).trim().split("\n").map((l) => JSON.parse(l));
const key = (w: string) => simple(w).join(" ");
// The same passes joined by word times instead of by text: each seam is cut in the middle of the overlap.
function merged(r: Run): Run {
  const [, window, overlap] = r.mode.split(":").map(Number) as [number, number, number];
  const step = window - overlap;
  const passes = r.passes.map((p, k) => (p.words ?? []).map(([w, a, b]): Word => [w, a + k * step, b + k * step]));
  const out: Word[] = [];
  passes.forEach((words, k) => {
    const from = k === 0 ? -1 : k * step + overlap / 2;
    const to = k === passes.length - 1 ? Infinity : (k + 1) * step + overlap / 2;
    const near = (a: Word | undefined, b: Word | undefined) => a && b && key(a[0]) === key(b[0]) && Math.abs(a[1] - b[1]) <= 0.6;
    const kept = words.filter((w) => w[1] >= from && w[1] < to);
    // A word the two passes put on different sides of the cut is neither lost nor written twice.
    const [skippedBefore, skippedNow] = [k ? passes[k - 1]!.find((w) => w[1] >= from) : undefined, words.findLast((w) => w[1] < from)];
    if (near(skippedBefore, skippedNow)) out.push(skippedBefore!);
    if (near(out.at(-1), kept[0])) kept.shift();
    out.push(...kept);
  });
  return { ...r, mode: r.mode.replace("fixed", "bytime"), text: out.map((w) => w[0]).join(" "), segments: [{ start: 0, end: out.at(-1)![2], text: out.map((w) => w[0]).join(" "), words: out }] };
}
export async function longRuns(dir: string): Promise<Run[]> {
  const files = [...new Glob("study-*/*.long.jsonl").scanSync(dir)].filter((f) => !f.includes("fixed-405")).toSorted();
  const runs = (await Promise.all(files.map(async (f) => (await jsonl<Run>(join(dir, f))).map((r) => ({ ...r, runner: f.match(/-(\d)\//)![1]! }))))).flat();
  return [...runs, ...runs.filter((r) => r.mode.startsWith("fixed") && r.asr === "gigaam" && !r.error).map(merged)];
}
// Every word of the transcript with its time; a segment without word times spreads its words evenly.
export const timed = (r: Run): Word[] =>
  r.segments.flatMap((s) => {
    if (s.words) return s.words;
    const ws = s.text.split(/\s+/).filter(Boolean);
    return ws.map((w, i): Word => [w, s.start + (i / ws.length) * (s.end - s.start), s.end]);
  });
