import { describe, expect, test } from "bun:test";
import { pidIsAlive, stubbornShell, trackPid } from "./process";

function spawnStub(label: string): Bun.Subprocess {
  const proc = Bun.spawn(["sh", "-c", stubbornShell("TERM INT"), label], { stdout: "ignore", stderr: "ignore" });
  proc.unref();
  trackPid(proc.pid);
  return proc;
}

// Run with `--max-concurrency=2`: the third test gets its slot only after the quiet one's hooks, so its start proves that pass is over.
describe.concurrent("leak guard under concurrency", () => {
  const stubRunning = Promise.withResolvers<true>();
  const quietTestOver = Promise.withResolvers<true>();

  test("holds a stub", async () => {
    const proc = spawnStub("kesha-held-stub");
    stubRunning.resolve(true);
    await quietTestOver.promise;
    const survived = pidIsAlive(proc.pid);
    proc.kill("SIGKILL");
    await proc.exited;
    expect(survived).toBe(true);
  });

  test("ends while the stub runs", async () => {
    await stubRunning.promise;
  });

  test("leaks a stub", () => {
    spawnStub("kesha-leaked-stub");
    quietTestOver.resolve(true);
  });
});
