import { describe, expect, test } from "bun:test";
import { namedFilterOf } from "../../.github/scripts/check-workflows";
import { parseRepoYaml } from "../helpers/repo";

type Job = { if?: string; needs?: string[] | string; uses?: string; env?: Record<string, string>; steps?: { uses?: string; if?: string }[] };
const CI = ".github/workflows/ci.yml";
const ci = parseRepoYaml(CI) as { jobs: Record<string, Job> };
const main = parseRepoYaml(".github/workflows/main.yml") as { on: unknown; jobs: Record<string, Job> };
const filter = (name: string) => {
  const result = namedFilterOf(CI, ci, name);
  if ("errors" in result) throw new Error(result.errors.join("\n"));
  return result.entries;
};

// The lanes that had their own workflows (openspec unified-release D4) keep their triggers inside ci.yml.
describe("lanes folded into ci.yml", () => {
  test("linux-packages builds through the shared composite on a matching PR and a matching main push, never on schedule", () => {
    const job = ci.jobs["repo-checks"]!;
    expect(job.steps?.find((s) => s.uses === "./.github/actions/linux-packages")?.if).toBe("env.LINUX_PACKAGES == 'true'");
    expect(job.env!.LINUX_PACKAGES).toContain("github.event_name == 'pull_request' && needs.changes.outputs.linux_packages == 'true'");
    expect(job.env!.LINUX_PACKAGES).toContain("github.event_name == 'push' && needs.changes.outputs.linux_packages_main == 'true'");
    expect(job.env!.LINUX_PACKAGES).not.toContain("schedule");
  });

  // A job-level `if` would list the job as skipped on every PR that touches none of its paths (#1754).
  test("repo-checks always runs and gates each lane's steps on that lane's filter", () => {
    const job = ci.jobs["repo-checks"]!;
    expect(job.if).toBeUndefined();
    expect(job.env).toEqual({
      WORKFLOWS: "${{ needs.changes.outputs.workflows == 'true' || needs.changes.outputs.recipes == 'true' || github.event_name == 'schedule' }}",
      OPENSPEC: "${{ needs.changes.outputs.openspec == 'true' }}",
      RAYCAST: "${{ needs.changes.outputs.raycast == 'true' }}",
      LINUX_PACKAGES: expect.any(String),
    });
    const gates = new Set(job.steps!.map((s) => s.if));
    expect([...gates].sort()).toEqual(
      [undefined, "env.LINUX_PACKAGES == 'true'", "env.OPENSPEC == 'true'", "env.RAYCAST == 'true'", "env.WORKFLOWS == 'true'"].sort(),
    );
  });

  test("windows-engine-smoke runs nightly and on a matching main push, never on a pull request", () => {
    expect(main.on).toEqual({ push: { branches: ["main"] }, schedule: [{ cron: "0 4 * * *" }] });
    expect(main.jobs["windows-engine-smoke"]!.if).toBe("github.event_name == 'schedule' || needs.changes.outputs.real_engine_e2e == 'true'");
  });

  // The path sets the two workflows triggered on, carried over whole (plus ci.yml, the lanes' new home).
  test("each lane's filter keeps its old workflow's paths", () => {
    const pr = [
      "packaging/**",
      ".github/scripts/build-linux-packages.mjs",
      ".github/scripts/linux-package-names.mjs",
      ".github/scripts/install-nfpm.sh",
      ".github/scripts/verify-linux-packages.sh",
      ".github/actions/linux-packages/action.yml",
    ];
    expect(filter("linux_packages")).toEqual(expect.arrayContaining(pr));
    expect(filter("linux_packages_main")).toEqual(
      expect.arrayContaining([...pr, ".github/workflows/release.yml", "package.json", "bun.lock", "bin/**", "src/**", "README.md", "LICENSE", "NOTICES.md"]),
    );
  });
});

describe("the draft gate", () => {
  const DRAFT_SKIP = "${{ !github.event.pull_request.draft }}";

  // GitHub's rule for this graph: a skipped need skips a job unless its `if` says always(), and every always() job but the two gates asks for `changes` to have succeeded.
  function skipped(name: string, open: boolean): boolean {
    const job = ci.jobs[name]!;
    if (job.if === DRAFT_SKIP) return !open;
    const needs = [job.needs ?? []].flat();
    if (!job.if?.includes("always()")) return needs.some((need) => skipped(need, open));
    return job.if.includes("needs.changes.result == 'success'") && skipped("changes", open);
  }

  test.each([
    ["a draft pull request", { pull_request: { draft: true } }, ["rust-tests", "ci"]],
    ["a ready pull request", { pull_request: { draft: false } }, Object.keys(ci.jobs)],
    ["a push", {}, Object.keys(ci.jobs)],
    ["the schedule", {}, Object.keys(ci.jobs)],
  ] as const)("%s reaches the jobs it should", (_name, event: { pull_request?: { draft: boolean } }, expected) => {
    const open = !event.pull_request?.draft;
    expect(Object.keys(ci.jobs).filter((name) => !skipped(name, open))).toEqual([...expected]);
  });

  test("changes starts without waiting for the size check", () => {
    expect(ci.jobs.changes!.needs).toBeUndefined();
    expect(ci.jobs.changes!.if).toBe(DRAFT_SKIP);
    expect(ci.jobs.size!.if).toBe(DRAFT_SKIP);
  });
});
