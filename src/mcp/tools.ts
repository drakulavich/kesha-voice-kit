import { type McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { errorMessage } from "../error-utils";
import { KeshaError } from "../engine/events";
import { installHint } from "../install-hint";
import { PATH_ERRNOS } from "../path-errnos";
import { z } from "zod";
import { chmodSync, existsSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { assertAudioFileArgument, transcribeRouted, truncatedWavWarning } from "../transcribe";
import type { ResidentEngine } from "../serve/resident";
import { listVoices, aggregateLanguages } from "./voices";
import { sayRouted, type SayFormat } from "../synth";
import { allocAudioPath, audioDir } from "./audio-output";

/** An idle Engine over this has grown with a long stretch of speech; it is stopped, not kept for the keep-alive. */
const MAX_IDLE_ENGINE_BYTES = 3 * 1024 ** 3;

export function registerTools(server: McpServer, resident: ResidentEngine): void {
  let busy = false;

  /** A call that finds the Resident Engine busy gets an Engine of its own. */
  async function transcribe(path: string, signal: AbortSignal) {
    if (busy) return transcribeRouted(path, { signal });
    busy = true;
    try {
      return await transcribeRouted(path, { signal, resident });
    } finally {
      busy = false;
      resident.idle();
      // Reading the memory runs `ps`, so the answer goes out first.
      setImmediate(() => {
        if (!busy && (resident.ps()?.memoryBytes ?? 0) > MAX_IDLE_ENGINE_BYTES) void resident.shutdown();
      });
    }
  }

  function mimeForExt(file: string): string {
    if (file.endsWith(".flac")) return "audio/flac";
    if (file.endsWith(".ogg")) return "audio/ogg";
    return "audio/wav";
  }

  server.registerResource(
    "synthesized-audio",
    new ResourceTemplate("kesha-audio://{file}", { list: undefined }),
    { title: "Synthesized audio", description: "WAV/OGG/FLAC produced by synthesize_speech." },
    async (uri, { file }) => {
      const name = basename(String(file)); // sandbox: reject path traversal
      const filePath = join(audioDir(), name);
      let bytes: Buffer;
      try {
        bytes = readFileSync(filePath);
      } catch {
        // The SDK sends only `message` and `code`; McpError would prepend "MCP error -32002:" to the message.
        const coded = new KeshaError("E_INPUT_NOT_FOUND", `synthesized-audio: file not found or already swept: ${name}`, {
          hint: "synthesized files are deleted after 24 hours; call synthesize_speech again.",
        });
        throw Object.assign(new Error(errorMessage(coded)), { code: -32002 });
      }
      return { contents: [{ uri: uri.href, mimeType: mimeForExt(name), blob: bytes.toString("base64") }] };
    },
  );

  server.registerTool(
    "synthesize_speech",
    {
      title: "Synthesize speech",
      description:
        "Synthesize speech from text into an audio file and return a resource link. " +
        "Omit voice (or pass an empty string) to auto-route by language (en-am_michael; Russian: ru-giga-m01). " +
        "On Linux and Windows only Russian is recognized: for Spanish, French, Italian or Portuguese text " +
        "pass a voice from list_voices (e.g. es-em_alex), or the English voice reads it.",
      inputSchema: {
        text: z.string().min(1).describe("Text to speak"),
        voice: z.string().optional().describe("Voice id, e.g. en-am_michael"),
        rate: z.number().optional().describe("Speaking rate 0.5-2.0"),
        format: z.enum(["wav", "ogg-opus", "flac"]).optional().describe("Output format (default wav)"),
      },
      outputSchema: {
        uri: z.string(),
        path: z.string(),
        format: z.string(),
        voice: z.string(),
        bytes: z.number(),
      },
      annotations: { readOnlyHint: false, openWorldHint: false },
    },
    async ({ text, voice, rate, format }, extra) => {
      if (extra.signal?.aborted) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: errorMessage(new KeshaError("E_INTERRUPTED", "request cancelled")) }],
        };
      }
      if (rate !== undefined && !(rate >= 0.5 && rate <= 2.0)) {
        const err = new KeshaError("E_INVALID_ARG", `rate ${rate} out of range (0.5-2.0)`);
        return { isError: true, content: [{ type: "text" as const, text: errorMessage(err) }] };
      }
      const fmt: SayFormat = format ?? "wav";
      let outPath: string;
      try {
        outPath = allocAudioPath(fmt);
      } catch (err) {
        const errno = (err as NodeJS.ErrnoException).code ?? "";
        const why = PATH_ERRNOS[errno];
        const coded = new KeshaError(
          why ? "E_INVALID_ARG" : "E_INTERNAL",
          `cannot create the audio folder ${audioDir()}: ${why ? `${why} (${errno})` : errorMessage(err)}`,
          {
            hint: "set KESHA_HOME to a directory you can write to.",
          },
        );
        return { isError: true, content: [{ type: "text" as const, text: errorMessage(coded) }] };
      }
      try {
        // An MCP caller has no stderr to read: the voice it is told is its only record (#942).
        const { voice: resolvedVoice } = await sayRouted({ text, voice: voice || undefined, rate, format: fmt, out: outPath, signal: extra.signal });
        chmodSync(outPath, 0o600);
        const bytes = statSync(outPath).size;
        const file = basename(outPath);
        const uri = `kesha-audio://${file}`;
        const mimeType = mimeForExt(file);
        return {
          content: [
            { type: "resource_link" as const, uri, name: file, mimeType },
            {
              type: "text" as const,
              text: `Synthesized ${bytes} bytes (voice=${resolvedVoice}, format=${fmt}); read via resources/read ${uri}.`,
            },
          ],
          structuredContent: { uri, path: outPath, format: fmt, voice: resolvedVoice, bytes },
        };
      } catch (err) {
        return { isError: true, content: [{ type: "text" as const, text: errorMessage(err) }] };
      }
    },
  );

  server.registerTool(
    "transcribe_audio",
    {
      title: "Transcribe audio",
      description: "Transcribe a local audio file to text.",
      inputSchema: {
        path: z
          .string()
          .describe(
            "Absolute path to a local audio file. Relative paths resolve against the MCP server's own working directory, not the client's — pass an absolute path.",
          ),
      },
      outputSchema: {
        text: z.string(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ path }, extra) => {
      if (extra.signal?.aborted) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: errorMessage(new KeshaError("E_INTERRUPTED", "request cancelled")) }],
        };
      }
      if (!existsSync(path)) {
        const hint = isAbsolute(path)
          ? ""
          : ` (relative paths resolve against the MCP server's working directory, ${process.cwd()} — pass an absolute path instead)`;
        const err = new KeshaError("E_INPUT_NOT_FOUND", `File not found: ${path}${hint}`);
        return { isError: true, content: [{ type: "text" as const, text: errorMessage(err) }] };
      }
      try {
        assertAudioFileArgument(path);
        const truncated = truncatedWavWarning(path);
        const out = await transcribe(path, extra.signal);
        return {
          content: [{ type: "text" as const, text: out.text }, ...(truncated ? [{ type: "text" as const, text: truncated }] : [])],
          structuredContent: { text: out.text },
        };
      } catch (err) {
        return { isError: true, content: [{ type: "text" as const, text: errorMessage(err) }] };
      }
    },
  );

  server.registerTool(
    "list_voices",
    {
      title: "List voices",
      description: "List the installed TTS voices, with their engine and language. `kesha install --tts <lang>` adds a language.",
      inputSchema: {},
      outputSchema: {
        voices: z.array(
          z.object({
            voiceId: z.string(),
            modelId: z.enum(["kokoro", "gigaedge", "unknown"]),
            modelName: z.string(),
            languageCode: z.string(),
            languageName: z.string(),
            gender: z.enum(["male", "female"]).nullable(),
          }),
        ),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const voices = await listVoices();
        const text = voices.length === 0 ? `0 voices installed. Run: ${installHint("--tts")}` : `${voices.length} voices installed.`;
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { voices },
        };
      } catch (err) {
        return { isError: true, content: [{ type: "text" as const, text: errorMessage(err) }] };
      }
    },
  );

  server.registerTool(
    "list_languages",
    {
      title: "List languages",
      description: "List languages available for synthesis, derived from the voices list_voices reports.",
      inputSchema: {},
      outputSchema: {
        languages: z.array(
          z.object({
            languageCode: z.string(),
            languageName: z.string(),
            voiceCount: z.number(),
          }),
        ),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const languages = aggregateLanguages(await listVoices());
        return {
          content: [{ type: "text" as const, text: `${languages.length} languages available.` }],
          structuredContent: { languages },
        };
      } catch (err) {
        return { isError: true, content: [{ type: "text" as const, text: errorMessage(err) }] };
      }
    },
  );
}
