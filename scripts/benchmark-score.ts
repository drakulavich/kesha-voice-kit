/** The scoring of scripts/benchmark.ts, by the rules #1830 set before the run. */

export function normalize(text: string): string[] {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/(?<=\d)\s(?=\d{3}(?!\d))/g, "")
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
}

export function align(reference: string[], hypothesis: string[]): { errors: number; longestDeletion: number } {
  const cost = Array.from({ length: reference.length + 1 }, (_, i) => Array.from({ length: hypothesis.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= reference.length; i++) {
    for (let j = 1; j <= hypothesis.length; j++) {
      const substitution = cost[i - 1]![j - 1]! + (reference[i - 1] === hypothesis[j - 1] ? 0 : 1);
      cost[i]![j] = Math.min(substitution, cost[i - 1]![j]! + 1, cost[i]![j - 1]! + 1);
    }
  }
  let i = reference.length;
  let j = hypothesis.length;
  let run = 0;
  let longestDeletion = 0;
  while (i > 0 || j > 0) {
    const deletion = i > 0 && cost[i]![j] === cost[i - 1]![j]! + 1;
    const substitution = i > 0 && j > 0 && cost[i]![j] === cost[i - 1]![j - 1]! + (reference[i - 1] === hypothesis[j - 1] ? 0 : 1);
    // Staying in a run on a tie keeps one dropped stretch from being split in two.
    if (deletion && (run > 0 || !substitution)) {
      i--;
      longestDeletion = Math.max(longestDeletion, ++run);
      continue;
    }
    run = 0;
    if (substitution) i--;
    j--;
  }
  return { errors: cost[reference.length]![hypothesis.length]!, longestDeletion };
}

export type Clip = { id: string; reference: string; speaker?: string } & ({ text: string } | { error: string });

export function score(clips: Clip[]) {
  const totals = { words: 0, errors: 0, digitFreeWords: 0, digitFreeErrors: 0, empty: 0, droppedStretch: 0 };
  const speakers: Record<string, { words: number; errors: number }> = {};
  const failures: { id: string; error: string }[] = [];
  for (const clip of clips) {
    if ("error" in clip) failures.push({ id: clip.id, error: clip.error });
    const reference = normalize(clip.reference);
    const hypothesis = normalize("text" in clip ? clip.text : "");
    const { errors, longestDeletion } = align(reference, hypothesis);
    totals.words += reference.length;
    totals.errors += errors;
    if (!/\p{Nd}/u.test(clip.reference)) {
      totals.digitFreeWords += reference.length;
      totals.digitFreeErrors += errors;
    }
    if (reference.length > 0 && hypothesis.length === 0) totals.empty++;
    if (longestDeletion >= 5) totals.droppedStretch++;
    if (clip.speaker !== undefined) {
      const speaker = (speakers[clip.speaker] ??= { words: 0, errors: 0 });
      speaker.words += reference.length;
      speaker.errors += errors;
    }
  }
  return {
    clips: clips.length,
    words: totals.words,
    errors: totals.errors,
    wer: totals.errors / totals.words,
    werWithoutDigits: totals.digitFreeErrors / totals.digitFreeWords,
    empty: totals.empty,
    droppedStretch: totals.droppedStretch,
    failures,
    speakers: Object.fromEntries(Object.entries(speakers).map(([id, s]) => [id, s.errors / s.words])),
  };
}

export type Timing = { system: string; round: number; id: string; audio: number; seconds: number; failed: boolean };

/** A fast failure would look like speed, so a clip that failed anywhere leaves every system's sums (#1830). */
function rtf(timings: Timing[], excluded: string[]) {
  const kept = timings.filter((t) => !excluded.includes(t.id));
  const result: Record<string, number> = {};
  for (const system of new Set(kept.map((t) => t.system))) {
    const own = kept.filter((t) => t.system === system);
    const rounds = [...new Set(own.map((t) => t.round))].map((round) => {
      const clips = own.filter((t) => t.round === round);
      return clips.reduce((sum, t) => sum + t.seconds, 0) / clips.reduce((sum, t) => sum + t.audio, 0);
    });
    rounds.sort((a, b) => a - b);
    result[system] = rounds[Math.floor(rounds.length / 2)]!;
  }
  return result;
}

export function speedTables(rows: (Timing & { set: string; mode: "fresh" | "resident" })[], sets: string[]) {
  return sets.flatMap((set) => {
    const own = rows.filter((r) => r.set === set);
    const excluded = [...new Set(own.filter((r) => r.failed).map((r) => r.id))].sort();
    return (["fresh", "resident"] as const).map((mode) => ({
      set,
      mode,
      excluded,
      rtf: rtf(
        own.filter((r) => r.mode === mode),
        excluded,
      ),
    }));
  });
}
