import { defineCommand } from "citty";
import { resolveAsr } from "../asr-routing";
import { getEngineCapabilities } from "../engine";
import { KeshaError } from "../engine/events";
import { log } from "../log";
import { DEFAULT_KEEP_ALIVE, resolveKeepAlive } from "../serve/keep-alive";
import { DEFAULT_PORT, startServer } from "../serve/server";
import { serveSocketPath } from "../serve/socket";
import { installService, uninstallService } from "../serve/service";
import { validateTranscribeRequest } from "../transcribe";

function parsePort(raw: string): number {
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port > 65_535) throw new KeshaError("E_INVALID_ARG", `--port must be a whole number from 0 to 65535, got '${raw}'`);
  return port;
}

export const serveCommand = defineCommand({
  meta: {
    name: "serve",
    description:
      "Serve OpenAI's POST /v1/audio/transcriptions on 127.0.0.1 for dictation apps such as Orca, one Transcription at a time. " +
      "Point the app's OpenAI-compatible speech model at the URL it prints.",
  },
  args: {
    install: { type: "boolean", description: "Keep it running: a login service (launchd on macOS, systemd --user on Linux) that restarts it", default: false },
    uninstall: { type: "boolean", description: "Stop and remove the service --install wrote", default: false },
    port: { type: "string", description: `Port on 127.0.0.1 (default ${DEFAULT_PORT}; 0 picks a free one)`, default: String(DEFAULT_PORT) },
    "keep-alive": {
      type: "string",
      description: `How long the Engine keeps its models after the last request: 30s, 5m, 1h, 0 to free them at once, -1 to keep them (default ${DEFAULT_KEEP_ALIVE}, or KESHA_KEEP_ALIVE)`,
    },
  },
  async run({ args }) {
    const port = parsePort(String(args.port));
    if (args.install && args.uninstall) throw new KeshaError("E_INVALID_ARG", "--install and --uninstall cannot be used together");
    if (args.uninstall) return uninstallService();
    const keepAlive = args["keep-alive"] === undefined ? undefined : String(args["keep-alive"]);
    const keepAliveMs = resolveKeepAlive(keepAlive);
    const asr = resolveAsr();
    if (args.install && port === 0) throw new KeshaError("E_INVALID_ARG", "--install needs a fixed --port: 0 would pick a new one at every start");
    if (args.install) {
      installService(port, keepAlive);
      const models = (await getEngineCapabilities().catch(() => null))?.asr?.models;
      if (models?.some((m) => m.name === "gigaam" && m.state === "installed")) log.progress(`kesha serve: speech model: ${asr ?? "picked by language"}`);
      return;
    }
    await validateTranscribeRequest();
    let server: Awaited<ReturnType<typeof startServer>>;
    try {
      server = await startServer(port, { keepAliveMs, socketPath: serveSocketPath(), asr });
    } catch (err) {
      if ((err as { code?: string }).code !== "EADDRINUSE") throw err;
      throw new KeshaError("E_INVALID_ARG", `--port ${port}: 127.0.0.1:${port} is taken by another program`, { hint: "pick another port with --port" });
    }
    process.stderr.write(`kesha serve: listening on http://127.0.0.1:${server.port}/v1\n`);
  },
});
