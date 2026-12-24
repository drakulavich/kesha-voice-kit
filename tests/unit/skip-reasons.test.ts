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
test.skipIf(false).skipIf(true)("chained", () => {}); // @chained
describe.skipIf(false)("outer", () => { // @inactive
  chosenElsewhere("named callback", body); // @unrecognised
  test.skipIf(true)("named callback", body); // @named
});
{
  const posixTest = test.skip;
  posixTest("shadowed", () => {}); // @shadow
}
test.skipIf(false)("a", () => {}); test.skipIf(true)("b", () => {}); // @sameline
function row() {
  test("from a helper", () => {}); // @helper
}
describe.skipIf(process.platform === "linux")("rows", () => { // @group
  row();
});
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

  test.each(["nested", "bare", "ungated", "chained", "named", "shadow", "sameline", "helper"])("leaves the %s skip without a reason", (mark) => {
    expect(described(mark)).toBeUndefined();
  });

  test("takes the gate of the report's suite for a test a helper declares", () => {
    const dir = tempDir("kesha-skip-reasons-");
    writeFileSync(join(dir, "a.test.ts"), SOURCE);
    const skipped = skippedAt("a.test.ts", "helper");
    addSkipReasons([{ suites: [{ location: { file: "a.test.ts", line: lineOf("group") }, tests: [skipped] }] }], dir);
    expect(skipped.attempts[0]!.annotations[0]!.description).toBe('skipIf(process.platform === "linux")');
  });

  test("does not borrow the report's suite gate for a test it does not recognise", () => {
    const dir = tempDir("kesha-skip-reasons-");
    writeFileSync(join(dir, "a.test.ts"), SOURCE);
    const skipped = skippedAt("a.test.ts", "unrecognised");
    addSkipReasons([{ suites: [{ location: { file: "a.test.ts", line: lineOf("inactive") }, tests: [skipped] }] }], dir);
    expect(skipped.attempts[0]!.annotations[0]!.description).toBeUndefined();
  });

  test("keeps a description the report already has", () => {
    const dir = tempDir("kesha-skip-reasons-");
    writeFileSync(join(dir, "a.test.ts"), SOURCE);
    const skipped = skippedAt("a.test.ts", "direct");
    skipped.attempts[0]!.annotations[0]!.description = "TODO";
    addSkipReasons([{ tests: [skipped] }], dir);
    expect(skipped.attempts[0]!.annotations[0]!.description).toBe("TODO");
  });

  test("still explains the other tests when a source cannot be read", () => {
    const dir = tempDir("kesha-skip-reasons-");
    writeFileSync(join(dir, "a.test.ts"), SOURCE);
    const suites: Suite[] = [{ tests: [skippedAt(".", "direct"), skippedAt("a.test.ts", "direct")] }];
    expect(addSkipReasons(suites, dir)).toEqual({ explained: 1, unexplained: 1 });
  });
});
