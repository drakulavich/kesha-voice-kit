import { describe, expect, test } from "bun:test";
import { checkOnnxRuntime } from "../../.github/scripts/check-onnxruntime";

const build = (version: string) => `ORT Build Info: git-branch=rel-${version}, git-commit-id=fab30a4`;

describe("check-onnxruntime", () => {
  test("accepts an engine with ONNX Runtime 1.32 and no telemetry upload", () => {
    expect(checkOnnxRuntime(`\0${build("1.32.0")}\0`, "Linux")).toEqual(["ORT Build Info: git-branch=rel-1.32.0"]);
  });

  test("refuses 1.31 on Linux and Windows and accepts it on macOS", () => {
    for (const os of ["Linux", "Windows"]) {
      expect(() => checkOnnxRuntime(build("1.31.0"), os)).toThrow("the engine needs ONNX Runtime 1.32, got ORT Build Info: git-branch=rel-1.31.0");
    }
    expect(checkOnnxRuntime(build("1.31.0"), "macOS")).toEqual(["ORT Build Info: git-branch=rel-1.31.0"]);
  });

  test("refuses an engine that holds 1.31 next to 1.32", () => {
    expect(() => checkOnnxRuntime(`${build("1.32.0")}\0${build("1.31.0")}`, "Linux")).toThrow("the engine needs ONNX Runtime 1.32");
  });

  test("refuses an engine that names no ONNX Runtime", () => {
    expect(() => checkOnnxRuntime("nothing", "macOS")).toThrow("the engine names no ONNX Runtime build");
  });

  test("refuses an engine with a telemetry upload", () => {
    for (const [os, version] of [
      ["Linux", "1.32.0"],
      ["Windows", "1.32.0"],
      ["macOS", "1.31.0"],
    ] as const) {
      for (const trace of ["ORT_DISABLE_TELEMETRY", "https://eu-mobile.events.data.microsoft.com/OneCollector"]) {
        expect(() => checkOnnxRuntime(`${build(version)}\0${trace}`, os)).toThrow("telemetry upload");
      }
    }
  });
});
