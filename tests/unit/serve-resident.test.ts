import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Clock, ResidentEngine } from "../../src/serve/resident";
import { wav, writeLoopEngine } from "../helpers/loop-engine";
import { waitForPidExit } from "../helpers/process";
import { tempDir } from "../helpers/temp-dir";

/** A clock the test moves; `fire` runs the timers due by `at`. */
function testClock(start: number): Clock & { at: number; timers: number[]; fire: () => void } {
  const pending: { due: number; fn: () => void }[] = [];
  const clock = {
    at: start,
    timers: [] as number[],
    now: () => clock.at,
    after(ms: number, fn: () => void) {
      clock.timers.push(ms);
      const timer = { due: clock.at + ms, fn };
      pending.push(timer);
      return () => {
        const i = pending.indexOf(timer);
        if (i >= 0) pending.splice(i, 1);
      };
    },
    fire: () => {
      const due = pending.filter((timer) => timer.due <= clock.at);
      for (const timer of due) {
        pending.splice(pending.indexOf(timer), 1);
        timer.fn();
      }
    },
  };
  return clock;
}

async function setup(keepAliveMs: number, clock: Clock) {
  const dir = tempDir("kesha-resident-");
  const bin = writeLoopEngine(dir);
  const write = async (tag: string) => {
    const path = join(dir, `${tag}.wav`);
    writeFileSync(path, Buffer.from(await wav(1, tag).arrayBuffer()));
    return path;
  };
  const audio = await write("one");
  const engine = new ResidentEngine(keepAliveMs, clock, () => bin);
  const spawned = () =>
    readFileSync(join(dir, "calls.log"), "utf8")
      .split("\n")
      .filter((line) => line.startsWith("spawn "))
      .map((line) => Number(line.slice(6)));
  const lines = () => readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n");
  return { engine, dir, audio, write, spawned, lines };
}

describe("ResidentEngine on a clock the test sets", () => {
  test("the keep-alive timer starts when the queue empties, not when a request ends", async () => {
    const clock = testClock(1_000);
    const { engine, audio } = await setup(300_000, clock);
    expect(await engine.transcribe(audio, new AbortController().signal)).toEqual({ text: "текст one", asr: expect.anything(), warnings: [] });
    expect(clock.timers).toEqual([]);
    engine.idle();
    expect(clock.timers).toEqual([300_000]);
    expect(engine.ps()?.until).toBe(301_000);
    await engine.shutdown();
  });

  test("between a request's end and the empty queue, ps says the Engine stays until now", async () => {
    const clock = testClock(1_000);
    const { engine, audio } = await setup(300_000, clock);
    await engine.transcribe(audio, new AbortController().signal);
    clock.at = 2_000;
    expect(engine.ps()?.until).toBe(2_000);
    await engine.shutdown();
  });

  test("the keep-alive of an Engine that died idle does not stop the next one", async () => {
    const clock = testClock(0);
    const { engine, audio, spawned } = await setup(60_000, clock);
    await engine.transcribe(audio, new AbortController().signal);
    engine.idle();
    process.kill(spawned()[0]!, "SIGKILL");
    while (engine.ps()) await Bun.sleep(10);
    await engine.transcribe(audio, new AbortController().signal);
    clock.at = 60_000;
    clock.fire();
    expect(engine.ps()?.until).toBe(60_000);
    expect(spawned()).toHaveLength(2);
    await engine.shutdown();
  });

  test("the keep-alive of a stopped Engine does not stop the next one", async () => {
    const clock = testClock(0);
    const { engine, audio } = await setup(60_000, clock);
    await engine.transcribe(audio, new AbortController().signal);
    engine.idle();
    await engine.shutdown();
    await engine.transcribe(audio, new AbortController().signal);
    clock.at = 60_000;
    clock.fire();
    expect(engine.ps()?.until).toBe(60_000);
    await engine.shutdown();
  });

  test("a request that starts in time cancels the keep-alive, so its Engine runs past the old deadline", async () => {
    const clock = testClock(0);
    const { engine, dir, audio, write, spawned } = await setup(60_000, clock);
    const held = await write("held");
    await engine.transcribe(audio, new AbortController().signal);
    engine.idle();
    const request = engine.transcribe(held, new AbortController().signal);
    clock.at = 60_000;
    clock.fire();
    expect(engine.ps()?.until).toBe("running");
    writeFileSync(join(dir, "release"), "");
    expect((await request).text).toBe("текст held");
    expect(spawned()).toHaveLength(1);
    await engine.shutdown();
  });

  test("a request refused because its client left drops the old deadline", async () => {
    const clock = testClock(0);
    const { engine, audio } = await setup(60_000, clock);
    await engine.transcribe(audio, new AbortController().signal);
    engine.idle();
    await expect(engine.transcribe(audio, AbortSignal.abort())).rejects.toMatchObject({ code: "E_INTERRUPTED" });
    clock.at = 5_000;
    expect(engine.ps()?.until).toBe(5_000);
    await engine.shutdown();
  });

  test.each([
    ["stop", "shutdown"],
    ["shutdown", "stop"],
  ] as const)("a request that saw %s, then %s, settles after its Engine exits", async (first, second) => {
    const { engine, dir, write } = await setup(60_000, testClock(0));
    writeFileSync(join(dir, "linger"), "");
    const request = engine.transcribe(await write("held"), new AbortController().signal);
    void engine[first]();
    void engine[second]();
    writeFileSync(join(dir, "release"), "");
    expect((await request).text).toBe("текст held");
    expect(engine.ps()).toBeNull();
  });

  test("a shutdown that waited for the old Engine leaves the new one running", async () => {
    const { engine, dir, audio, write, spawned } = await setup(60_000, testClock(0));
    writeFileSync(join(dir, "linger"), "");
    const held = await write("held");
    await engine.transcribe(audio, new AbortController().signal);
    const stopped = engine.shutdown();
    const next = engine.transcribe(held, new AbortController().signal);
    await Promise.all([stopped, engine.shutdown()]);
    while (!existsSync(join(dir, `${spawned()[1]}.held`))) await Bun.sleep(10);
    expect(engine.ps()?.until).toBe("running");
    writeFileSync(join(dir, "release"), "");
    expect((await next).text).toBe("текст held");
    await engine.shutdown();
  });

  test("the timer firing stops the Engine", async () => {
    const clock = testClock(0);
    const { engine, audio, spawned } = await setup(60_000, clock);
    await engine.transcribe(audio, new AbortController().signal);
    engine.idle();
    clock.at = 60_000;
    clock.fire();
    expect(engine.ps()?.until).toBe("stopping");
    await engine.shutdown();
    expect(engine.ps()).toBeNull();
    expect(await waitForPidExit(spawned()[0]!)).toBe(true);
  });

  test("a queue that empties again without a request on the Engine restarts the keep-alive", async () => {
    const clock = testClock(0);
    const { engine, audio, spawned } = await setup(60_000, clock);
    await engine.transcribe(audio, new AbortController().signal);
    engine.idle();
    clock.at = 50_000;
    engine.idle();
    clock.at = 60_000;
    clock.fire();
    expect(engine.ps()?.until).toBe(110_000);
    clock.at = 110_000;
    clock.fire();
    expect(engine.ps()?.until).toBe("stopping");
    await engine.shutdown();
    expect(await waitForPidExit(spawned()[0]!)).toBe(true);
  });

  test("after a sleep past the deadline, the expired Engine stops before a new one spawns", async () => {
    const clock = testClock(0);
    const { engine, audio, spawned } = await setup(60_000, clock);
    await engine.transcribe(audio, new AbortController().signal);
    engine.idle();
    clock.at = 60_000;
    await engine.transcribe(audio, new AbortController().signal);
    const [first, second] = spawned();
    expect(await waitForPidExit(first!)).toBe(true);
    expect(second).toBeNumber();
    await engine.shutdown();
  });

  test("a request right after an idle stop waits for the old Engine to exit before it spawns", async () => {
    const { engine, dir, audio, spawned, lines } = await setup(0, testClock(0));
    writeFileSync(join(dir, "linger"), "");
    await engine.transcribe(audio, new AbortController().signal);
    engine.idle();
    await engine.transcribe(audio, new AbortController().signal);
    const [first, second] = spawned();
    expect(lines().filter((line) => /^(exit|spawn) /.test(line))).toEqual([`spawn ${first}`, `exit ${first}`, `spawn ${second}`]);
    await engine.shutdown();
  });

  test("a second stop while the Engine exits still says stopped", async () => {
    const { engine, dir, audio } = await setup(60_000, testClock(0));
    writeFileSync(join(dir, "linger"), "");
    await engine.transcribe(audio, new AbortController().signal);
    engine.idle();
    expect([engine.stop(), engine.ps()?.until, engine.stop()]).toEqual(["stopped", "stopping", "stopped"]);
    await engine.shutdown();
    expect(engine.stop()).toBe("no model loaded");
  });

  test("a client that leaves while the old Engine exits spawns no new one", async () => {
    const { engine, dir, audio, spawned } = await setup(0, testClock(0));
    writeFileSync(join(dir, "linger"), "");
    await engine.transcribe(audio, new AbortController().signal);
    engine.idle();
    const gone = new AbortController();
    const request = engine.transcribe(audio, gone.signal);
    gone.abort();
    await expect(request).rejects.toMatchObject({ code: "E_INTERRUPTED" });
    expect(spawned()).toHaveLength(1);
  });

  test("an answer that arrives after its client left does not leave the dying Engine to the next request", async () => {
    const { engine, dir, audio, write, spawned } = await setup(60_000, testClock(0));
    const gone = new AbortController();
    const request = engine.transcribe(await write("parting"), gone.signal);
    const settled = expect(request).rejects.toMatchObject({ code: "E_INTERRUPTED" });
    while (!existsSync(join(dir, "calls.log")) || !existsSync(join(dir, `${spawned()[0]}.parting`))) await Bun.sleep(10);
    await Bun.sleep(50);
    gone.abort();
    await settled;
    expect((await engine.transcribe(audio, new AbortController().signal)).text).toBe("текст one");
    expect(spawned()).toHaveLength(2);
    await engine.shutdown();
  });

  test("an Engine that died unseen fails its request with its exit, and the next request gets a new one", async () => {
    const { engine, audio, spawned } = await setup(60_000, testClock(0));
    await engine.transcribe(audio, new AbortController().signal);
    process.kill(spawned()[0]!, "SIGKILL");
    Bun.sleepSync(50);
    await expect(engine.transcribe(audio, new AbortController().signal)).rejects.toMatchObject({
      code: "E_INTERNAL",
      message: expect.stringContaining(process.platform === "win32" ? "exited with code 1" : "SIGKILL"),
    });
    expect((await engine.transcribe(audio, new AbortController().signal)).text).toBe("текст one");
    expect(spawned()).toHaveLength(2);
    await engine.shutdown();
  });

  test("a stray stdout line fails its request and stops the Engine, so the next request gets its own answer", async () => {
    const { engine, audio, write, spawned } = await setup(60_000, testClock(0));
    await expect(engine.transcribe(await write("stray"), new AbortController().signal)).rejects.toMatchObject({ code: "E_ENGINE_PROTOCOL" });
    expect((await engine.transcribe(audio, new AbortController().signal)).text).toBe("текст one");
    expect(spawned()).toHaveLength(2);
    await engine.shutdown();
  });

  test("client A disconnects just after its answer, while B runs in the same Engine", async () => {
    const { engine, audio, write, spawned } = await setup(60_000, testClock(0));
    const a = new AbortController();
    await engine.transcribe(audio, a.signal);
    const b = engine.transcribe(await write("slow"), new AbortController().signal);
    a.abort();
    expect((await b).text).toBe("текст slow");
    expect(spawned()).toHaveLength(1);
    await engine.shutdown();
  });
});
