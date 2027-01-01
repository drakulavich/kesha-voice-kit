import { describe, expect, it } from "vitest";
import {
  TRANSCRIBE_TIMEOUT_FLOOR_MS,
  TRANSCRIBE_TIMEOUT_PER_SECOND_MS,
  transcribeTimeoutMs,
} from "../src/lib/dictation-config";

describe("transcribeTimeoutMs", () => {
  it("gives a short recording only the floor (#944)", () => {
    expect(transcribeTimeoutMs(0)).toBe(TRANSCRIBE_TIMEOUT_FLOOR_MS);
    expect(transcribeTimeoutMs(30)).toBe(
      TRANSCRIBE_TIMEOUT_FLOOR_MS + 30 * TRANSCRIBE_TIMEOUT_PER_SECOND_MS,
    );
  });

  it("gives the longest recording an hour and a minute (#944)", () => {
    expect(transcribeTimeoutMs(1_800)).toBe(3_660_000);
  });

  it("rounds fractional recording seconds up and never falls below the floor", () => {
    expect(transcribeTimeoutMs(1.2)).toBe(
      TRANSCRIBE_TIMEOUT_FLOOR_MS + 2 * TRANSCRIBE_TIMEOUT_PER_SECOND_MS,
    );
    expect(transcribeTimeoutMs(-5)).toBe(TRANSCRIBE_TIMEOUT_FLOOR_MS);
    expect(transcribeTimeoutMs(Number.NaN)).toBe(TRANSCRIBE_TIMEOUT_FLOOR_MS);
  });
});
