#!/usr/bin/env bun
// Temporary, until `kesha serve`: https://github.com/drakulavich/kesha-voice-kit/issues/1811
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fail = (status: number, message: string) => Response.json({ error: { message } }, { status });

export function startOrcaBridge(options: { port: number; command: string[]; log: (line: string) => void }) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: options.port,
    idleTimeout: 255,
    async fetch(req) {
      if (new URL(req.url).pathname !== "/v1/audio/transcriptions") return fail(404, "no such path");
      // Orca uploads from its main process, which sends no Origin; a web page always does.
      if (req.headers.has("origin")) return fail(403, "browser requests are refused");
      const file = (await req.formData().catch(() => null))?.get("file");
      if (!(file instanceof Blob)) return fail(400, "POST a form with the audio in `file`");
      const dir = await mkdtemp(join(tmpdir(), "kesha-orca-"));
      try {
        const wav = join(dir, "dictation.wav");
        await Bun.write(wav, file);
        const run = Bun.spawn([...options.command, "--json", wav], { stdout: "pipe", stderr: "pipe" });
        const [stdout, stderr, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
        if (code !== 0) return fail(500, Bun.stripANSI(stderr).trim().split("\n").at(-1) || `kesha exited ${code}`);
        const [result] = JSON.parse(stdout);
        options.log(`model=${result.asr?.model} reason=${result.asr?.reason} lang=${result.lang}`);
        return Response.json({ text: result.text });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  });
}

if (import.meta.main) {
  const kesha = Bun.which("kesha");
  if (!kesha) {
    console.error("`kesha` is not on PATH: bun add -g kesha-cli && kesha install");
    process.exit(1);
  }
  const server = startOrcaBridge({ port: Number(process.env.PORT || 9950), command: [kesha], log: console.log });
  console.log(`Orca base URL: http://${server.hostname}:${server.port}/v1`);
}
