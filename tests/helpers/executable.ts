import { chmodSync, existsSync, linkSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LAUNCHER_SOURCE = join(import.meta.dir, "script-launcher.fixture.ts");
const TEMP_ROOT = tmpdir();

/** Compiled once per machine for this source and this Bun; every fake is a hard link to it, since the binary is 162 MB. */
export function launcherPath(): string {
  const key = Bun.hash(`${Bun.version}\n${readFileSync(LAUNCHER_SOURCE, "utf8")}`).toString(16);
  const launcher = join(TEMP_ROOT, `kesha-script-launcher-${key}.exe`);
  if (existsSync(launcher)) return launcher;
  const staged = join(TEMP_ROOT, `kesha-script-launcher-${key}-${process.pid}.exe`);
  const build = Bun.spawnSync([process.execPath, "build", "--compile", LAUNCHER_SOURCE, "--outfile", staged], { stdout: "pipe", stderr: "pipe" });
  if (!build.success) throw new Error(`could not compile ${LAUNCHER_SOURCE}: ${build.stderr.toString()}`);
  try {
    renameSync(staged, launcher);
  } catch (err) {
    // Another test process finished first and its copy is already running.
    if (!existsSync(launcher)) throw err;
    rmSync(staged, { force: true });
  }
  return launcher;
}

/** Windows spawns `<path>.exe` for `<path>`, so the launcher sits beside a script it cannot run itself. */
export function linkScriptLauncher(path: string): void {
  if (process.platform !== "win32") return;
  const exe = `${path}.exe`;
  if (!existsSync(exe)) linkSync(launcherPath(), exe);
}

export function executableBytes(path: string): number {
  return statSync(path).size + (process.platform === "win32" ? statSync(`${path}.exe`).size : 0);
}

/** Writes a `#!` script that can be spawned as `path` on every OS; other content stays unspawnable on every OS. */
export function writeExecutable(path: string, script: string): void {
  writeFileSync(path, script);
  chmodSync(path, 0o755);
  if (script.startsWith("#!")) linkScriptLauncher(path);
}
