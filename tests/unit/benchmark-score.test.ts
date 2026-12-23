import { describe, expect, test } from "bun:test";
import { align, normalize, score, type Clip } from "../../scripts/benchmark-score";

describe("benchmark scoring", () => {
  test("normalises case, ё, bracketed tags, digit groups and punctuation", () => {
    for (const [text, expected] of [
      ["Ёлка, ПРИВЕТ!", "елка привет"],
      ["well [dramatic pause] yes", "well yes"],
      ["около 40 000 человек и 1 250 000", "около 40000 человек и 1250000"],
      ["rooms 4 12", "rooms 4 12"],
      ["don't stop—now", "don t stop now"],
      ["й в разложенной форме: и\u0306", "й в разложенной форме й"],
    ] as const) {
      expect(normalize(text).join(" "), text).toBe(expected);
    }
  });

  test("counts word errors and the longest run of deleted reference words", () => {
    for (const [reference, hypothesis, errors, longestDeletion] of [
      ["a b c", "a b c", 0, 0],
      ["a b c", "a x c", 1, 0],
      ["a b c", "a b c d", 1, 0],
      ["a b c d e f g", "a g", 5, 5],
      ["a b c d e f g", "a c e g", 3, 1],
      ["a b c", "", 3, 3],
    ] as const) {
      expect(align(normalize(reference), normalize(hypothesis)), `${reference} / ${hypothesis}`).toEqual({ errors, longestDeletion });
    }
  });

  test("totals a set: WER over words, digit-free WER, empties, dropped stretches, speakers, failures", () => {
    const clips: Clip[] = [
      { id: "1", speaker: "s1", reference: "a b c d e f", text: "a" },
      { id: "2", speaker: "s1", reference: "room 12", text: "room twelve" },
      { id: "3", speaker: "s2", reference: "x y", error: "timeout" },
    ];

    expect(score(clips)).toEqual({
      clips: 3,
      words: 10,
      errors: 8,
      wer: 0.8,
      werWithoutDigits: 7 / 8,
      empty: 1,
      droppedStretch: 1,
      failures: [{ id: "3", error: "timeout" }],
      speakers: { s1: 6 / 8, s2: 1 },
    });
  });
});
