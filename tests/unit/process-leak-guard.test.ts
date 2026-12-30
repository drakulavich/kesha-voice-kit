import { describe, expect, test } from "bun:test";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pidIsAlive, reapLeakedProcesses, stubbornShell, trackPid, waitForPidExit, waitForPidFile } from "../helpers/process";
import { readRepoFile, repoPath } from "../helpers/repo";
import { tempDir } from "../helpers/temp-dir";

// The guard finds a leak through `ps`, which Windows does not have.
const posix = process.platform === "win32" ? test.skip : test;

/** `label` lands in argv as `$0`, which is what makes the fixture recognisable in `ps`. */
function spawnStubborn(label: string, ttlSeconds?: number): Bun.Subprocess {
  const proc = Bun.spawn(["sh", "-c", stubbornShell("TERM INT", ttlSeconds), label], {
    stdout: "ignore",
    stderr: "ignore",
  });
  proc.unref();
  return proc;
}

function spawnStranger(): Bun.Subprocess {
  const proc = Bun.spawn(["sleep", "300"], { stdout: "ignore", stderr: "ignore" });
  proc.unref();
  return proc;
}

/**
 * A child that exits only once its parent has become `sleep`, which never reaps: exiting earlier lets
 * the shell reap it first, and the pid is then simply gone (seen on CI as `Received: ""`). Bounded
 * (~30 s) and ends early when its parent is gone, so an interrupted run leaves no orphan behind.
 * `$$` is left for the parent's double quotes to expand, so the child holds the parent's own pid;
 * `$PPID` would re-point at an adopter once the parent exits. Every other `$` is the child's.
 * Its output goes nowhere, so it never holds the parent's captured stdout open.
 */
const WAIT_FOR_SLEEPING_PARENT =
  "sh -c \"i=0; until ps -o comm= -p $$ | grep -q 'sleep$'; do " +
  'kill -0 $$ 2>/dev/null || exit 0; i=\\$((i + 1)); [ \\$i -lt 600 ] || exit 0; sleep 0.05; done" >/dev/null 2>&1';

describe("process leak guard", () => {
  posix("reaps a tracked stub the test never killed, and names it", async () => {
    const proc = spawnStubborn("kesha-engine-leak-guard-fixture");
    const pid = trackPid(proc.pid);

    const leaked = await reapLeakedProcesses();

    expect(leaked).toHaveLength(1);
    expect(leaked[0]).toContain(String(pid));
    expect(await waitForPidExit(pid)).toBe(true);
    await proc.exited;
  });

  /** The fixture traps SIGTERM on purpose, so only the SIGKILL escalation can end it. */
  posix("escalates to SIGKILL rather than reporting a stub it failed to kill", async () => {
    const proc = spawnStubborn("kesha-engine-leak-guard-fixture");
    const pid = trackPid(proc.pid);

    const leaked = await reapLeakedProcesses();

    expect(leaked[0]).not.toContain("survived SIGKILL");
    expect(pidIsAlive(pid)).toBe(false);
    await proc.exited;
  });

  /** A pid the OS recycled onto a stranger must not be signalled just because a test held it. */
  posix("leaves a tracked pid alone once its command is no longer a fixture", async () => {
    const proc = spawnStranger();
    const pid = trackPid(proc.pid);

    const leaked = await reapLeakedProcesses();

    expect(leaked).toEqual([]);
    expect(pidIsAlive(pid)).toBe(true);
    process.kill(pid, "SIGKILL");
    expect(await waitForPidExit(pid)).toBe(true);
    await proc.exited;
  });

  /** An in-process spawn publishes no pid file, so only the descendant sweep can find it. */
  posix("sweeps an untracked descendant the suite left running", async () => {
    const proc = spawnStubborn("kesha-engine-leak-guard-fixture");
    const pid = proc.pid;

    const leaked = await reapLeakedProcesses({ sweepDescendants: true });

    expect(leaked.some((entry) => entry.includes(String(pid)))).toBe(true);
    expect(await waitForPidExit(pid)).toBe(true);
    await proc.exited;
  });

  /** #1160: `kill(pid, 0)` succeeds on an exited child its parent has not reaped yet. */
  posix(
    "counts an exited but unreaped child as gone",
    async () => {
      const parent = Bun.spawn(["sh", "-c", `${WAIT_FOR_SLEEPING_PARENT} & echo $!; exec sleep 30`], {
        stdout: "pipe",
        stderr: "ignore",
      });
      try {
        const zombie = Number(new TextDecoder().decode((await parent.stdout.getReader().read()).value));
        const stat = () => Bun.spawnSync(["ps", "-o", "stat=", "-p", String(zombie)]).stdout.toString();
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline && !stat().startsWith("Z")) await Bun.sleep(20);
        expect(stat()).toStartWith("Z");

        expect(pidIsAlive(zombie)).toBe(false);
      } finally {
        parent.kill("SIGKILL");
        await parent.exited;
      }
    },
    20_000,
  );

  /** #1449: an exited child Bun has not reaped yet is not running, but its parent still is. */
  posix(
    "the descendant sweep reports a live process and skips its unreaped child",
    async () => {
      const parent = Bun.spawn(["sh", "-c", `${WAIT_FOR_SLEEPING_PARENT} & echo $!; exec sleep 30`], {
        stdout: "pipe",
        stderr: "ignore",
      });
      try {
        const zombie = Number(new TextDecoder().decode((await parent.stdout.getReader().read()).value));
        const stat = () => Bun.spawnSync(["ps", "-o", "stat=", "-p", String(zombie)]).stdout.toString();
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline && !stat().startsWith("Z")) await Bun.sleep(20);
        expect(stat()).toStartWith("Z");

        const leaked = await reapLeakedProcesses({ sweepDescendants: true });

        expect(leaked.filter((entry) => entry.startsWith(`pid ${parent.pid}:`))).toEqual([`pid ${parent.pid}: sleep 30`]);
        expect(leaked.filter((entry) => entry.startsWith(`pid ${zombie}:`))).toEqual([]);
      } finally {
        parent.kill("SIGKILL");
        await parent.exited;
      }
    },
    20_000,
  );

  posix("the zombie fixture's child ends on its own when its parent never becomes sleep", async () => {
    const parent = Bun.spawnSync(["sh", "-c", `${WAIT_FOR_SLEEPING_PARENT} & echo $!`]);
    const child = Number(parent.stdout.toString());

    expect(await waitForPidExit(child)).toBe(true);
  });

  /** #1131: an interrupted run reaches no hook at all, so the fixture has to end itself. */
  test("expires on its own clock when no reaper ever signals it", async () => {
    const proc = spawnStubborn("kesha-engine-leak-guard-fixture", 2);

    expect(await waitForPidExit(proc.pid)).toBe(true);
    await proc.exited;
  });
});

describe("a fake Engine that waits on purpose", () => {
  /** The test is the Engine's parent and lives on, as the `kesha` between a killed run and its Engine does (#1966). */
  test("ends once the process that wrote it is killed, though its parent lives", async () => {
    const writer = Bun.spawn([process.execPath, repoPath("tests/helpers/engine-writer.fixture.ts")], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
    const script = new TextDecoder().decode((await writer.stdout.getReader().read()).value);
    const engine = Bun.spawn([process.execPath, "-e", script, "kesha-held-engine"], { stdout: "ignore", stderr: "inherit" });
    trackPid(engine.pid);
    await Bun.sleep(300);
    expect(engine.exitCode).toBeNull();

    writer.kill("SIGKILL");

    expect(await engine.exited).toBe(1);
  });
});

describe("the per-test pass while other tests run", () => {
  posix("leaves a running test's stub alone and names the one leaked", () => {
    const run = Bun.spawnSync(["bun", "test", "--max-concurrency=2", "./tests/helpers/concurrent-leak.fixture.ts"], {
      cwd: repoPath("."),
      // Under GitHub Actions bun prints each error a second time, as an annotation.
      env: { ...process.env, GITHUB_ACTIONS: undefined },
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = run.stderr.toString();

    expect(
      output.match(/pid \d+: .*kesha-\w+-stub/g)?.map((line) => line.split(" ").at(-1)),
      output,
    ).toEqual(["kesha-leaked-stub"]);
    expect(output).toContain(" 2 pass\n 1 fail\n");
  });
});

describe("pid files", () => {
  /** #1274: `Bun.write` creates the file before it writes the pid, and read in between, `Number("")` was pid 0, which `kill(0, 0)` always finds alive. */
  test("a pid file read before its pid lands waits for the pid", async () => {
    const fixture = Bun.spawn(["sleep", "300"], { stdout: "ignore", stderr: "ignore" });
    const path = join(tempDir("kesha-pid-file-"), "engine.pid");
    writeFileSync(path, "");
    setTimeout(() => writeFileSync(path, String(fixture.pid)), 200);

    try {
      expect(await waitForPidFile(path)).toBe(fixture.pid);
    } finally {
      fixture.kill("SIGKILL");
      await fixture.exited;
    }
  });
});

const SCAN_ROOTS = [
  { dir: "tests", ext: ".ts" },
  { dir: "rust/src", ext: ".rs" },
];

const IMMORTAL_FIXTURE = /trap ''.*while\s+(?::|true)|Bun\.sleep\(2 \*\* 31/;

function immortalFixtures(): string[] {
  return SCAN_ROOTS.flatMap(({ dir, ext }) =>
    readdirSync(repoPath(dir), { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(ext))
      .sort()
      .flatMap((name) =>
        readRepoFile(`${dir}/${name}`)
          .split("\n")
          .flatMap((line, i) => (IMMORTAL_FIXTURE.test(line) ? [`${dir}/${name}:${i + 1}`] : [])),
      ),
  );
}

/** The shape #1131 forbids, rebuilt from its replacement so this file is not its own offender. */
const UNBOUNDED = stubbornShell("TERM INT", 1).replace(/n=0;.*/, "while :; do sleep 1; done");

describe("fixtures that wait", () => {
  test("are told apart from bounded ones, or the scan below passes by seeing nothing", () => {
    expect(IMMORTAL_FIXTURE.test(UNBOUNDED)).toBe(true);
    expect(IMMORTAL_FIXTURE.test(`await Bun.sleep(${"2 ** 31"} - 1);`)).toBe(true);
    expect(IMMORTAL_FIXTURE.test(stubbornShell("TERM INT", 1))).toBe(false);
  });

  test("all end by themselves, so an interrupted run cannot strand one at PPID=1", () => {
    const offenders = immortalFixtures();
    if (offenders.length === 0) return;

    throw new Error(
      `these fixtures wait forever, so a run killed mid-test leaves them ` +
        `at PPID=1 until someone finds them in \`ps\` (#1131, #1966):\n  ${offenders.join("\n  ")}\n` +
        `Build the command with stubbornShell(), or the wait with holdWhile(), from tests/helpers/process.ts, or bound the loop by ` +
        `hand where that helper cannot reach. Convention: tests/integration/README.md.`,
    );
  });
});
