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

  test("the heavy e2e lanes run nightly and on a matching pull request, never on a main push", () => {
    for (const [lane, output] of [
      ["integration-tests-full", "real_engine_e2e"],
      ["published-engine-smoke", "real_engine_e2e"],
      ["tts-e2e", "tts_e2e"],
    ] as const) {
      expect([lane, ci.jobs[lane]!.if!.trim().split("\n").at(-1)!.trim()]).toEqual([
        lane,
        `(github.event_name == 'schedule' || (github.event_name == 'pull_request' && needs.changes.outputs.${output} == 'true'))`,
      ]);
    }
  });

  test("each nightly has its own concurrency group, so a main push cannot cancel it", () => {
    for (const [file, workflow] of [
      ["ci.yml", ci],
      ["main.yml", main],
    ] as const) {
      expect([file, (workflow as { concurrency?: unknown }).concurrency]).toEqual([
        file,
        { group: "${{ github.workflow }}-${{ github.ref }}${{ github.event_name == 'schedule' && '-nightly' || '' }}", "cancel-in-progress": true },
      ]);
    }
  });

  test("the e2e lanes start with the unit tests, not after them", () => {
    for (const [lane, output] of [
      ["integration-tests-full", "real_engine_e2e"],
      ["published-engine-smoke", "real_engine_e2e"],
      ["tts-e2e", "tts_e2e"],
    ] as const) {
      expect([lane, ci.jobs[lane]!.needs]).toEqual([lane, "changes"]);
      expect([lane, ci.jobs[lane]!.if!.trim().split("\n")]).toEqual([
        lane,
        [
          "always() &&",
          "needs.changes.result == 'success' &&",
          `(github.event_name == 'schedule' || (github.event_name == 'pull_request' && needs.changes.outputs.${output} == 'true'))`,
        ],
      ]);
    }
  });

  test("a draft starts no lane, and marking it ready starts them", () => {
    expect(ci.jobs.changes!.if).toBe("${{ !github.event.pull_request.draft }}");
    expect((ci as unknown as { on: { pull_request: { types: string[] } } }).on.pull_request.types).toContain("ready_for_review");
  });

  test("🧪 CI fails on a draft, so no green stays on the commit when it becomes ready (#1987)", () => {
    const { steps } = ci.jobs.ci as unknown as { steps: { if?: string; run?: string }[] };
    expect(steps).toEqual([
      expect.objectContaining({
        if: "github.event.pull_request.draft || contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled')",
        run: "exit 1",
      }),
    ]);
  });

  // A pull request that changes only the Dockerfile skips the unit tests.
  test("docker-rehearsal does not wait for the unit tests", () => {
    expect(ci.jobs["docker-rehearsal"]).toMatchObject({
      needs: "changes",
      if: "github.event_name == 'pull_request' && needs.changes.outputs.dockerfile == 'true'",
    });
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
