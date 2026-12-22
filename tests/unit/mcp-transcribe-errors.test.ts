import { afterEach, describe, test, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createKeshaMcpServer } from "../../src/mcp/server";
import { isolateEngineCache, writeTranscribingEngine } from "../helpers/fake-engine";
import { tempDir } from "../helpers/temp-dir";

async function call(name: string, args: Record<string, unknown>) {
  const server = createKeshaMcpServer();
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: "t", version: "0" });
  await client.connect(c);
  return client.callTool({ name, arguments: args });
}

describe("transcribe_audio result", () => {
  let restore: (() => void) | undefined;
  afterEach(() => restore?.());

  test.skipIf(process.platform === "win32")("is the text alone, for a client that still sends timestamps too (#1864)", async () => {
    restore = isolateEngineCache();
    process.env.KESHA_ENGINE_BIN = writeTranscribingEngine("kesha-mcp-text-", [], "  printf '%s\\n' 'hello there'");
    const path = join(tempDir("kesha-mcp-text-audio-"), "note.wav");
    writeFileSync(path, "");
    for (const args of [{ path }, { path, timestamps: true }]) {
      const res = await call("transcribe_audio", args);
      expect(res.isError).toBeUndefined();
      expect(res.content).toEqual([{ type: "text", text: "hello there" }]);
      expect(res.structuredContent).toEqual({ text: "hello there" });
    }
  });
});

describe("transcribe_audio errors", () => {
  test("missing file returns isError, never throws protocol error", async () => {
    const res = await call("transcribe_audio", { path: "/no/such/file.wav" });
    expect(res.isError).toBe(true);
    expect((res.content as Array<{ text: string }>)[0]?.text).toStartWith("error [E_INPUT_NOT_FOUND]: File not found: /no/such/file.wav");
  });

  test("missing relative path explains cwd resolution and recommends absolute path", async () => {
    const res = await call("transcribe_audio", { path: "./no-such-file.wav" });
    expect(res.isError).toBe(true);
    const text = (res.content as Array<{ text: string }>)[0]?.text;
    expect(text).toContain("File not found");
    expect(text).toContain("relative paths resolve against the MCP server's working directory");
    expect(text).toContain(process.cwd());
    expect(text).toContain("absolute path");
  });
});
