import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { GIT_BUDGET_MS, staleRootNotice } from "../../.claude/hooks/stale-root";
import { cleanupGitRepos, cloneFrom, commit, git, gitRepoWithRemote } from "../helpers/git-repo";
import { readRepoFile, repoPath } from "../helpers/repo";
import { tempDir } from "../helpers/temp-dir";

const HOOK = repoPath(".claude/hooks/stale-root.ts");

const ROOT = "/repos/kesha-voice-kit";
const onMain = { branch: "main", behind: 0, ahead: 0 };

describe("staleRootNotice", () => {
  test("says nothing when the root checkout is up to date", () => {
    expect(staleRootNotice(onMain, ROOT)).toBeNull();
  });

  test("names the count and the fast-forward to run in the root checkout", () => {
    const notice = staleRootNotice({ ...onMain, behind: 2 }, ROOT);
    expect(notice?.systemMessage).toBe(
      `The root checkout ${ROOT} is 2 commits behind origin/main, so its CLAUDE.md may be stale. ` +
        `Fast-forward it: cd '${ROOT}' && git fetch origin && git merge --ff-only origin/main`,
    );
    expect(notice?.hookSpecificOutput).toEqual({
      hookEventName: "SessionStart",
      additionalContext: notice!.systemMessage,
    });
  });

  test("uses the singular for one commit", () => {
    expect(staleRootNotice({ ...onMain, behind: 1 }, ROOT)?.systemMessage).toContain("is 1 commit behind origin/main");
  });

  test("tells a root on another branch to switch back to main when main is current", () => {
    const message = staleRootNotice({ branch: "feat/x", behind: 0, ahead: 0 }, ROOT)?.systemMessage;
    expect(message).toBe(
      `The root checkout ${ROOT} is on feat/x rather than main, so its CLAUDE.md may not match main. ` + `Switch it back: cd '${ROOT}' && git switch main`,
    );
  });

  test("tells a root on another branch whose main is behind to switch and fast-forward", () => {
    const message = staleRootNotice({ branch: "feat/x", behind: 3, ahead: 0 }, ROOT)?.systemMessage;
    expect(message).toBe(
      `The root checkout ${ROOT} is on feat/x rather than main, and main is 3 commits behind origin/main, so its CLAUDE.md may be stale. ` +
        `Switch back and fast-forward: cd '${ROOT}' && git switch main && git fetch origin && git merge --ff-only origin/main`,
    );
  });

  test("offers no fast-forward to a root off main whose main has diverged", () => {
    expect(staleRootNotice({ branch: "feat/x", behind: 3, ahead: 1 }, ROOT)?.systemMessage).toEndWith(`Switch it back: cd '${ROOT}' && git switch main`);
  });

  test("says nothing when main is only ahead of origin/main, since its CLAUDE.md is not stale", () => {
    expect(staleRootNotice({ branch: "main", behind: 0, ahead: 2 }, ROOT)).toBeNull();
  });

  test("warns that freshness is unknown when main could not be compared with origin/main", () => {
    expect(staleRootNotice({ branch: "main", behind: null, ahead: null }, ROOT)?.systemMessage).toBe(
      `The root checkout ${ROOT} could not be compared with origin/main, so its CLAUDE.md may be stale. ` +
        `Check it: cd '${ROOT}' && git fetch origin && git merge --ff-only origin/main`,
    );
  });

  test("calls a detached HEAD out as not being on main", () => {
    expect(staleRootNotice({ branch: null, behind: 0, ahead: 0 }, ROOT)?.systemMessage).toContain("is on a detached HEAD rather than main");
  });

  test("reports a diverged main without suggesting a fast-forward that would fail", () => {
    const message = staleRootNotice({ branch: "main", behind: 2, ahead: 1 }, ROOT)?.systemMessage;
    expect(message).toBe(
      `The root checkout ${ROOT} has diverged from origin/main (1 commit ahead, 2 commits behind), so its CLAUDE.md may be stale ` +
        `and git merge --ff-only will fail. Reconcile main with origin/main by hand.`,
    );
  });

  test("quotes a root path with spaces and single quotes for a POSIX shell", () => {
    const message = staleRootNotice({ ...onMain, behind: 1 }, "/Users/a b/it's repo")?.systemMessage;
    expect(message).toContain(`cd '/Users/a b/it'\\''s repo' && git fetch origin`);
  });
});

describe("stale-root hook", () => {
  afterAll(cleanupGitRepos);

  async function run(cwd: string, { pathFirst, args = [HOOK] }: { pathFirst?: string; args?: string[] } = {}): Promise<string> {
    const env = { ...process.env };
    delete env.CLAUDE_PROJECT_DIR;
    if (pathFirst) env.PATH = `${pathFirst}${delimiter}${env.PATH}`;
    const proc = Bun.spawn(["bun", ...args], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const out = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    return out.trim();
  }

  async function rootWithWorktree(): Promise<{ root: string; worktree: string; upstream: string }> {
    const root = await gitRepoWithRemote();
    await git(root, "branch", "-M", "main");
    await git(root, "push", "-q", "-u", "origin", "main");
    await git(await git(root, "remote", "get-url", "origin"), "symbolic-ref", "HEAD", "refs/heads/main");
    const worktree = join(root, ".worktrees", "wt");
    await git(root, "worktree", "add", "-q", "-b", "wt", worktree);
    return { root, worktree, upstream: await cloneFrom(root) };
  }

  test("is silent from a worktree when the root checkout is up to date", async () => {
    const { worktree } = await rootWithWorktree();
    expect(await run(worktree)).toBe("");
  });

  test("warns from a worktree when origin/main has moved 2 commits past the root checkout", async () => {
    const { worktree, upstream } = await rootWithWorktree();
    await commit(upstream, "two");
    await commit(upstream, "three");
    await git(upstream, "push", "-q", "origin", "main");
    const out = JSON.parse(await run(worktree));
    const root = dirname(await git(worktree, "rev-parse", "--path-format=absolute", "--git-common-dir"));
    expect(out.systemMessage).toBe(
      `The root checkout ${root} is 2 commits behind origin/main, so its CLAUDE.md may be stale. ` +
        `Fast-forward it: cd '${root}' && git fetch origin && git merge --ff-only origin/main`,
    );
    expect(out.hookSpecificOutput).toEqual({ hookEventName: "SessionStart", additionalContext: out.systemMessage });
  });

  test("warns when HEAD names main but the main ref is missing", async () => {
    const { root, worktree } = await rootWithWorktree();
    await git(root, "update-ref", "-d", "refs/heads/main");
    expect(await git(root, "symbolic-ref", "--short", "HEAD")).toBe("main");
    const { systemMessage } = JSON.parse(await run(worktree));
    expect(systemMessage).toContain("could not be compared with origin/main");
  });

  // A shell script named git, so these need a POSIX shell.
  function gitShim(body: string): string {
    const dir = tempDir("kesha-git-shim-");
    writeFileSync(join(dir, "git"), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, "git"), 0o755);
    return dir;
  }

  test.skipIf(process.platform === "win32")("still warns when rev-parse takes 2.5 s", async () => {
    const { root, worktree } = await rootWithWorktree();
    await git(root, "update-ref", "-d", "refs/heads/main");
    const slow = gitShim(`[ "$1" = rev-parse ] && sleep 2.5\nexec '${Bun.which("git")}' "$@"`);
    const { systemMessage } = JSON.parse(await run(worktree, { pathFirst: slow }));
    expect(systemMessage).toContain("could not be compared with origin/main");
  });

  // `sleep` is a child of the shim and keeps its stdout open after the shim is killed, for 20 s.
  const bounded = ["-e", `const { main } = await import(${JSON.stringify(HOOK)}); await main(1000); process.exit(0);`];

  test.skipIf(process.platform === "win32")("exits silently, without waiting for a git that hangs on every call", async () => {
    const { worktree } = await rootWithWorktree();
    const started = Date.now();
    expect(await run(worktree, { pathFirst: gitShim("sleep 20"), args: bounded })).toBe("");
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  test.skipIf(process.platform === "win32")("starts no call once the budget is spent, and still reports what it has", async () => {
    const { worktree } = await rootWithWorktree();
    const hangs = gitShim(`[ "$1" = rev-parse ] || sleep 20\nexec '${Bun.which("git")}' "$@"`);
    const started = Date.now();
    const { systemMessage } = JSON.parse(await run(worktree, { pathFirst: hangs, args: bounded }));
    expect(systemMessage).toContain("is on a detached HEAD rather than main");
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  test("keeps its git budget inside the timeout settings.json gives the hook", () => {
    const settings = JSON.parse(readRepoFile(".claude/settings.json")) as {
      hooks: { SessionStart: { hooks: { command: string; timeout: number }[] }[] };
    };
    const hook = settings.hooks.SessionStart.flatMap((entry) => entry.hooks).find((h) => h.command.includes("stale-root.ts"))!;
    expect(GIT_BUDGET_MS).toBe(11_000);
    expect(hook.timeout).toBe(15);
    expect(GIT_BUDGET_MS).toBeLessThan(hook.timeout * 1000);
  });

  test("counts main, not the other branch the root checkout sits on", async () => {
    const { root, worktree, upstream } = await rootWithWorktree();
    await git(root, "switch", "-q", "-c", "feat/x");
    await commit(root, "local");
    await commit(upstream, "two");
    await commit(upstream, "three");
    await git(upstream, "push", "-q", "origin", "main");
    const { systemMessage } = JSON.parse(await run(worktree));
    expect(systemMessage).toContain("is on feat/x rather than main, and main is 2 commits behind origin/main");
    expect(systemMessage).toEndWith("git switch main && git fetch origin && git merge --ff-only origin/main");
  });
});
