import { describe, expect, test } from "bun:test";
import { namedFilterOf } from "../../.github/scripts/check-workflows";
import { parseRepoYaml, readRepoFile } from "../helpers/repo";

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

  // macOS does not ship this lane's build; release.yml builds and smokes the one it does.
  test("tts-e2e builds without LTO, set where rust-cache sees it", () => {
    expect((ci.jobs["tts-e2e"] as Job & { env?: Record<string, string> }).env).toEqual({ CARGO_PROFILE_RELEASE_LTO: "off" });
  });

  // rust-cache puts the job id in the key unless shared-key replaces it; only a matching key finds main's macOS entry.
  test("the macOS test row restores the entry coreml-regression saves on main", () => {
    type Steps = { steps: { uses?: string; with?: Record<string, string> }[] };
    const setupRust = (job: Job) => (job as Job & Steps).steps.find((s) => s.uses === "./.github/actions/setup-rust")!;
    expect(setupRust(ci.jobs.test!).with).toEqual({ "shared-key": "${{ matrix.os == 'macos-15' && 'coreml-regression' || 'test' }}" });
    expect(setupRust(main.jobs["coreml-regression"]!).with).toBeUndefined();
  });

  // rust-cache finds an entry by shared-key and a hash of these env prefixes; only a run on main saves one.
  test("the Windows test row has a writer on main under the key it restores", () => {
    type Step = { id?: string; uses?: string; if?: string; run?: string; with?: Record<string, string> };
    type Cached = Job & { "runs-on"?: string; env?: Record<string, string>; steps: Step[] };
    const seed = parseRepoYaml(".github/workflows/cache-seed.yml") as { on: Record<string, unknown>; env?: unknown; jobs: Record<string, Cached> };
    const writer = seed.jobs["windows-rust"]!;
    const reader = ci.jobs.test as Cached;
    const setupRust = (job: Cached) => job.steps.find((s) => s.uses === "./.github/actions/setup-rust")!;

    expect(writer["runs-on"]).toBe("windows-latest");
    expect(setupRust(writer).with).toEqual({ "shared-key": "test" });
    expect(setupRust(reader).with!["shared-key"]).toEndWith("|| 'test' }}");
    const hashed = [writer, reader].flatMap((job) => Object.keys(job.env ?? {})).filter((name) => /^(CARGO|CC|CFLAGS|CXX|CMAKE|RUST)/.test(name));
    expect([seed.env, hashed]).toEqual([undefined, []]);

    expect(Object.keys(seed.on)).toEqual(expect.arrayContaining(["push", "schedule"]));
    const build = writer.steps.find((s) => s.run?.startsWith("cargo "))!;
    expect(build.run).toBe("cargo nextest run --profile ci --no-run");
    expect(build.if).toBe("steps.rust.outputs.cache-hit != 'true'");
    expect(setupRust(writer).id).toBe("rust");
    expect(readRepoFile("rust/ci/run-cargo-test.sh")).toContain("\ncargo nextest run --profile ci\n");
    const action = parseRepoYaml(".github/actions/setup-rust/action.yml") as { outputs: Record<string, { value: string }> };
    expect(action.outputs["cache-hit"]!.value).toBe("${{ steps.cache.outputs.cache-hit }}");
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
