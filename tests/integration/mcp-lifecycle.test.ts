import { describe, expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { trackPid, waitForPidExit, waitForPidFile } from "../helpers/process";
import { describeJson } from "../helpers/fake-engine";
import { tempDir } from "../helpers/temp-dir";

const DEFAULT_CWD = `${import.meta.dir}/../..`;

function createHangingEngine(dir: string, enginePidPath: string): string {
  const enginePath = join(dir, "kesha-engine");
  writeFileSync(
    enginePath,
    `#!${process.execPath}
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ backend: "fake", features: ["tts"] }))});
  process.exit(0);
}
if (args[0] === "transcribe" || (args[0] === "say" && args[1] === "--list-voices")) {
  await Bun.write(${JSON.stringify(enginePidPath)}, String(process.pid));
  await Bun.sleep(2 ** 31 - 1);
}
console.error("unexpected fake engine args: " + JSON.stringify(args));
process.exit(2);
`,
  );
  chmodSync(enginePath, 0o755);
  return enginePath;
}

// The MCP server is a long-lived stdio process: an unregistered list_voices spawn
// would leave the Engine to be reaped by the shell, outliving the request that
// created it, and no SIGINT handler would terminate it (#939).
describe("MCP server lifecycle", () => {
  test("interrupting the server terminates a list_voices Engine spawn", async () => {
    if (process.platform === "win32") return;
    const dir = tempDir("kesha-mcp-lifecycle-");
    const enginePidPath = join(dir, "engine.pid");
    const enginePath = createHangingEngine(dir, enginePidPath);

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["run", "src/cli-entry.ts", "mcp"],
      cwd: DEFAULT_CWD,
      env: {
        ...(process.env as Record<string, string>),
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        HOME: dir,
        KESHA_CACHE_DIR: join(dir, "cache"),
        KESHA_ENGINE_BIN: enginePath,
      },
    });
    const client = new Client({ name: "t", version: "0" });
    await client.connect(transport);

    // list_voices spawns the hanging Engine and never resolves; the interrupt below
    // is what ends it. Swallow the transport-closed rejection that the interrupt causes.
    void client.callTool({ name: "list_voices", arguments: {} }).catch(() => {});

    const enginePid = await waitForPidFile(enginePidPath);
    const serverPid = transport.pid;
    expect(serverPid).not.toBeNull();
    process.kill(serverPid!, "SIGINT");

    expect(await waitForPidExit(enginePid)).toBe(true);
    await transport.close().catch(() => {});
  }, 30_000);
});

// Exploratory S7-2: with a call in flight, a client that died left `kesha mcp` at PPID 1 with its engine
// still running; the SDK's stdio transport never watches stdin for EOF, so nothing ended the call.
describe("MCP server stdin EOF", () => {
  test("closing stdin mid-call stops the engine and exits the server", async () => {
    if (process.platform === "win32") return;
    const dir = tempDir("kesha-mcp-eof-");
    const enginePidPath = join(dir, "engine.pid");
    const enginePath = createHangingEngine(dir, enginePidPath);
    writeFileSync(join(dir, "audio.wav"), "");

    const server = Bun.spawn([process.execPath, "run", "src/cli-entry.ts", "mcp"], {
      cwd: DEFAULT_CWD,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
      env: {
        ...(process.env as Record<string, string>),
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        HOME: dir,
        KESHA_HOME: dir,
        KESHA_CACHE_DIR: join(dir, "cache"),
        KESHA_ENGINE_BIN: enginePath,
      },
    });
    trackPid(server.pid);
    const send = (message: unknown) => void server.stdin.write(`${JSON.stringify(message)}\n`);
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
    });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "transcribe_audio", arguments: { path: join(dir, "audio.wav") } },
    });
    void server.stdin.flush();
    const enginePid = await waitForPidFile(enginePidPath);

    void server.stdin.end();

    expect(await waitForPidExit(enginePid)).toBe(true);
    expect(await waitForPidExit(server.pid)).toBe(true);
  }, 30_000);
});
