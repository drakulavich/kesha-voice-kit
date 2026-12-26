import { describe, test, expect } from "bun:test";
import { readdirSync } from "node:fs";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getEngineBinPath } from "../../src/engine";
import { createKeshaMcpServer } from "../../src/mcp/server";
import { registerTools } from "../../src/mcp/tools";
import { ResidentEngine } from "../../src/serve/resident";
import { isolateEngineCache } from "../helpers/fake-engine";

async function call(args: Record<string, unknown>) {
  const server = createKeshaMcpServer();
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: "t", version: "0" });
  await client.connect(c);
  return client.callTool({ name: "synthesize_speech", arguments: args });
}

describe("synthesize_speech errors", () => {
  test("rate out of range or NaN is isError", async () => {
    const outOfRange = await call({ text: "hi", rate: 9 });
    expect(outOfRange.isError).toBe(true);
    expect((outOfRange.content as Array<{ text: string }>)[0]?.text).toBe("error [E_INVALID_ARG]: rate 9 out of range (0.5-2.0)");

    const nanRate = await call({ text: "hi", rate: Number.NaN });
    expect(nanRate.isError).toBe(true);
  });

  test("missing engine fails loud with install hint and no download", async () => {
    const restore = isolateEngineCache();
    const cache = process.env.KESHA_CACHE_DIR!;
    const stdinTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
    try {
      const res = await call({ text: "hello", voice: "en-am_michael" });
      expect(res.isError).toBe(true);
      expect((res.content as Array<{ text: string }>)[0]?.text).toBe(
        `error [E_ENGINE_SPAWN]: No speech synthesis backend is installed: no kesha-engine at ${getEngineBinPath()}\n` +
          "  hint: KESHA_CACHE_DIR is set; run `kesha install --tts` to install there, or unset it",
      );
      expect(readdirSync(cache)).toEqual([]);
    } finally {
      Object.defineProperty(process.stdin, "isTTY", { value: stdinTTY, configurable: true });
      restore();
    }
  });
});

describe("a call cancelled before it starts (#1381)", () => {
  type Handler = (args: Record<string, unknown>, extra: { signal: AbortSignal }) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
  const handlers: Record<string, Handler> = {};
  registerTools(
    {
      registerTool: (name: string, _config: unknown, handler: Handler) => (handlers[name] = handler),
      registerResource: () => {},
    } as never,
    new ResidentEngine(0),
  );

  test.each(["synthesize_speech", "transcribe_audio"])("%s reports E_INTERRUPTED", async (name) => {
    const res = await handlers[name]!({ text: "hi", path: "/x.ogg" }, { signal: AbortSignal.abort() });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toBe("error [E_INTERRUPTED]: request cancelled");
  });
});
