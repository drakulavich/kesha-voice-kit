import { describe, expect, test } from "bun:test";
import { parseRepoYaml } from "../helpers/repo";

type Job = { name?: string; if?: string; needs?: string[] };
const DRAFT_SKIP = "${{ !github.event.pull_request.draft }}";
const TYPES = ["opened", "synchronize", "reopened", "ready_for_review"];
const security = parseRepoYaml(".github/workflows/security.yml") as {
  on: Record<string, { branches?: string[]; types?: string[] } | null>;
  jobs: Record<string, Job>;
};

describe("security.yml", () => {
  test("one job reports the required check on every ready pull request", () => {
    expect(security.on.push).toBeUndefined();
    expect(security.on.pull_request).toEqual({ types: TYPES });
    expect(Object.values(security.jobs).map((job) => [job.name, job.if])).toEqual([["🛡️ Security Audit", DRAFT_SKIP]]);
  });

  test("a pull request that touches no dependency builds no Docker action", () => {
    const steps = (security.jobs["security-audit"] as Job & { steps: { uses?: string; run?: string }[] }).steps;
    expect(steps.filter((s) => s.uses?.startsWith("EmbarkStudios/"))).toEqual([]);
    expect(steps.find((s) => s.run?.startsWith("cargo-deny "))!.run).toEndWith(
      "--manifest-path rust/Cargo.toml --all-features check advisories licenses bans sources",
    );
  });

  test("a failed cargo-deny, or its failed install, does not stop the JS audit", () => {
    type Step = { id?: string; with?: { tool?: string }; "continue-on-error"?: boolean };
    const steps = (security.jobs["security-audit"] as Job & { steps: Step[] }).steps;
    const goesOn = (step: Step | undefined) => step?.["continue-on-error"];
    expect(goesOn(steps.find((s) => s.with?.tool?.startsWith("cargo-deny@")))).toBe(true);
    expect(["deny", "audit"].map((id) => goesOn(steps.find((s) => s.id === id)))).toEqual([true, true]);
  });

  test("the audits run on schedule, dispatch and dependency PRs", () => {
    const steps = (security.jobs["security-audit"] as Job & { steps: { id?: string; if?: string }[] }).steps;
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
  });
});

test("the plugin scan runs weekly and on a ready pull request that touches a skill, the plugin or the MCP server", () => {
  const scan = parseRepoYaml(".github/workflows/plugin-scan.yml") as typeof security;
  expect(scan.on.pull_request).toEqual({
    types: TYPES,
    paths: [
      "**/SKILL.md",
      ".claude/**",
      "AGENTS.md",
      "openclaw*",
      "src/mcp/**",
      "src/cli/mcp.ts",
      "server.json",
      "package.json",
      ".github/workflows/plugin-scan.yml",
    ],
  } as object);
  expect(Object.keys(scan.on)).toEqual(["pull_request", "schedule"]);
  expect(scan.jobs["plugin-scan"]).toMatchObject({ name: "🛡️ Plugin Security Scan", if: DRAFT_SKIP });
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
