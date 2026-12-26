import { describe, expect, test } from "bun:test";
import { parseRepoYaml } from "../helpers/repo";

type Job = { name?: string; if?: string; needs?: string[] };
const DRAFT_SKIP = "${{ !github.event.pull_request.draft }}";
const TYPES = ["opened", "synchronize", "reopened", "ready_for_review"];
const security = parseRepoYaml(".github/workflows/security.yml") as {
  on: Record<string, { branches?: string[]; types?: string[] } | null>;
  jobs: Record<string, Job>;
};

// The plugin scan moved in from its own workflow (openspec unified-release D4); the audits kept their triggers.
describe("security.yml", () => {
  test("the plugin scan runs on every ready pull request, under its old check name", () => {
    const scan = security.jobs["plugin-scan"]!;
    expect(security.on.push).toBeUndefined();
    expect(security.on.pull_request?.types).toEqual(TYPES);
    expect(scan.name).toBe("🛡️ Plugin Security Scan");
    expect(scan.if).toBe("github.event_name == 'pull_request' && !github.event.pull_request.draft");
  });

  test("the audits run on schedule, dispatch and dependency PRs, and the scan never gates the required check", () => {
    const steps = (security.jobs.audits as Job & { steps: { id?: string; if?: string }[] }).steps;
    expect(steps.find((s) => s.id === "due")!.if).toBe(
      "github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' || steps.filter.outputs.deps == 'true'",
    );
    expect(steps.find((s) => s.id === "filter")!.if).toBe("github.event_name == 'pull_request'");
    for (const audit of ["deny", "audit"]) {
      expect([audit, steps.find((s) => s.id === audit)!.if]).toEqual([audit, "steps.due.outputs.run == 'true'"]);
    }
    // The audits continue on error, so only these steps turn a PR finding into a red job.
    const stepIf = (name: string) => steps.find((s) => (s as { name?: string }).name === name)!.if;
    expect(stepIf("Fail job if deny failed on PR")).toBe("github.event_name != 'schedule' && steps.deny.outcome == 'failure'");
    expect(stepIf("Fail job if audit failed on PR")).toBe("always() && github.event_name != 'schedule' && steps.audit.outcome == 'failure'");
    // One job now: a failed install or the other report must not hide a scheduled report.
    expect(stepIf("Report cargo-deny findings (scheduled only)")).toBe("always() && github.event_name == 'schedule' && steps.deny.outcome == 'failure'");
    expect(stepIf("Report bun audit findings (scheduled only)")).toBe("always() && github.event_name == 'schedule' && steps.audit.outcome == 'failure'");
    expect(security.jobs.audits!.if).toBeUndefined();
    expect(security.jobs["security-audit"]!.needs).toEqual(["audits"]);
  });
});

describe("nix-build.yml", () => {
  test("a draft builds nothing, and marking it ready starts the build", () => {
    const nix = parseRepoYaml(".github/workflows/nix-build.yml") as typeof security;
    expect(nix.on.pull_request?.types).toEqual(TYPES);
    expect(nix.jobs["nix-build"]!.if).toBe(DRAFT_SKIP);
  });
});

test("a push to main starts no Scorecard run", () => {
  const scorecard = parseRepoYaml(".github/workflows/scorecard.yml") as typeof security;
  expect(Object.keys(scorecard.on)).toEqual(["schedule", "workflow_dispatch"]);
});
