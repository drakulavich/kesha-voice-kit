import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseRepoYaml } from "../helpers/repo";

const ROOT = join(import.meta.dir, "..", "..");
const WORKFLOW = ".github/workflows/main.yml";
const LANE_SCRIPT = ".github/scripts/coreml-regression.sh";

// Modules `cfg`-gated to features only `coreml-regression` builds: every other lane either
// compiles default features, so these are gated out, or stops at cargo check / clippy. A
// `#[test]` here that the lane's filter does not select executes in no lane at all (#951, #1072).
const LANE_EXCLUSIVE = ["rust/src/fluid_stdout.rs"] as const;

function read(relative: string): string {
  return readFileSync(join(ROOT, relative), "utf8");
}

function laneFilter(): string {
  expect(read(WORKFLOW)).toContain(`run: bash ${LANE_SCRIPT}`);
  const match = /-E '([^']+)'/.exec(read(LANE_SCRIPT));
  expect(match).not.toBeNull();
  return match![1]!;
}

function testNames(source: string): string[] {
  return [...source.matchAll(/#\[test\]\s*(?:\n\s*#\[[^\]]*\]\s*)*\n\s*fn\s+([a-z0-9_]+)/g)].map((m) => m[1]!);
}

function modulePath(relative: string): string {
  return relative
    .replace(/^rust\/src\//, "")
    .replace(/\.rs$/, "")
    .replace(/\//g, "::");
}

describe("a lane-exclusive test cannot run nowhere", () => {
  test("the modules really are gated to that lane's features", () => {
    const lib = read("rust/src/lib.rs");
    // If the gating ever widens, this file's premise is gone and its list must be revisited.
    expect(lib).toContain("mod fluid_stdout;");
    // The aliases are macOS-only features (rust/build.rs::emit_cfg_aliases); none is in the default `portable` profile.
    expect(/#\[cfg\(any\(darwin_native, system_kokoro\)\)\]\s*mod fluid_stdout;/.test(lib)).toBe(true);
  });

  test("every test in a lane-exclusive module is selected by the lane", () => {
    const filter = laneFilter();
    const orphans: string[] = [];
    for (const relative of LANE_EXCLUSIVE) {
      const selectedByModule = filter.includes(`test(${modulePath(relative)}::)`);
      for (const name of testNames(read(relative))) {
        if (!selectedByModule && !filter.includes(`test(${name})`)) orphans.push(`${modulePath(relative)}::${name}`);
      }
    }
    expect(orphans).toEqual([]);
  });

  test("every name the lane selects still exists", () => {
    const named = [...laneFilter().matchAll(/test\(([a-z0-9_]+)\)/g)].map((m) => m[1]!);
    expect(named.length).toBeGreaterThan(0);
    const sources = [
      "rust/src/backend/fluidaudio.rs",
      "rust/tests/record_cli.rs",
      "rust/tests/cohere_e2e.rs",
      "rust/src/protocol/describe.rs",
      ...LANE_EXCLUSIVE,
    ]
      .map((relative) => read(relative))
      .join("\n");
    // A rename that empties the lane must fail here rather than quietly select nothing.
    for (const name of named) expect(sources).toContain(`fn ${name}`);
  });
});

describe("the darwin-only unit tests have a lane", () => {
  // 15 unit cases assert only on darwin (#1105, #1386); the other unit lane is ubuntu-only, so this leg is where they assert.
  const unitTests = () => parseRepoYaml(".github/workflows/ci.yml").jobs["unit-tests"];

  test("the matrix keeps a macOS runner it does not exclude", () => {
    const job = unitTests();
    expect(job["runs-on"]).toBe("${{ matrix.os }}");
    const rows = /^\$\{\{ fromJSON\(github\.event_name == 'push' && '(.+)' \|\| '(.+)'\) \}\}$/.exec(job.strategy.matrix.os)!;
    expect(JSON.parse(rows[1]!)).toEqual(["ubuntu-latest"]);
    const runners: string[] = JSON.parse(rows[2]!);
    expect(runners).toEqual(["ubuntu-latest", "windows-latest", "macos-latest"]);
    // Positively arm64 per actions/runner-images; an unrecognised macOS label fails here rather than passing (#1105).
    const ARM64_MACOS = ["macos-latest", "macos-14", "macos-15", "macos-26"];
    const arm64Macos = (r: string) => ARM64_MACOS.includes(r.replace(/-xlarge$/, ""));
    expect(runners.filter(arm64Macos)).not.toEqual([]);
    expect(job.strategy.matrix.exclude).toBeUndefined();
  });

  test("the nightly runs every row, whatever the last commit changed", () => {
    expect(unitTests().if).toBe("github.event_name == 'schedule' || needs.changes.outputs.code == 'true'");
  });

  test("the step that runs the unit suite is not conditioned off a row", () => {
    const steps = unitTests().steps.filter((s: { run?: string }) => typeof s.run === "string" && s.run.includes('bun run "$SUITE"'));
    expect(steps).toHaveLength(1);
    expect(steps[0].if).toBeUndefined();
    expect(steps[0].env.SUITE).toBe("${{ matrix.os == 'ubuntu-latest' && 'coverage:ts' || 'test:unit' }}");
  });

  test("the integration suite runs on the macOS row unless integration-tests-full takes the pull request", () => {
    const steps = unitTests().steps.filter((s: { run?: string }) => typeof s.run === "string" && s.run.includes("test:integration"));
    expect(steps.map((s: { if?: string }) => s.if)).toEqual([
      "matrix.os == 'macos-latest' && needs.changes.outputs.integration == 'true' && (github.event_name != 'pull_request' || needs.changes.outputs.real_engine_e2e != 'true')",
    ]);
    const full = parseRepoYaml(".github/workflows/ci.yml").jobs["integration-tests-full"];
    expect(full.if).toMatch(/== 'schedule' \|\| (\(github\.event_name == 'pull_request' && )?needs\.changes\.outputs\.real_engine_e2e == 'true'/);
    expect(full.steps.some((s: { run?: string }) => s.run?.includes("bun run test:integration"))).toBe(true);
  });
});
