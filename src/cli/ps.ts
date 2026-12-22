import { defineCommand } from "citty";
import type { Ps } from "../serve/resident";
import { askServer, serveSocketPath } from "../serve/socket";

const NO_SOCKET_ON_WINDOWS = "kesha serve has no socket on Windows: stop kesha serve to free its models";
const NOT_RUNNING = "kesha serve is not running";

function gigabytes(bytes: number | null): string {
  return bytes === null ? "?" : `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function until(value: Ps["until"], now: number): string {
  if (typeof value === "string") return value;
  const left = Math.max(0, Math.round((value - now) / 1000));
  const minutes = Math.floor(left / 60);
  return `${minutes > 0 ? `${minutes}m ` : ""}${left % 60}s from now`;
}

function renderPs(engine: Ps, now: number): string {
  const models = engine.models.join(", ") || "-";
  const rows = [
    ["MODELS", "MEMORY", "UNTIL"],
    [models, gigabytes(engine.memoryBytes), until(engine.until, now)],
  ];
  const width = (i: number) => Math.max(...rows.map((r) => r[i]!.length));
  return rows.map((r) => `${r[0]!.padEnd(width(0))}   ${r[1]!.padEnd(width(1))}   ${r[2]}`).join("\n");
}

async function ask(route: string, method: "GET" | "POST"): Promise<unknown> {
  const path = serveSocketPath();
  if (path === null) return "windows";
  return askServer(path, route, method);
}

export const psCommand = defineCommand({
  meta: { name: "ps", description: "Show what the Engine of a running `kesha serve` holds, its memory and until when" },
  async run() {
    const answer = await ask("/api/ps", "GET");
    if (answer === "windows") return console.log(NO_SOCKET_ON_WINDOWS);
    if (answer === null) return console.log(NOT_RUNNING);
    const { engine } = answer as { engine: Ps | null };
    console.log(engine ? renderPs(engine, Date.now()) : "no model loaded");
  },
});

export const stopCommand = defineCommand({
  meta: { name: "stop", description: "Free the models of a running `kesha serve`; the server keeps listening" },
  async run() {
    const answer = await ask("/api/stop", "POST");
    if (answer === "windows") return console.log(NO_SOCKET_ON_WINDOWS);
    if (answer === null) return console.log(NOT_RUNNING);
    console.log((answer as { result: string }).result);
  },
});
