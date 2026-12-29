import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../helpers/temp-dir";

function check(engine: string, runnerOs = "Linux") {
  const file = join(tempDir("onnxruntime-"), "engine");
  writeFileSync(file, `\0\u0001${engine}\0`);
  const run = Bun.spawnSync(["bash", ".github/scripts/check-onnxruntime.sh", file], { env: { ...process.env, RUNNER_OS: runnerOs } });
  return { exitCode: run.exitCode, stderr: run.stderr.toString() };
}

const build = (version: string) => `ORT Build Info: git-branch=rel-${version}, git-commit-id=fab30a4`;

describe.skipIf(process.platform === "win32")("check-onnxruntime", () => {
  test("accepts an engine with ONNX Runtime 1.32 and no telemetry upload", () => {
    expect(check(build("1.32.0"))).toEqual({ exitCode: 0, stderr: "" });
  });

  test("refuses 1.31 on Linux and Windows and accepts it on macOS", () => {
    for (const os of ["Linux", "Windows"]) {
      const { exitCode, stderr } = check(build("1.31.0"), os);
      expect(stderr).toContain("the engine needs ONNX Runtime 1.32");
      expect(exitCode).toBe(1);
    }
    expect(check(build("1.31.0"), "macOS").exitCode).toBe(0);
  });

  test("refuses an engine that names no ONNX Runtime", () => {
    expect(check("nothing", "macOS")).toEqual({ exitCode: 1, stderr: "the engine names no ONNX Runtime build\n" });
  });

  test("refuses an engine with a telemetry upload", () => {
    for (const trace of ["ORT_DISABLE_TELEMETRY", "https://eu-mobile.events.data.microsoft.com/OneCollector"]) {
      const { exitCode, stderr } = check(`${build("1.32.0")}\0${trace}`);
      expect(stderr).toContain("telemetry upload");
      expect(exitCode).toBe(1);
    }
  });
});
