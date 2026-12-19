import { Glob } from "bun";
import { join } from "node:path";

export type Word = [string, number, number];
export type Pass = { seconds: number; text: string; words: Word[] | null };
export type Run = { id: string; asr: string; mode: string; seconds: number; peakKb: number; passes: Pass[]; text: string; error?: string; segments: { start: number; end: number; text: string; words: Word[] | null }[]; runner: string };
export const LONG = ["joined-ru", "podlodka-454", "devzen-549"];
export const tag = (r: Run) => `${r.asr}+${r.mode.replaceAll(":", "-")}+r${r.runner}`;
export const jsonl = async <T>(path: string): Promise<T[]> => (await Bun.file(path).text()).trim().split("\n").map((l) => JSON.parse(l));
export async function longRuns(dir: string): Promise<Run[]> {
  const files = [...new Glob("study-*/*.long.jsonl").scanSync(dir)].filter((f) => !f.includes("fixed-405") && !f.includes("gigaam.fixed") && Bun.file(join(dir, f)).size > 0).toSorted();
  return (await Promise.all(files.map(async (f) => (await jsonl<Run>(join(dir, f))).map((r) => ({ ...r, runner: f.match(/-(\d)\//)![1]! }))))).flat();
}
// Every word of the transcript with its time; a segment without word times spreads its words evenly.
export const timed = (r: Run): Word[] =>
  r.segments.flatMap((s) => {
    if (s.words) return s.words;
    const ws = s.text.split(/\s+/).filter(Boolean);
    return ws.map((w, i): Word => [w, s.start + (i / ws.length) * (s.end - s.start), s.end]);
  });
