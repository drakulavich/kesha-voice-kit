import { defineCommand } from "citty";
import { KeshaError } from "../engine/events";
import { DEFAULT_PORT, startServer } from "../serve/server";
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
    port: { type: "string", description: `Port on 127.0.0.1 (default ${DEFAULT_PORT}; 0 picks a free one)`, default: String(DEFAULT_PORT) },
  },
  async run({ args }) {
    const port = parsePort(String(args.port));
    await validateTranscribeRequest();
    let server: ReturnType<typeof startServer>;
    try {
      server = startServer(port);
    } catch (err) {
      if ((err as { code?: string }).code !== "EADDRINUSE") throw err;
      throw new KeshaError("E_INVALID_ARG", `--port ${port}: 127.0.0.1:${port} is taken by another program`, { hint: "pick another port with --port" });
    }
    process.stderr.write(`kesha serve: listening on http://127.0.0.1:${server.port}/v1\n`);
  },
});
