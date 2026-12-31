import { describe, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { alive, cleanEnv, installed, interpreter, run, timeResident, type Answer, type Resident } from "../../scripts/benchmark-run";
import { waitForPidExit, waitForPidFile } from "../helpers/process";
import { tempDir } from "../helpers/temp-dir";

/**
 * `run`, whose timeout fires once the shell program has written its pid to `$0`, however slow its start (#2009).
 * It writes from a subshell: a trap that runs before `echo … > file` is over would print into that file.
 */
function runUntilReady(program: string, pidFile = join(tempDir("kesha-benchmark-"), "pid")): ReturnType<typeof run> {
  const timer = spyOn(globalThis, "setTimeout").mockImplementationOnce(((fire: () => void) => void waitForPidFile(pidFile).then(fire)) as never);
  try {
    return run(["sh", "-c", program, pidFile], {}, 200);
  } finally {
    timer.mockRestore();
  }
}

// The benchmark runs on macOS; Windows has no process groups to kill.
describe.skipIf(process.platform === "win32")("benchmark run", () => {
  test("a timeout ends the grandchildren too", async () => {
    const done = await run(["sh", "-c", "sleep 4; true"], {}, 200);

    expect(done.code).not.toBe(0);
    expect(done.seconds).toBeLessThan(3);
  });

  test("a timeout asks first, so the CLI can stop an Engine in a group of its own", async () => {
    const done = await runUntilReady(`trap 'sleep 1.2; echo engine stopped; exit 143' TERM; (echo $$ > "$0"); sleep 4 & wait`);

    expect([done.code, done.stdout]).toEqual([143, "engine stopped\n"]);
  }, 30_000);

  test("a timeout kills a program that ignores the request", async () => {
    const done = await runUntilReady(`trap '' TERM; (echo $$ > "$0"); sleep 4.5; true`);

    expect(done.code).toBe(128 + 9);
  }, 30_000);

  test("a timeout leaves no child that ignores the request and holds no pipe", async () => {
    const pidFile = join(tempDir("kesha-benchmark-"), "pid");
    const done = runUntilReady(`sh -c 'trap "" TERM; (echo $$ > "$0"); exec sleep 30 >/dev/null 2>&1' "$0" & wait`, pidFile);
    const pid = await waitForPidFile(pidFile);
    await done;

    expect(await waitForPidExit(pid)).toBe(true);
  }, 30_000);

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

/** Answers in turn, one list for each start; a start beyond the lists is an error. */
function residents(...answers: (Answer | Error)[][]) {
  const log: string[] = [];
  const start = async (): Promise<Resident> => {
    const own = answers.shift()!;
    const name = `p${log.filter((line) => line.endsWith("start")).length + 1}`;
    log.push(`${name} start`);
    return {
      alive: () => true,
      stop: async () => void log.push(`${name} stop`),
      transcribe: async (path) => {
        log.push(`${name} ${path}`);
        const answer = own.shift()!;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    };
  };
  return { log, start };
}
const clip = (id: string) => ({ id, path: id, reference: "", seconds: 1 });

describe("resident timing", () => {
  test("a failed clip is followed by a warm process, not by one that may have lost its Engine", async () => {
    const { log, start } = residents([{ text: "warm" }, { error: "HTTP 500" }], [{ text: "warm" }, { text: "b" }]);

    const { timings } = await timeResident(start, [clip("a"), clip("b")]);

    expect(timings.map((t) => [t.clip.id, t.failed])).toEqual([
      ["a", true],
      ["b", false],
    ]);
    expect(log).toEqual(["p1 start", "p1 a", "p1 a", "p1 stop", "p2 start", "p2 a", "p2 b", "p2 stop"]);
  });

  test("a process that ends after its answer is replaced by a warm one", async () => {
    const { log, start } = residents([{ text: "warm" }, { text: "a" }], [{ text: "warm" }, { text: "b" }]);

    await timeResident(async () => ({ ...(await start()), alive: () => false }), [clip("a"), clip("b")]);

    expect(log).toEqual(["p1 start", "p1 a", "p1 a", "p1 stop", "p2 start", "p2 a", "p2 b", "p2 stop"]);
  });

  test("a failed warm-up stops the process before it voids the run", async () => {
    const { log, start } = residents([{ error: "no model" }]);

    await expect(timeResident(start, [clip("a")])).rejects.toThrow("warm-up failed on a: no model");
    expect(log).toEqual(["p1 start", "p1 a", "p1 stop"]);
  });

  test("a request that throws stops the process, in the warm-up and after it", async () => {
    const warming = residents([new Error("EPIPE")]);
    const timing = residents([{ text: "warm" }, new Error("EPIPE")]);

    await expect(timeResident(warming.start, [clip("a")])).rejects.toThrow("EPIPE");
    await expect(timeResident(timing.start, [clip("a")])).rejects.toThrow("EPIPE");

    expect([warming.log.at(-1), timing.log.at(-1)]).toEqual(["p1 stop", "p1 stop"]);
  });
});

test("a tool's first line names its interpreter, through env or by path", () => {
  expect(interpreter("#!/usr/bin/env python3\nimport sys\n")).toEqual(["/usr/bin/env", "python3"]);
  expect(interpreter("#!/opt/whisper/bin/python\nimport sys\n")).toEqual(["/opt/whisper/bin/python"]);
  expect(interpreter("import sys\n")).toBeUndefined();
});

describe.skipIf(process.platform === "win32")("what a KESHA_HOME holds", () => {
  const home = (models: string, build = "1") => {
    const dir = tempDir("kesha-benchmark-");
    const bin = join(dir, "cache/engine/bin/kesha-engine");
    mkdirSync(dirname(bin), { recursive: true });
    writeFileSync(join(dir, "cache/models.json"), models);
    writeFileSync(bin, `#!/bin/sh\n# build ${build}\n[ "$*" = "models --json" ] && cat "$KESHA_CACHE_DIR/models.json"\n`);
    chmodSync(bin, 0o755);
    return dir;
  };

  test("another Engine build or another set of models is another installation", async () => {
    const stock = await installed(home('{"gigaam":false}'));

    expect(await installed(home('{"gigaam":false}'))).toEqual(stock);
    expect(await installed(home('{"gigaam":true}'))).not.toEqual(stock);
    expect(await installed(home('{"gigaam":false}', "2"))).not.toEqual(stock);
  });
});
