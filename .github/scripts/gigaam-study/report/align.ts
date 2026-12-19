export const simple = (s: string) => s.replaceAll("<unk>", " ").toLowerCase().replaceAll("ё", "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);

// Levenshtein over words: the errors, and for each reference word the transcript word it is paired with (-1 when missing).
export function align(ref: string[], hyp: string[]): { errors: number; pair: Int32Array } {
  const wide = hyp.length + 1;
  const move = new Uint8Array((ref.length + 1) * wide);
  let prev = Int32Array.from({ length: wide }, (_, j) => j);
  move.fill(3, 1, wide);
  for (let i = 1; i <= ref.length; i++) {
    const cur = new Int32Array(wide);
    cur[0] = i;
    move[i * wide] = 2;
    for (let j = 1; j < wide; j++) {
      const both = prev[j - 1]! + (ref[i - 1] === hyp[j - 1] ? 0 : 1);
      const best = Math.min(both, prev[j]! + 1, cur[j - 1]! + 1);
      cur[j] = best;
      move[i * wide + j] = best === both ? 1 : best === prev[j]! + 1 ? 2 : 3;
    }
    prev = cur;
  }
  const pair = new Int32Array(ref.length).fill(-1);
  for (let [i, j] = [ref.length, hyp.length]; i > 0 || j > 0; ) {
    const step = move[i * wide + j];
    if (step === 1) pair[--i] = --j;
    else if (step === 2) i--;
    else j--;
  }
  return { errors: prev[hyp.length]!, pair };
}
