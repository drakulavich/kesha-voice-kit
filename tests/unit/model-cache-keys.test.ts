import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { parseRepoYaml, repoPath } from "../helpers/repo";
import { tempDir } from "../helpers/temp-dir";

const PIN = "0123456789abcdef0123456789abcdef01234567";
const source = (rev: string) => `source = "git+https://github.com/drakulavich/fluidaudio-rs?rev=${rev}#${rev}"\n`;

type Step = { name?: string; run?: string; with?: Record<string, string> };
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

  test("a key changes with the models its entry holds, and the seed and its readers name the same one", () => {
    const keys = ["cache-seed", "ci", "main", "release"].flatMap((name) =>
      Object.values(workflow(name).jobs)
        .flatMap((job) => job.steps ?? [])
        .map((step) => step.with?.key ?? step.with?.["cache-key"] ?? "")
        .filter((key) => /^(kesha-models-tts|parakeet-coreml-models)-/.test(key)),
    );
    const speech = "kesha-models-tts-v4-${{ hashFiles('rust/src/models/manifest.rs') }}";
    const coreml = "parakeet-coreml-models-v3-${{ runner.os }}-${{ steps.fluidaudio.outputs.rev }}";
    expect([...new Set(keys)].sort()).toEqual([speech, coreml]);
  });

  test("the Linux and Windows entry is filled by an Engine built from the same commit", () => {
    const populate = workflow("cache-seed").jobs["kesha-models"]?.steps?.find((step) => step.name === "Populate models");
    expect(populate).toMatchObject({ run: "cargo run -- install --tts en", "working-directory": "rust" });
  });
});
