import { describe, expect, test } from "bun:test";
import { namedFilterOf } from "../../.github/scripts/check-workflows";
import { parseRepoYaml } from "../helpers/repo";

type Job = { name?: string; if?: string; needs?: string[] };
const CI = ".github/workflows/ci.yml";
const ci = parseRepoYaml(CI) as { jobs: Record<string, Job> };
const main = parseRepoYaml(".github/workflows/main.yml") as { jobs: Record<string, Job> };
const filter = (name: string) => {
  const result = namedFilterOf(CI, ci, name);
  if ("errors" in result) throw new Error(result.errors.join("\n"));
  return result.entries;
};

// rust-test.yml's lanes moved into ci.yml (openspec unified-release D4); the required check keeps its name.
describe("the Rust lanes in ci.yml", () => {
  test("🧪 Rust Tests aggregates every Rust lane, and always reports", () => {
    const gate = ci.jobs["rust-tests"]!;
    expect(gate.name).toBe("🧪 Rust Tests");
    expect(gate.if).toBe("always()");
    expect([...gate.needs!].sort()).toEqual(["changes", "coverage", "test"]);
  });

  test("the PR lanes run on a pull request that touches Rust, never on the schedule", () => {
    for (const [lane, output] of [
      ["test", "rust_matrix"],
      ["coverage", "rust"],
    ] as const) {
      expect([lane, ci.jobs[lane]!.if]).toEqual([lane, `github.event_name == 'pull_request' && needs.changes.outputs.${output} == 'true'`]);
    }
  });

  test("the macOS and Windows rows run for a fixture they decode or run a model over", () => {
    expect(filter("rust_matrix")).toEqual(
      expect.arrayContaining(["tests/fixtures/mini-models/**", "tests/fixtures/benchmark/**", "tests/fixtures/benchmark-en/**", "tests/fixtures/silence.wav"]),
    );
  });

  test("the macOS and Windows rows skip the paths only coverage needs", () => {
    const matrix = filter("rust_matrix");
    expect(filter("rust").filter((path) => !matrix.includes(path))).toEqual([
      "docs/languages.md",
      "docs/errors.md",
      "openspec/specs/engine-contract/spec.md",
      "model-plan.json",
      "tests/fixtures/protocol-events.ndjson",
      ".github/scripts/check-coverage.ts",
      "package.json",
      "bun.lock",
    ]);
    expect(filter("rust")).toEqual(expect.arrayContaining(matrix));
    const outputs = (ci.jobs.changes as Job & { outputs: Record<string, string> }).outputs;
    expect(outputs.rust_matrix).toBe("${{ steps.filter.outputs.rust_matrix }}");
  });

  test("the coverage lane runs fmt and Linux clippy, so 🧪 Rust Tests still gates both", () => {
    const runs = (ci.jobs.coverage as Job & { steps: { run?: string }[] }).steps.map((s) => s.run ?? "");
    expect(runs).toContain("cd rust && cargo fmt -- --check");
    expect(runs).toContain("bash rust/ci/run-clippy.sh Linux");
  });

  test("coreml-regression runs nightly and on a matching main push, never on a pull request", () => {
    expect(main.jobs["coreml-regression"]!.if).toBe(
      "github.event_name == 'schedule' || (github.event_name == 'push' && needs.changes.outputs.coreml == 'true')",
    );
  });

  // rust-cache puts the job id in the key unless shared-key replaces it; only a matching key finds main's macOS entry.
  test("the macOS test row restores the entry coreml-regression saves on main", () => {
    type Steps = { steps: { uses?: string; with?: Record<string, string> }[] };
    const setupRust = (job: Job) => (job as Job & Steps).steps.find((s) => s.uses === "./.github/actions/setup-rust")!;
    expect(setupRust(ci.jobs.test!).with).toEqual({ "shared-key": "${{ matrix.os == 'macos-15' && 'coreml-regression' || 'test' }}" });
    expect(setupRust(main.jobs["coreml-regression"]!).with).toBeUndefined();
  });

  test("the push gate runs on a push to main that touches what rust-test.yml's push filter named", () => {
    expect(main.jobs["rust-push-gate"]!.if).toBe("github.event_name == 'push' && needs.changes.outputs.rust_main == 'true'");
  });

  // rust-test.yml's push trigger and `rust` filter, carried over whole (ci.yml replaces rust-test.yml).
  test("the Rust filters keep rust-test.yml's paths", () => {
    const push = ["rust/**", "rust-toolchain.toml", ".github/actions/setup-rust/**"];
    expect(filter("rust_main")).toEqual(expect.arrayContaining([...push, ".github/workflows/main.yml"]));
    expect(filter("rust")).toEqual(
      expect.arrayContaining([
        ...push,
        ".github/workflows/ci.yml",
        ".github/scripts/pin-msvc-linker.ps1",
        ".github/scripts/check-coverage.ts",
        "package.json",
        "bun.lock",
      ]),
    );
  });
});
