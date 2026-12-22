import { describe, expect, test } from "bun:test";
import { resolveKeepAlive } from "../../src/serve/keep-alive";

describe("resolveKeepAlive", () => {
  test.each([
    ["30s", 30_000],
    ["5m", 300_000],
    ["1h30m", 5_400_000],
    ["90", 90_000],
    ["1.5", 1_500],
    ["500ms", 500],
    ["0", 0],
    ["-0", 0],
    ["-1", Infinity],
    ["-5m", Infinity],
    ["2147483647ms", 2_147_483_647],
  ])("--keep-alive %s is %d ms", (flag, ms) => {
    expect(resolveKeepAlive(flag, {})).toBe(ms);
  });

  test("the flag outranks KESHA_KEEP_ALIVE, which outranks 5m; an empty variable is unset", () => {
    expect(resolveKeepAlive("1h", { KESHA_KEEP_ALIVE: "10s" })).toBe(3_600_000);
    expect(resolveKeepAlive(undefined, { KESHA_KEEP_ALIVE: "10s" })).toBe(10_000);
    expect(resolveKeepAlive(undefined, { KESHA_KEEP_ALIVE: "" })).toBe(300_000);
    expect(resolveKeepAlive(undefined, {})).toBe(300_000);
  });

  test.each([
    ["5x", undefined, "--keep-alive 5x is not a duration"],
    ["", undefined, "--keep-alive  is not a duration"],
    [undefined, "soon", "KESHA_KEEP_ALIVE soon is not a duration"],
    ["2147483648ms", undefined, "--keep-alive 2147483648ms is over 24 days: use -1"],
  ])("--keep-alive %p with KESHA_KEEP_ALIVE %p fails naming its source", (flag, env, message) => {
    expect(() => resolveKeepAlive(flag, { KESHA_KEEP_ALIVE: env })).toThrow(
      expect.objectContaining({ code: "E_INVALID_ARG", message: expect.stringContaining(message) }),
    );
  });
});
