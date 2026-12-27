import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { log } from "../../src/log";
import { createKeshaMcpServer } from "../../src/mcp/server";
import { registerTools } from "../../src/mcp/tools";
import { ResidentEngine } from "../../src/serve/resident";
import { saveEngineEnv } from "../helpers/fake-engine";
import { wav, writeLoopEngine } from "../helpers/loop-engine";
import { trackPid, waitForPidExit } from "../helpers/process";
import { tempDir } from "../helpers/temp-dir";

const ROOT = join(import.meta.dir, "../..");

describe("transcribe_audio on the MCP server's Resident Engine", () => {
  let restoreEnv: () => void;
  let keepAlive: string | undefined;
  let dir: string;

  beforeEach(() => {
    restoreEnv = saveEngineEnv();
    keepAlive = process.env.KESHA_KEEP_ALIVE;
    delete process.env.KESHA_KEEP_ALIVE;
    dir = tempDir("kesha-mcp-resident-");
    process.env.KESHA_HOME = dir;
    process.env.KESHA_ENGINE_BIN = writeLoopEngine(dir);
  });

  afterEach(() => {
    restoreEnv();
    if (keepAlive === undefined) delete process.env.KESHA_KEEP_ALIVE;
    else process.env.KESHA_KEEP_ALIVE = keepAlive;
  });

  const lines = () => (existsSync(join(dir, "calls.log")) ? readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n") : []);
  const engines = () => lines().flatMap((line) => (line.startsWith("spawn ") ? [trackPid(Number(line.slice(6)))] : []));
  const requests = () => lines().flatMap((line) => (/^(req \d+|cold) /.test(line) ? [line.split(" ").at(-1)!] : []));

  async function audio(tag: string): Promise<string> {
    const path = join(dir, `${tag}.wav`);
    writeFileSync(path, Buffer.from(await wav(1, tag).arrayBuffer()));
    return path;
  }

  async function connect(register?: (server: McpServer) => void) {
    const server = register ? new McpServer({ name: "kesha-voice-kit", version: "0" }) : createKeshaMcpServer();
    register?.(server);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "t", version: "0" });
    await client.connect(clientTransport);
    const transcribe = async (tag: string, signal?: AbortSignal) => {
      const result = await client.callTool({ name: "transcribe_audio", arguments: { path: await audio(tag) } }, undefined, { signal });
      return (result.content as Array<{ text: string }>)[0]!.text;
    };
    return { client, transcribe };
  }

  async function engineOf(tag: string): Promise<number> {
    for (let i = 0; i < 400; i++) {
      const file = readdirSync(dir).find((name) => name.endsWith(`.${tag}`));
      if (file) return trackPid(Number.parseInt(file, 10));
      await Bun.sleep(25);
    }
    throw new Error(`no Engine got ${tag}: ${lines().join(", ")}`);
  }

  test("calls in a row run in one Engine, which exits when the client leaves", async () => {
    const { client, transcribe } = await connect();
    expect(await transcribe("one")).toBe("текст one");
    // Lets the server's own setImmediate, the memory check, run between the calls.
    await new Promise((resolve) => setImmediate(resolve));
    expect(await transcribe("two")).toBe("текст two");
    expect(engines()).toHaveLength(1);
    await client.close();
    expect(await waitForPidExit(engines()[0]!)).toBe(true);
  });

  test("a call that finds the Resident Engine busy is answered by an Engine of its own", async () => {
    const { client, transcribe } = await connect();
    const holding = transcribe("held");
    await engineOf("held");
    expect(await transcribe("two")).toBe("текст two");
    writeFileSync(join(dir, "release"), "");
    expect(await holding).toBe("текст held");
    expect(await transcribe("three")).toBe("текст three");
    const [resident] = engines();
    expect(lines()).toEqual([`spawn ${resident}`, `req ${resident} held`, "cold two", `req ${resident} three`]);
    await client.close();
  });

  test.each([
    ["the Resident Engine", 0],
    ["an Engine of its own", 1],
  ])("cancelling the call on %s leaves the other call alone", async (_name, cancelled) => {
    const { client, transcribe } = await connect();
    const tags = cancelled === 0 ? ["hang", "held"] : ["held", "stuck"];
    const cancel = new AbortController();
    const calls: Promise<string>[] = [];
    const pids: number[] = [];
    for (const [i, tag] of tags.entries()) {
      calls.push(transcribe(tag, i === cancelled ? cancel.signal : undefined).catch(() => "cancelled"));
      pids.push(await engineOf(tag));
    }
    cancel.abort();
    expect(await calls[cancelled]!).toBe("cancelled");
    expect(await waitForPidExit(pids[cancelled]!)).toBe(true);
    writeFileSync(join(dir, "release"), "");
    expect(await calls[1 - cancelled]!).toBe("текст held");
    await client.close();
  });

  class Over3Gb extends ResidentEngine {
    override ps() {
      const ps = super.ps();
      return ps && { ...ps, memoryBytes: 3 * 1024 ** 3 + 1 };
    }
  }

  test("an idle Engine stops at once when it holds over 3 GB", async () => {
    const resident = new Over3Gb(Infinity);
    const { client, transcribe } = await connect((server) => registerTools(server, resident));
    expect(await transcribe("one")).toBe("текст one");
    expect(await waitForPidExit(engines()[0]!)).toBe(true);
    expect(await transcribe("two")).toBe("текст two");
    expect(engines()).toHaveLength(2);
    await client.close();
    await resident.shutdown();
  });

  test("an Engine over 3 GB that got the next call right after its answer finishes that call", async () => {
    const resident = new Over3Gb(Infinity);
    const { client } = await connect((server) => registerTools(server, resident));
    const [one, held] = [await audio("one"), await audio("held")];
    const call = (path: string) => client.callTool({ name: "transcribe_audio", arguments: { path } });
    const next = call(one).then(() => call(held));
    await engineOf("held");
    expect(resident.ps()?.until).toBe("running");
    writeFileSync(join(dir, "release"), "");
    expect((await next).structuredContent).toEqual({ text: "текст held" });
    await client.close();
    await resident.shutdown();
  });

  test("KESHA_KEEP_ALIVE=0 stops the Engine after each call", async () => {
    process.env.KESHA_KEEP_ALIVE = "0";
    const { client, transcribe } = await connect();
    expect(await transcribe("one")).toBe("текст one");
    expect(await transcribe("two")).toBe("текст two");
    expect(engines()).toHaveLength(2);
    expect(await waitForPidExit(engines()[1]!)).toBe(true);
    await client.close();
  });

  test("a call whose Engine is killed is answered by an Engine of its own", async () => {
    const { client, transcribe } = await connect();
    const answer = transcribe("hang");
    process.kill(await engineOf("hang"), "SIGKILL");
    expect(await answer).toBe("текст hang");
    expect(requests()).toEqual(["hang", "hang"]);
    await client.close();
  });

  test("a warning of the Resident Engine reaches the server's stderr", async () => {
    const warn = spyOn(log, "warn").mockImplementation(() => {});
    try {
      const { client, transcribe } = await connect();
      expect(await transcribe("warns")).toBe("текст warns");
      expect(engines()).toHaveLength(1);
      expect(warn.mock.calls).toEqual([["the audio is quiet"]]);
      await client.close();
    } finally {
      warn.mockRestore();
    }
  });

  test("with debug output on, each call gets an Engine of its own", async () => {
    log.debugEnabled = true;
    try {
      const { client, transcribe } = await connect();
      expect(await transcribe("one")).toBe("текст one");
      expect(await transcribe("two")).toBe("текст two");
      expect(lines()).toEqual(["cold one", "cold two"]);
      await client.close();
    } finally {
      log.debugEnabled = false;
    }
  });

  test("an Engine without the loop still gets one process per call, side by side", async () => {
    process.env.KESHA_ENGINE_BIN = writeLoopEngine(dir, ["transcribe.gigaam"]);
    const { client, transcribe } = await connect();
    expect(await Promise.all([transcribe("one"), transcribe("two")])).toEqual(["текст one", "текст two"]);
    expect(requests().sort()).toEqual(["one", "two"]);
    expect(engines()).toEqual([]);
    await client.close();
  });

  test.skipIf(process.platform === "win32").each(["one", "hang"])("stdin EOF ends the server and an Engine that last got %s", async (tag) => {
    const server = Bun.spawn([process.execPath, "run", "src/cli-entry.ts", "mcp"], {
      cwd: ROOT,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
      env: { ...process.env, HOME: dir, KESHA_CACHE_DIR: join(dir, "cache") },
    });
    trackPid(server.pid);
    const send = (message: object) => void server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
    send({ method: "notifications/initialized" });
    send({ id: 2, method: "tools/call", params: { name: "transcribe_audio", arguments: { path: await audio(tag) } } });
    void server.stdin.flush();
    if (tag === "hang") await engineOf("hang");
    else {
      let answers = "";
      for await (const chunk of server.stdout) {
        answers += new TextDecoder().decode(chunk);
        if (answers.includes('"id":2')) break;
      }
      expect(answers).toContain("текст one");
    }
    const [engine] = engines();

    void server.stdin.end();

    expect(await waitForPidExit(engine!)).toBe(true);
    expect(await waitForPidExit(server.pid)).toBe(true);
    expect(server.exitCode).toBe(0);
  });
});
