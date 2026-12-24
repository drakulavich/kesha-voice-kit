import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { addSkipReasons, type Suite } from "../../.github/scripts/skip-reasons";
import { tempDir } from "../helpers/temp-dir";

/** `@name` marks the line Bun reports for that test. */
const SOURCE = `const posixTest = test.if(process.platform !== "win32");
const chosen = canChmod ? test : test.skip;

// Windows has no signals.
test.skipIf(process.platform === "win32")("прямой", () => {}); // @direct
posixTest("alias", () => {}); // @alias
chosen("chosen alias", () => {}); // @chosen
;(isArm ? it.skip : it)("choice", () => {}); // @choice
describe.skipIf(!has("ffmpeg"))("group", () => {
  test("inner", () => {}); // @inner
});
test.skipIf(process.platform !== "win32")(
  "split over lines", // @split
  () => {},
);
describe.skipIf(false)("outer", () => {
  test.skipIf(
    true
  )("multiline gate", () => {}); // @nested
});
// Waits for a fix.
test.skip("plain", () => {}); // @commented
test.skip("no comment", () => {}); // @bare
test("no gate", () => {}); // @ungated
`;

const lineOf = (mark: string) => SOURCE.split("\n").findIndex((line) => line.includes(`// @${mark}`)) + 1;

function skippedAt(file: string, mark: string) {
  const annotation: { type: string; description?: string } = { type: "skipped" };
  return { location: { file, line: lineOf(mark) }, attempts: [{ annotations: [annotation] }] };
}

function described(mark: string): string | undefined {
  const dir = tempDir("kesha-skip-reasons-");
  writeFileSync(join(dir, "a.test.ts"), SOURCE);
  const skipped = skippedAt("a.test.ts", mark);
  addSkipReasons([{ tests: [skipped] }], dir);
  return skipped.attempts[0]!.annotations[0]!.description;
}

describe("addSkipReasons", () => {
  test.each([
    ["direct", 'skipIf(process.platform === "win32"): Windows has no signals.'],
    ["alias", 'if(process.platform !== "win32")'],
    ["chosen", "canChmod ? test : test.skip"],
    ["choice", "isArm ? it.skip : it"],
    ["inner", 'skipIf(!has("ffmpeg"))'],
    ["split", 'skipIf(process.platform !== "win32")'],
    ["commented", "Waits for a fix."],
  ])("explains the %s skip", (mark, reason) => {
    expect(described(mark)).toBe(reason);
  });

  test.each(["nested", "bare", "ungated"])("leaves the %s skip without a reason", (mark) => {
    expect(described(mark)).toBeUndefined();
  });

  test("still explains the other tests when a source cannot be read", () => {
    const dir = tempDir("kesha-skip-reasons-");
    writeFileSync(join(dir, "a.test.ts"), SOURCE);
    const suites: Suite[] = [{ tests: [skippedAt(".", "direct"), skippedAt("a.test.ts", "direct")] }];
    expect(addSkipReasons(suites, dir)).toEqual({ explained: 1, unexplained: 1 });
  });
});
