#!/usr/bin/env bun
/**
 * ort links any ONNX Runtime without a word, and Microsoft's own builds send telemetry, so read both from the engine (#1909).
 *
 * Usage: bun .github/scripts/check-onnxruntime.ts <engine>
 */
export function checkOnnxRuntime(engine: string, os: string): string[] {
  const builds = [...new Set(engine.match(/ORT Build Info: git-branch=[^,\0]+/g))];
  if (builds.length === 0) throw new Error("the engine names no ONNX Runtime build");
  // macOS keeps the ONNX Runtime that ort downloads: the AMX defect of 1.31 is x86 only.
  if (os !== "macOS" && !builds.every((build) => build.includes("git-branch=rel-1.32."))) {
    throw new Error(`the engine needs ONNX Runtime 1.32, got ${builds.join("; ")}: did rust/ci/onnxruntime.py run before the build?`);
  }
  const telemetry = engine.match(/ORT_DISABLE_TELEMETRY|[a-z.]*data\.microsoft\.com/);
  if (telemetry) throw new Error(`the engine holds ONNX Runtime's telemetry upload: ${telemetry[0]}`);
  return builds;
}

if (import.meta.main) {
  const [path] = process.argv.slice(2);
  if (!path) {
    console.error("usage: check-onnxruntime.ts <engine>");
    process.exit(2);
  }
  try {
    const engine = Buffer.from(await Bun.file(path).arrayBuffer()).toString("latin1");
    console.log(checkOnnxRuntime(engine, process.env.RUNNER_OS ?? "Linux").join("\n"));
  } catch (e) {
    console.error(`FAIL: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
