import { describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, readRepoFile, repoPath } from "../helpers/repo";
import { tempDir } from "../helpers/temp-dir";

describe("kesha-cli alias", () => {
  test("its kesha command runs the main package's CLI through the published exports", () => {
    const dir = tempDir("npm-alias-");
    const scope = join(dir, "node_modules", "@drakulavich");
    mkdirSync(scope, { recursive: true });
    symlinkSync(REPO_ROOT, join(scope, "kesha-voice-kit"), "junction");
    cpSync(repoPath("packages/kesha/bin"), join(dir, "bin"), { recursive: true });

    const run = Bun.spawnSync(["bun", join(dir, "bin", "kesha.js"), "--version"], { cwd: dir });

    expect({ exitCode: run.exitCode, stderr: run.stderr.toString() }).toEqual({ exitCode: 0, stderr: "" });
    expect(run.stdout.toString()).toContain(JSON.parse(readRepoFile("package.json")).version);
  });
});
