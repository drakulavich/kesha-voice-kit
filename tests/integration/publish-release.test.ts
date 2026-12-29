import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeExecutable } from "../helpers/executable";
import { cleanupGitRepos, cloneFrom, git, gitRepoWithRemote } from "../helpers/git-repo";
import { repoPath } from "../helpers/repo";
import { tempDir } from "../helpers/temp-dir";

const SCRIPT = repoPath(".github/scripts/publish-release.sh");
// Copied from https://github.com/drakulavich/kesha-voice-kit/actions/runs/52490035636.
const REFUSED = "HTTP 403: Resource not accessible by integration (https://api.github.com/repos/drakulavich/kesha-voice-kit/releases)";

/** Publishes from a checkout of a commit after which `mergedPath` changed on `main`; `gh` fails with `ghError`. */
async function publish(mergedPath: string, ghError: string | null, ref = "refs/heads/main") {
  const work = await gitRepoWithRemote();
  await git(work, "push", "-q", "origin", "HEAD:main");
  const sha = await git(work, "rev-parse", "HEAD");
  const other = await cloneFrom(work);
  await git(other, "checkout", "-q", "-B", "main", "origin/main");
  mkdirSync(join(other, mergedPath, ".."), { recursive: true });
  writeFileSync(join(other, mergedPath), "changed\n");
  await git(other, "add", "-A");
  await git(other, "commit", "-qm", "merged during the run");
  await git(other, "push", "-q", "origin", "HEAD:main");

  mkdirSync(join(work, "assets"));
  writeFileSync(join(work, "assets", "engine"), "");
  const bin = tempDir("kesha-publish-");
  writeExecutable(join(bin, "gh"), `#!/bin/sh\n${ghError === null ? "exit 0" : `echo '${ghError}' >&2\nexit 1`}\n`);
  const proc = Bun.spawn(["bash", SCRIPT, "assets", "notes.md"], {
    cwd: work,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TAG_NAME: "v9.9.9-beta.1", PRERELEASE: "true", GITHUB_SHA: sha, GITHUB_REF: ref },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, out, err };
}

afterAll(cleanupGitRepos);

// The job runs on ubuntu-latest only; the stub is a shell script on PATH.
describe.skipIf(process.platform === "win32")("publish-release.sh (#1971)", () => {
  test("a 403 after workflow files changed on main names them and the way out", async () => {
    const { code, out, err } = await publish(".github/workflows/ci.yml", REFUSED);

    expect(code).toBe(1);
    expect(err).toBe(`${REFUSED}\n`);
    expect(out).toStartWith(
      "::error::GitHub refused to create v9.9.9-beta.1: workflow files on main changed after this run started (.github/workflows/ci.yml)",
    );
    expect(out).toContain("Dispatch release.yml again from the current main");
  });

  test.each([
    ["a 403 while main changed no workflow file", "src/a.ts", REFUSED, "refs/heads/main"],
    ["a 403 of a run that started from a tag", ".github/workflows/ci.yml", REFUSED, "refs/tags/v9.9.9-beta.1"],
    ["a 403 of a run dispatched from another branch", ".github/workflows/ci.yml", REFUSED, "refs/heads/fix"],
    [
      "a 403 of an asset upload",
      ".github/workflows/ci.yml",
      "HTTP 403: Resource not accessible by integration (https://uploads.github.com/repos/drakulavich/kesha-voice-kit/releases/1/assets?name=engine)",
      "refs/heads/main",
    ],
    ["another 403", ".github/workflows/ci.yml", "HTTP 403: API rate limit exceeded for installation", "refs/heads/main"],
    ["another error", ".github/workflows/ci.yml", "HTTP 502: Bad Gateway", "refs/heads/main"],
  ])("%s fails with GitHub's error alone", async (_name, mergedPath, ghError, ref) => {
    expect(await publish(mergedPath, ghError, ref)).toEqual({ code: 1, out: "", err: `${ghError}\n` });
  });

  test("a release that is created says so", async () => {
    const { code, out } = await publish(".github/workflows/ci.yml", null);

    expect(code).toBe(0);
    expect(out).toStartWith("Published v9.9.9-beta.1 (prerelease=true) with 1 assets.");
  });
});
