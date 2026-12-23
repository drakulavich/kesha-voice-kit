import { describe, expect, test } from "bun:test";
import { run } from "../../scripts/benchmark-run";

// The benchmark runs on macOS; Windows has no process groups to kill.
describe.skipIf(process.platform === "win32")("benchmark run", () => {
  test("a timeout ends the grandchildren too", async () => {
    const done = await run(["sh", "-c", "sleep 4; true"], {}, 200);

    expect(done.code).not.toBe(0);
    expect(done.seconds).toBeLessThan(3);
  });
});
