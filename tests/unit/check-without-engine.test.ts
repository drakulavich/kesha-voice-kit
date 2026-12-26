import { expect, test } from "bun:test";
import { join } from "node:path";
import { writeFakeEngine } from "../helpers/fake-engine";
import { readRepoFile, REPO_ROOT } from "../helpers/repo";
import { tempDir } from "../helpers/temp-dir";

const PROBE = `
  const { harnessHome } = await import("./tests/helpers/harness-home.ts");
  const { engineGate } = await import("./tests/helpers/model-gate.ts");
  Object.assign(process.env, harnessHome(process.env, () => process.env.PROBE_HOME + "/private", process.env.PROBE_HOME));
  console.log((await engineGate()).installed ? "engine" : "no engine");
`;

test.skipIf(process.platform === "win32")("`just check` hides an installed engine from the real-engine suites", () => {
  const checkEnv = /^check:\n(?: {4}.*\n)*? {4}(.*)\{\{ just_executable\(\) \}\} test$/m.exec(readRepoFile("justfile"))?.[1];
  const home = tempDir("kesha-check-engine-");
  const engine = writeFakeEngine(join(home, ".cache", "kesha", "engine", "bin"));
  const probeWith = (assignments: string | undefined) =>
    Bun.spawnSync(["sh", "-c", `${assignments} "$0" --eval '${PROBE}'`, process.execPath], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PROBE_HOME: home,
        KESHA_HOME: undefined,
        KESHA_CACHE_DIR: undefined,
        KESHA_ENGINE_BIN: engine,
        KESHA_REQUIRE_MODEL_TESTS: undefined,
      },
    }).stdout.toString();

  expect(probeWith("")).toBe("engine\n");
  expect(probeWith(checkEnv)).toBe("no engine\n");
});
