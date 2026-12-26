import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { packageVersion } from "../package-info";
import { resolveKeepAlive } from "../serve/keep-alive";
import { ResidentEngine } from "../serve/resident";
import { sweepOldAudio } from "./audio-output";
import { registerTools } from "./tools";

export function createKeshaMcpServer(): McpServer {
  sweepOldAudio();
  const server = new McpServer({ name: "kesha-voice-kit", version: packageVersion });
  const resident = new ResidentEngine(resolveKeepAlive(undefined));
  server.server.onclose = () => void resident.shutdown();
  registerTools(server, resident);
  return server;
}
