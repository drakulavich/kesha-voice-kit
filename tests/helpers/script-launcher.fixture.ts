/**
 * Compiled to `<name>.exe`: runs the script `<name>` beside it through the interpreter its shebang names.
 * MSYS expands an argument that holds a bare `*` before the script sees it.
 */
import { readFileSync } from "node:fs";

const script = process.execPath.replace(/\.exe$/i, "").replaceAll("\\", "/");
const interpreter = /^#!(.+)/.exec(readFileSync(script, "utf8"))![1]!;
const child = Bun.spawnSync([interpreter === "/bin/sh" ? "sh" : interpreter, script, ...process.argv.slice(2)], {
  // The product spawns the Engine detached, so without this Windows opens a console window for every run.
  windowsHide: true,
  stdio: ["inherit", "inherit", "inherit"],
});
process.exit(child.exitCode ?? 1);
