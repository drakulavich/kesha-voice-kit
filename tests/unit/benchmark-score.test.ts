import { describe, expect, test } from "bun:test";
import { align, normalize, score, speedTables, type Clip } from "../../scripts/benchmark-score";

describe("benchmark scoring", () => {
  test("normalises case, ё, bracketed tags, digit groups and punctuation", () => {
    for (const [text, expected] of [
      ["Ёлка, ПРИВЕТ!", "елка привет"],
      ["well [dramatic pause] yes", "well yes"],
      ["около 40 000 человек и 1 250 000", "около 40000 человек и 1250000"],
      ["rooms 4 12", "rooms 4 12"],
      ["don't stop—now", "don t stop now"],
      ["a \u0301 b", "a b"],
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
      { id: "4", reference: "a b c d e", text: "a" },
      { id: "5", reference: "\u0663 z", text: "\u0663 z" },
    ];

    expect(score(clips)).toEqual({
      clips: 5,
      words: 17,
      errors: 12,
      wer: 12 / 17,
      werWithoutDigits: 11 / 13,
      empty: 1,
      droppedStretch: 1,
      failures: [{ id: "3", error: "timeout" }],
      speakers: { s1: 6 / 8, s2: 1 },
    });
  });
});

describe("benchmark timing", () => {
  test("RTF is the median round total over audio seconds; a clip that failed anywhere in a set leaves both modes and every system", () => {
    const timing = (system: string, round: number, id: string, seconds: number, mode: "fresh" | "resident" = "resident", failed = false) => ({
      set: "s",
      system,
      mode,
      round,
      id,
      audio: 10,
      seconds,
      failed,
    });

    expect(
      speedTables(
        [
          timing("a", 1, "x", 1),
          timing("a", 2, "x", 3),
          timing("a", 3, "x", 2),
          timing("b", 1, "x", 4),
          timing("b", 2, "x", 4),
          timing("b", 3, "x", 4),
          timing("a", 1, "y", 9),
          timing("a", 2, "y", 9),
          timing("b", 1, "y", 9),
          timing("b", 2, "y", 0.1, "fresh", true),
          timing("a", 1, "x", 5, "fresh"),
          timing("a", 1, "y", 7, "fresh"),
        ],
        ["s"],
      ),
    ).toEqual([
      { set: "s", mode: "fresh", excluded: ["y"], rtf: { a: 0.5 } },
      { set: "s", mode: "resident", excluded: ["y"], rtf: { a: 0.2, b: 0.4 } },
    ]);
  });
});
