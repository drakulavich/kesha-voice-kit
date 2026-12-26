import { expect, test } from "bun:test";
import { join } from "node:path";
import { writeFakeEngine } from "../helpers/fake-engine";
import { readRepoFile, REPO_ROOT } from "../helpers/repo";
import { tempDir } from "../helpers/temp-dir";

test.skipIf(process.platform === "win32")("`just check` hides an installed engine from the real-engine suites", () => {
  const checkEnv = /^check:\n(?: {4}.*\n)*? {4}(.*)\{\{ just_executable\(\) \}\} test$/m.exec(readRepoFile("justfile"))?.[1];
  const cache = tempDir("kesha-check-engine-");
  const engine = writeFakeEngine(join(cache, "engine", "bin"));
  const gate = 'const { engineGate } = await import("./tests/helpers/model-gate.ts"); console.log((await engineGate()).installed);';
  const engineSeenWith = (assignments: string | undefined) =>
    Bun.spawnSync(["sh", "-c", `${assignments} "$0" --eval '${gate}'`, process.execPath], {
      cwd: REPO_ROOT,
      env: { ...process.env, KESHA_CACHE_DIR: cache, KESHA_ENGINE_BIN: engine, KESHA_REQUIRE_MODEL_TESTS: "" },
    }).stdout.toString();

  expect(engineSeenWith("")).toBe("true\n");
  expect(engineSeenWith(checkEnv)).toBe("false\n");
});
