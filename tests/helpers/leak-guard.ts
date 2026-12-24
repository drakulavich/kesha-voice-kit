/**
 * Preloaded into every test process (`bunfig.toml`): a spawned stub has to be reaped even when the
 * test that spawned it failed, timed out or was interrupted, and a leak has to be loud rather than
 * found days later in `ps` (#1003). The hooks below are registered once for the process, so the
 * `afterAll` runs after the last file that process loaded rather than once per suite. Temp
 * directories are reaped the same way but quietly (#1175) — the guard owning them is the point, so
 * a suite that leaves one behind is using the helper right.
 */
import { afterAll, afterEach } from "bun:test";
import { launcherPath } from "./executable";
import { harnessHome } from "./harness-home";
import { installInterruptReaper, reapLeakedProcesses } from "./process";
import { reapTempDirs, sweepStaleTempDirs, tempDir } from "./temp-dir";

installInterruptReaper();
// Compiled before any test, or the seconds it takes count against the timeout of the first test that needs it.
if (process.platform === "win32") launcherPath();
// Without it every suite appends to the developer's real diagnostic log and Stats DB; only logs, Stats and MCP audio move (#741).
Object.assign(
  process.env,
  harnessHome(process.env, () => tempDir("kesha-home-")),
);
// A SIGKILLed run reaches no handler at all, so the next run is the only thing that can clean up after it (#1175).
sweepStaleTempDirs();
// An interrupted run reaches no `afterAll`, which is exactly when these directories used to survive (#1175).
process.on("exit", () => reapTempDirs());

function report(scope: string, leaked: string[]): void {
  if (leaked.length === 0) return;
  throw new Error(`${scope} left ${leaked.length} process(es) running; the leak guard reaped them:\n  ${leaked.join("\n  ")}`);
}

afterEach(async () => report("this test", await reapLeakedProcesses()));

afterAll(async () => {
  try {
    report("this suite", await reapLeakedProcesses({ sweepDescendants: true }));
  } finally {
    reapTempDirs();
  }
});
