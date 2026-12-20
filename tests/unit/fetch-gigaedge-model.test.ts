import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import modelPlan from "../../model-plan.json" with { type: "json" };
import { fetchPins, gigaedgePins, unverified } from "../../.github/scripts/fetch-gigaedge-model";
import { readRepoFile } from "../helpers/repo";
import { tempDir } from "../helpers/temp-dir";

function loopbackBinds(): boolean {
  try {
    Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() }).stop(true);
    return true;
  } catch {
    return false;
  }
}
const canBindLoopback = loopbackBinds();

describe("fetch-gigaedge-model.ts", () => {
  test("it fetches every file the install plan counts for the Russian voice", () => {
    const pins = gigaedgePins(readRepoFile("rust/src/models/manifest.rs"));
    expect(pins.map(({ file }) => `models/gigaedge-ru/${file}`).sort()).toEqual(modelPlan.gigaedgeRu.map(({ relPath }) => relPath).sort());
    expect(pins.find(({ file }) => file === "text/ru/yo.dict")).toEqual({
      file: "text/ru/yo.dict",
      url: "https://huggingface.co/drakulavich/gigaedge-tts-ru/resolve/0b6d567ae88685474b1cac4e4b25c5706f50d8c4/text/ru/yo.dict",
      sha256: "2d7af547e7d30393cb85fee248e75b350638d384bba34a4afdd4880bf430c52e",
    });
  });

  test("a missing file and a file with other bytes are both refused", () => {
    const dir = tempDir("kesha-gigaedge-pins-");
    const pin = (file: string) => ({ file, url: "", sha256: createHash("sha256").update("pinned").digest("hex") });
    writeFileSync(join(dir, "good"), "pinned");
    writeFileSync(join(dir, "changed"), "other");
    expect(unverified(dir, [pin("good"), pin("changed"), pin("absent")])).toEqual(["changed", "absent"]);
  });

  // A shell-script stub is not something Windows can start as `curl`.
  test.skipIf(process.platform === "win32")("HF_TOKEN reaches curl on stdin and never in its arguments", async () => {
    const dir = tempDir("kesha-gigaedge-stub-curl-");
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "curl"), `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > '${dir}/argv'\ncat > '${dir}/stdin'\nexit 22\n`, { mode: 0o755 });
    const run = Bun.spawn(["bun", ".github/scripts/fetch-gigaedge-model.ts", join(dir, "out")], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HF_TOKEN: "zq7" },
      stdout: "ignore",
      stderr: "ignore",
    });
    expect(await run.exited).toBe(1);
    const argv = readFileSync(join(dir, "argv"), "utf8").split("\n");
    const stdin = readFileSync(join(dir, "stdin"), "utf8");
    expect({
      tokenInArgv: argv.some((a) => a.includes("zq7")),
      configFromStdin: argv.includes("-K") && argv.includes("-"),
      header: stdin.split("\n")[0],
    }).toEqual({
      tokenInArgv: false,
      configFromStdin: true,
      header: 'header = "Authorization: Bearer zq7"',
    });
  });

  describe.skipIf(!canBindLoopback)("against a stand-in Hub (skipped when there is no loopback bind in this sandbox)", () => {
    // A stand-in for the Hub: each file's requests take its next reply, and the last one repeats.
    function hub(replies: Record<string, (() => Response)[]>) {
      const requests: { file: string; auth: string | null }[] = [];
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch(req) {
          const file = new URL(req.url).pathname.slice(1);
          requests.push({ file, auth: req.headers.get("authorization") });
          const mine = replies[file]!;
          return mine[Math.min(requests.filter((r) => r.file === file).length - 1, mine.length - 1)]!();
        },
      });
      const pins = Object.keys(replies).map((file) => ({
        file,
        url: `http://127.0.0.1:${server.port}/${file}`,
        sha256: createHash("sha256").update("pinned").digest("hex"),
      }));
      return { pins, requests, [Symbol.dispose]: () => void server.stop(true) };
    }
    const ok = () => new Response("pinned");
    const limited = (t: number) => () => new Response("slow down", { status: 429, headers: { RateLimit: `"resolvers";r=0;t=${t}` } });
    const recordWaits = () => {
      const waits: number[] = [];
      return { waits, sleep: async (ms: number) => void waits.push(ms) };
    };

    test("HF_TOKEN goes to the Hub as a bearer token", async () => {
      using h = hub({ "voice.bin": [ok] });
      const bad = await fetchPins(tempDir("kesha-gigaedge-token-"), h.pins, { token: "tok", retries: 0, sleep: async () => {} });
      expect({ bad, requests: h.requests }).toEqual({ bad: [], requests: [{ file: "voice.bin", auth: "Bearer tok" }] });
    });

    test("without HF_TOKEN the request carries no Authorization header", async () => {
      using h = hub({ "voice.bin": [ok] });
      const bad = await fetchPins(tempDir("kesha-gigaedge-anon-"), h.pins, { token: "", retries: 0, sleep: async () => {} });
      expect({ bad, requests: h.requests }).toEqual({ bad: [], requests: [{ file: "voice.bin", auth: null }] });
    });

    test("a 429 waits the seconds its RateLimit header names, then fetches again", async () => {
      using h = hub({ "voice.bin": [limited(7), ok] });
      const { waits, sleep } = recordWaits();
      const bad = await fetchPins(tempDir("kesha-gigaedge-429-"), h.pins, { token: "", retries: 0, sleep });
      expect({ bad, waits }).toEqual({ bad: [], waits: [7000] });
    });

    test("a RateLimit reset past five minutes waits five minutes", async () => {
      using h = hub({ "voice.bin": [limited(900), ok] });
      const { waits, sleep } = recordWaits();
      const bad = await fetchPins(tempDir("kesha-gigaedge-cap-"), h.pins, { token: "", retries: 0, sleep });
      expect({ bad, waits }).toEqual({ bad: [], waits: [300_000] });
    });

    test("a 429 without a RateLimit header is left to curl's own retries and fails", async () => {
      using h = hub({ "voice.bin": [() => new Response("slow down", { status: 429 })] });
      const { waits, sleep } = recordWaits();
      const bad = await fetchPins(tempDir("kesha-gigaedge-bare-429-"), h.pins, { token: "", retries: 0, sleep });
      expect({ bad, waits, requests: h.requests.length }).toEqual({ bad: ["voice.bin"], waits: [], requests: 1 });
    });

    test("a Hub that keeps answering 429 gets three attempts, then the file is reported", async () => {
      using h = hub({ "voice.bin": [limited(7)] });
      const { waits, sleep } = recordWaits();
      const bad = await fetchPins(tempDir("kesha-gigaedge-429-forever-"), h.pins, { token: "", retries: 0, sleep });
      expect({ bad, waits, requests: h.requests.length }).toEqual({ bad: ["voice.bin"], waits: [7000, 7000], requests: 3 });
    });

    test("after a 429 only the file still missing is fetched again", async () => {
      using h = hub({ "a.bin": [ok], "b.bin": [limited(7), ok] });
      const bad = await fetchPins(tempDir("kesha-gigaedge-partial-"), h.pins, { token: "", retries: 0, sleep: async () => {} });
      expect({ bad, files: h.requests.map(({ file }) => file).sort() }).toEqual({ bad: [], files: ["a.bin", "b.bin", "b.bin"] });
    });

    test("an unset HF_TOKEN sends no Authorization header", async () => {
      using h = hub({ "voice.bin": [ok] });
      const bad = await fetchPins(tempDir("kesha-gigaedge-unset-"), h.pins, { token: undefined, retries: 0, sleep: async () => {} });
      expect({ bad, requests: h.requests }).toEqual({ bad: [], requests: [{ file: "voice.bin", auth: null }] });
    });

    test("another error that carries a RateLimit header is not waited out", async () => {
      using h = hub({ "voice.bin": [() => new Response("broken", { status: 500, headers: { RateLimit: '"resolvers";r=10;t=30' } })] });
      const { waits, sleep } = recordWaits();
      const bad = await fetchPins(tempDir("kesha-gigaedge-500-ratelimit-"), h.pins, { token: "", retries: 0, sleep });
      expect({ bad, waits, requests: h.requests.length }).toEqual({ bad: ["voice.bin"], waits: [], requests: 1 });
    });

    test("a second 429 after 300 s of waiting ends the attempts", async () => {
      using h = hub({ "voice.bin": [limited(300), limited(300), ok] });
      const { waits, sleep } = recordWaits();
      const bad = await fetchPins(tempDir("kesha-gigaedge-budget-spent-"), h.pins, { token: "", retries: 0, sleep });
      expect({ bad, waits, requests: h.requests.length }).toEqual({ bad: ["voice.bin"], waits: [300_000], requests: 2 });
    });

    test("a wait is cut to what is left of the 300 s budget", async () => {
      using h = hub({ "voice.bin": [limited(200), limited(200), ok] });
      const { waits, sleep } = recordWaits();
      const bad = await fetchPins(tempDir("kesha-gigaedge-budget-left-"), h.pins, { token: "", retries: 0, sleep });
      expect({ bad, waits, requests: h.requests.length }).toEqual({ bad: [], waits: [200_000, 100_000], requests: 3 });
    });

    // Windows hands the script a backslashed path, and curl's config reads \t in "C:\...\Temp" as an escape.
    test("a target path with backslashes is written where it names", async () => {
      using h = hub({ "voice.bin": [ok] });
      const bad = await fetchPins(`${tempDir("kesha-gigaedge-backslash-")}\\temp`, h.pins, { token: "", retries: 0, sleep: async () => {} });
      expect(bad).toEqual([]);
    });
  });
});
