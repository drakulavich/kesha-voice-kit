import { describe, expect, test } from "bun:test";
import { parseArgs } from "../../.github/scripts/smoke-synthesis";

describe("parseArgs", () => {
  // The form all three ci.yml callers use; a regression here broke published-engine-smoke.
  test("bare work-dir keeps the full round-trip voice list", () => {
    const parsed = parseArgs(["/tmp/kesha-linux-synth"]);
    expect(parsed?.workDir).toBe("/tmp/kesha-linux-synth");
    expect(parsed?.noRoundtrip).toBe(false);
    expect(parsed?.voices.map((v) => v.voice)).toEqual(["en-am_michael"]);
  });

  test("--no-roundtrip sets the flag and keeps the voice list", () => {
    const parsed = parseArgs(["--no-roundtrip", "out"]);
    expect(parsed?.workDir).toBe("out");
    expect(parsed?.noRoundtrip).toBe(true);
    expect(parsed?.voices.map((v) => v.voice)).toEqual(["en-am_michael"]);
  });

  test("rejects a missing work-dir", () => {
    expect(parseArgs([])).toBeNull();
    expect(parseArgs(["--no-roundtrip"])).toBeNull();
  });

  // Only the darwin lane passes --text (#742); every other lane must keep the pangram.
  test("keeps the default sentence when --text is absent", () => {
    expect(parseArgs(["out"])?.voices.map((v) => v.text)).toEqual(["The quick brown fox jumps over the lazy dog."]);
  });

  test("--text overrides the sentence for every voice", () => {
    const parsed = parseArgs(["--text", "Kesha speaks.", "out"]);
    expect(parsed?.workDir).toBe("out");
    expect(parsed?.voices.map((v) => v.text)).toEqual(["Kesha speaks."]);
  });

  test("the text value is never mistaken for the work-dir", () => {
    expect(parseArgs(["--text", "Kesha speaks."])).toBeNull();
    expect(parseArgs(["out", "--text"])).toBeNull();
    expect(parseArgs(["--text", "--no-roundtrip", "out"])).toBeNull();
  });
});
