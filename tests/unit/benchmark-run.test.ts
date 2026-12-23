import { describe, expect, test } from "bun:test";
import { alive, cleanEnv, run } from "../../scripts/benchmark-run";

// The benchmark runs on macOS; Windows has no process groups to kill.
describe.skipIf(process.platform === "win32")("benchmark run", () => {
  test("a timeout ends the grandchildren too", async () => {
    const done = await run(["sh", "-c", "sleep 4; true"], {}, 200);

    expect(done.code).not.toBe(0);
    expect(done.seconds).toBeLessThan(3);
  });

  test("the shell's KESHA_ preferences stay out of a measured program", () => {
    const before = process.env.KESHA_ASR;
    process.env.KESHA_ASR = "parakeet";
    try {
      const env = cleanEnv({ KESHA_HOME: "/h" });

      expect([env.KESHA_ASR, env.KESHA_HOME, env.PATH]).toEqual([undefined, "/h", process.env.PATH]);
    } finally {
      if (before === undefined) delete process.env.KESHA_ASR;
      else process.env.KESHA_ASR = before;
    }
  });

  test("a child ended by a signal is not alive", async () => {
    const child = Bun.spawn(["sleep", "4"]);
    expect(alive(child)).toBe(true);

    child.kill("SIGKILL");
    await child.exited;

    expect(alive(child)).toBe(false);
  });
});
