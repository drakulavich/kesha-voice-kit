import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { addSkipReasons, type Suite } from "../../.github/scripts/skip-reasons";
import { tempDir } from "../helpers/temp-dir";

const SOURCE = `const posixTest = test.if(process.platform !== "win32");

// Windows has no signals.
test.skipIf(process.platform === "win32")("direct", () => {});
posixTest("alias", () => {});
describe.skipIf(!has("ffmpeg"))("group", () => {
  test("inner", () => {});
});
test("no gate", () => {});
test.skipIf(process.platform !== "win32")(
  "split over lines",
  () => {},
);
(isArm ? it.skip : it)("choice", () => {});
const readOnlyTest = canChmod ? test : test.skip;
readOnlyTest("chosen alias", () => {});
describe.skipIf(true)("skipped group", () => {
  test.skipIf(false)("gated again", () => {});
});
`;

function described(line: number, suiteLine?: number): string | undefined {
  const dir = tempDir("kesha-skip-reasons-");
  writeFileSync(join(dir, "a.test.ts"), SOURCE);
  const annotation: { type: string; description?: string } = { type: "skipped" };
  const test = { location: { file: "a.test.ts", line }, attempts: [{ annotations: [annotation] }] };
  const suite: Suite = suiteLine ? { suites: [{ location: { file: "a.test.ts", line: suiteLine }, tests: [test] }] } : { tests: [test] };
  addSkipReasons([suite], dir);
  return annotation.description;
}

describe("addSkipReasons", () => {
  test("gives the condition and the comment above the gate", () => {
    expect(described(4)).toBe('skipIf(process.platform === "win32"): Windows has no signals.');
  });

  test("follows an alias to the gate it was declared with", () => {
    expect(described(5)).toBe('if(process.platform !== "win32")');
  });

  test("takes the gate of the enclosing describe, with a call inside the condition", () => {
    expect(described(7, 6)).toBe('skipIf(!has("ffmpeg"))');
  });

  test("finds the gate above a name on its own line", () => {
    expect(described(11)).toBe('skipIf(process.platform !== "win32")');
  });

  test("gives the whole expression when it picks between it and it.skip", () => {
    expect(described(14)).toBe("(isArm ? it.skip : it)");
  });

  test("gives the choice an alias was declared with", () => {
    expect(described(16)).toBe("canChmod ? test : test.skip");
  });

  test("gives no reason when the test and its describe are both gated", () => {
    expect(described(18, 17)).toBeUndefined();
  });

  test("still explains the other tests when a source cannot be read", () => {
    const dir = tempDir("kesha-skip-reasons-");
    writeFileSync(join(dir, "a.test.ts"), SOURCE);
    const skipped = (file: string) => ({ location: { file, line: 4 }, attempts: [{ annotations: [{ type: "skipped" }] }] });
    expect(addSkipReasons([{ tests: [skipped("."), skipped("a.test.ts")] }], dir)).toEqual({ explained: 1, unexplained: 1 });
  });

  test("leaves the reason empty when the source shows no gate", () => {
    expect(described(9)).toBeUndefined();
  });
});
