import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import modelPlan from "../../model-plan.json" with { type: "json" };
import { fetchPins, gigaedgePins, unverified } from "../../.github/scripts/fetch-gigaedge-model";
import { readRepoFile } from "../helpers/repo";
import { tempDir } from "../helpers/temp-dir";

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

  // A stand-in for the Hub: each request takes the next reply, and the last one repeats.
  function hub(replies: (() => Response)[]) {
    const auth: (string | null)[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        auth.push(req.headers.get("authorization"));
        return replies[Math.min(auth.length - 1, replies.length - 1)]!();
      },
    });
    const pin = { file: "voice.bin", url: `http://127.0.0.1:${server.port}/voice.bin`, sha256: createHash("sha256").update("pinned").digest("hex") };
    return { server, auth, pin };
  }
  const ok = () => new Response("pinned");
  const limited = (t: number) => () => new Response("slow down", { status: 429, headers: { RateLimit: `"resolvers";r=0;t=${t}` } });

  test("HF_TOKEN goes to the Hub as a bearer token", async () => {
    const { server, auth, pin } = hub([ok]);
    const bad = await fetchPins(tempDir("kesha-gigaedge-token-"), [pin], { token: "hf_secret", retries: 0, sleep: async () => {} });
    server.stop(true);
    expect({ bad, auth }).toEqual({ bad: [], auth: ["Bearer hf_secret"] });
  });

  test("without HF_TOKEN the request carries no Authorization header", async () => {
    const { server, auth, pin } = hub([ok]);
    const bad = await fetchPins(tempDir("kesha-gigaedge-anon-"), [pin], { token: "", retries: 0, sleep: async () => {} });
    server.stop(true);
    expect({ bad, auth }).toEqual({ bad: [], auth: [null] });
  });

  test("a 429 waits the seconds its RateLimit header names, then fetches again", async () => {
    const { server, pin } = hub([limited(7), ok]);
    const waits: number[] = [];
    const bad = await fetchPins(tempDir("kesha-gigaedge-429-"), [pin], { token: "", retries: 0, sleep: async (ms) => void waits.push(ms) });
    server.stop(true);
    expect({ bad, waits }).toEqual({ bad: [], waits: [7000] });
  });

  test("a RateLimit reset past five minutes waits five minutes", async () => {
    const { server, pin } = hub([limited(900), ok]);
    const waits: number[] = [];
    const bad = await fetchPins(tempDir("kesha-gigaedge-cap-"), [pin], { token: "", retries: 0, sleep: async (ms) => void waits.push(ms) });
    server.stop(true);
    expect({ bad, waits }).toEqual({ bad: [], waits: [300_000] });
  });

  test("a 429 without a RateLimit header is left to curl's own retries and fails", async () => {
    const { server, auth, pin } = hub([() => new Response("slow down", { status: 429 })]);
    const waits: number[] = [];
    const bad = await fetchPins(tempDir("kesha-gigaedge-bare-429-"), [pin], { token: "", retries: 0, sleep: async (ms) => void waits.push(ms) });
    server.stop(true);
    expect({ bad, waits, requests: auth.length }).toEqual({ bad: ["voice.bin"], waits: [], requests: 1 });
  });
});
