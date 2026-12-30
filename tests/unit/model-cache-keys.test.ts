import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { parseRepoYaml, repoPath } from "../helpers/repo";
import { tempDir } from "../helpers/temp-dir";

const PIN = "0123456789abcdef0123456789abcdef01234567";
const source = (rev: string) => `source = "git+https://github.com/drakulavich/fluidaudio-rs?rev=${rev}#${rev}"\n`;

type Step = { id?: string; name?: string; run?: string; with?: Record<string, string> };
const workflow = (name: string) => parseRepoYaml(`.github/workflows/${name}.yml`) as { jobs: Record<string, { steps?: Step[] }> };

function pinOf(lock: string) {
  const dir = tempDir("fluidaudio-pin-");
  mkdirSync(join(dir, "rust"));
  writeFileSync(join(dir, "rust/Cargo.lock"), lock);
  const run = Bun.spawnSync(["bash", repoPath(".github/scripts/fluidaudio-pin.sh")], { cwd: dir });
  return { code: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
}

describe("the keys of the model caches", () => {
  test("the Core ML bundle's key is the fluidaudio-rs pin in the lock file", () => {
    expect(pinOf(source(PIN))).toEqual({ code: 0, stdout: `rev=${PIN}\n`, stderr: "" });
  });

  test.each([
    ["no pin", "", "none"],
    ["a short pin", source("0123abc"), "none"],
    ["two pins", source(PIN) + source(PIN.replace("0", "f")), PIN],
  ])("a lock file with %s stops the job", (_name, lock, named) => {
    const run = pinOf(lock);
    expect(run.stderr).toContain(`expected one fluidaudio-rs pin in rust/Cargo.lock, got: ${named}`);
    expect(run.code).toBe(1);
  });

  const keyOf = (step: Step) => step.with?.key ?? step.with?.["cache-key"] ?? "";
  const jobs = ["cache-seed", "ci", "main", "release"].flatMap((name) => Object.values(workflow(name).jobs).map((job) => job.steps ?? []));

  test("the seed and every reader name one key per entry, made from the models it holds", () => {
    const keys = jobs
      .flat()
      .map(keyOf)
      .filter((key) => /^(kesha-models-tts|parakeet-coreml-models)-/.test(key));
    const speech = "kesha-models-tts-v4-${{ hashFiles('rust/src/models/manifest.rs') }}";
    const coreml = "parakeet-coreml-models-v3-${{ runner.os }}-${{ steps.fluidaudio.outputs.rev }}";
    expect([...new Set(keys)].sort()).toEqual([speech, coreml]);
  });

  test("the seed probes and saves the Kokoro entry under the key and path its reader restores", () => {
    const action = parseRepoYaml(".github/actions/setup-kokoro-models/action.yml") as { runs: { steps: Step[] } };
    const entries = (steps: Step[]) => steps.filter((step) => keyOf(step).startsWith("kokoro-models-")).map((step) => [keyOf(step), step.with!.path]);
    const key = "kokoro-models-v4-${{ runner.os }}-${{ hashFiles('rust/ci/download-kokoro.sh') }}";
    const seed = workflow("cache-seed").jobs["linux-models"] as { env: Record<string, string>; steps: Step[] };
    const reader = workflow("ci").jobs.coverage as { env: Record<string, string> };
    expect(entries(seed.steps)).toEqual([
      [key, "${{ env.KOKORO_CACHE }}"],
      [key, "${{ env.KOKORO_CACHE }}"],
    ]);
    expect(entries(action.runs.steps)).toEqual([[key, "${{ inputs.cache-dir }}"]]);
    expect(seed.env.KOKORO_CACHE).toBe(reader.env.KOKORO_CACHE);
  });

  test("the seed and the reader of the Core ML bundle both read the pin before its key", () => {
    const before = jobs.flatMap((steps) => {
      const at = steps.findIndex((step) => keyOf(step).startsWith("parakeet-coreml-models-"));
      return at < 0 ? [] : [steps.slice(0, at).find((step) => step.id === "fluidaudio")];
    });
    const pin = { name: "Read the FluidAudio pin", id: "fluidaudio", run: '.github/scripts/fluidaudio-pin.sh >> "$GITHUB_OUTPUT"' };
    expect(before).toEqual([pin, pin]);
  });

  test("the Linux and Windows entry is filled by an Engine built from the same commit", () => {
    const populate = workflow("cache-seed").jobs["linux-models"]?.steps?.find((step) => step.name === "Populate models");
    expect(populate).toMatchObject({ run: "cargo run -- install --tts en", "working-directory": "rust" });
  });
});
