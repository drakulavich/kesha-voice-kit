// The feed's episode 454 is another edit than the YouTube audio the reference was written from. Match the two by text:
// drop what only one of them has, judged by every engine together, and give each word its chunk of the cut plan.
import { align, simple } from "./align";

export type Line = { start: number; text: string; status: string; seg_id: number; chunk: number };
export type Piece = { id: string; text: string };
const FOUND = 0.4;
const ABSENT_WORDS = 20;
// The reference itself lacks a few spoken lines; only a longer stretch of audio is an edit.
const EXTRA_WORDS = 100;

export function matchEpisode(lines: Line[], engines: Map<string, Piece[]>) {
  const tokens = (pieces: Piece[]) =>
    pieces.flatMap((p) => p.text.split(/\s+/).filter(Boolean).flatMap((raw) => { const ws = simple(raw); return ws.length ? ws.map((w, k) => ({ w, piece: p.id, raw: k === 0 ? raw : "" })) : [{ w: "", piece: p.id, raw }]; })).filter((t) => t.w);
  const refOf = (ls: Line[]) => ls.flatMap((line) => simple(line.text).map((w) => ({ w, line })));
  const ref = refOf(lines);
  const bestLine = new Map<number, number>();
  const bestPiece = new Map<string, number>();
  const pieceWords = new Map<string, number>();
  const raise = <K>(m: Map<K, number>, k: K, v: number) => m.set(k, Math.max(m.get(k) ?? 0, v));
  for (const pieces of engines.values()) {
    const hyp = tokens(pieces);
    const { pair } = align(ref.map((t) => t.w), hyp.map((t) => t.w));
    const count = <K>(m: Map<K, [number, number]>, k: K, hit: boolean) => { const [a, b] = m.get(k) ?? [0, 0]; m.set(k, [a + Number(hit), b + 1]); };
    const [byLine, byPiece, matched] = [new Map<number, [number, number]>(), new Map<string, [number, number]>(), new Set<number>()];
    ref.forEach((t, i) => {
      const hit = pair[i]! >= 0 && hyp[pair[i]!]!.w === t.w;
      if (hit) matched.add(pair[i]!);
      count(byLine, t.line.seg_id, hit);
    });
    hyp.forEach((t, j) => count(byPiece, t.piece, matched.has(j)));
    for (const [k, [a, b]] of byLine) raise(bestLine, k, a / b);
    for (const [k, [a, b]] of byPiece) {
      raise(bestPiece, k, a / b);
      raise(pieceWords, k, b);
    }
  }

  const absent = new Set<number>();
  let block: Line[] = [];
  const close = () => {
    if (block.reduce((a, l) => a + simple(l.text).length, 0) >= ABSENT_WORDS) for (const l of block) absent.add(l.seg_id);
    block = [];
  };
  for (const line of lines) {
    if ((bestLine.get(line.seg_id) ?? 0) < FOUND) block.push(line);
    else close();
  }
  close();
  const extra = new Set<string>();
  let stretch: string[] = [];
  const end = () => {
    if (stretch.reduce((a, id) => a + pieceWords.get(id)!, 0) >= EXTRA_WORDS) for (const id of stretch) extra.add(id);
    stretch = [];
  };
  for (const id of bestPiece.keys()) {
    if (bestPiece.get(id)! < FOUND) stretch.push(id);
    else end();
  }
  end();

  const kept = refOf(lines.filter((l) => !absent.has(l.seg_id)));
  const transcripts = new Map<string, { start: number; end: number; text: string; speaker: null; chunk: number }[]>();
  for (const [engine, pieces] of engines) {
    const hyp = tokens(pieces.filter((p) => !extra.has(p.id)));
    const { pair } = align(kept.map((t) => t.w), hyp.map((t) => t.w));
    const chunkAt = new Map<number, number>();
    kept.forEach((t, i) => { if (pair[i]! >= 0 && hyp[pair[i]!]!.w === t.w) chunkAt.set(pair[i]!, t.line.chunk); });
    const [first, last] = [Math.min(...chunkAt.keys()), Math.max(...chunkAt.keys())];
    const text = new Map<number, string[]>();
    let chunk = chunkAt.get(first)!;
    for (let j = first; j <= last; j++) {
      chunk = chunkAt.get(j) ?? chunk;
      text.set(chunk, [...(text.get(chunk) ?? []), hyp[j]!.raw]);
    }
    transcripts.set(engine, [...text].map(([c, raws]) => ({ start: c, end: c, text: raws.filter(Boolean).join(" "), speaker: null, chunk: c })));
  }
  return { lines: lines.map((l) => (absent.has(l.seg_id) ? { ...l, status: "unresolved" } : l)), absent, extra, transcripts };
}
