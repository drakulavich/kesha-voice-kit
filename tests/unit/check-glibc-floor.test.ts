import { describe, expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { tempDir } from "../helpers/temp-dir";

function check(...versions: string[]) {
  const dir = tempDir("glibc-floor-");
  const symbols = versions.map((version) => `0000000000000000      DF *UND*\t0000000000000000 (GLIBC_${version}) symbol`);
  writeFileSync(join(dir, "objdump"), `#!/bin/sh\ncat <<'OUT'\n${symbols.join("\n")}\nOUT\n`);
  chmodSync(join(dir, "objdump"), 0o755);
  const run = Bun.spawnSync(["bash", ".github/scripts/check-glibc-floor.sh", "engine"], {
    env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` },
  });
  return { exitCode: run.exitCode, stderr: run.stderr.toString() };
}

describe.skipIf(process.platform === "win32")("check-glibc-floor", () => {
  test("accepts an engine that needs exactly the promised glibc", () => {
    expect(check("2.2.5", "2.39")).toEqual({ exitCode: 0, stderr: "" });
  });

  test("refuses an engine that needs the next glibc and names it", () => {
    const { exitCode, stderr } = check("2.38", "2.40", "2.4");
    expect(stderr).toContain("the engine needs glibc 2.40, newer than 2.39");
    expect(exitCode).toBe(1);
  });

  test("refuses an engine whose symbols name no glibc", () => {
    expect(check().exitCode).toBe(1);
  });
});
