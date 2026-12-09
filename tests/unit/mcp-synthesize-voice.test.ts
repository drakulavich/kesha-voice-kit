import { describe, test, expect } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createKeshaMcpServer } from "../../src/mcp/server";
import { DEFAULT_VOICE_ID } from "../../src/voice-routing";
import { describeJson } from "../helpers/fake-engine";
import { tempDir } from "../helpers/temp-dir";

const skipOnWin32 = process.platform === "win32" ? test.skip : test;

const rustSource = (...parts: string[]) => readFileSync(join(import.meta.dir, "..", "..", "rust", "src", ...parts), "utf8").replace(/\r\n/g, "\n");

interface SynthesizingEngine {
  binPath: string;
  /** Every argument the stub's last `say` invocation received. */
  sayArgs(): string[];
}

/**
 * A stub engine that advertises `features`, records the argv of the `say` it is handed, and
 * writes `voiceEvent` as the `voice` event when that argv holds `--voice auto` (nothing when null).
 */
function synthesizingEngine(features: string[], voiceEvent: string | null): SynthesizingEngine {
  const dir = tempDir("kesha-mcp-synth-");
  const binPath = join(dir, "kesha-engine");
  const argvPath = join(dir, "say-argv");
  const event = voiceEvent === null ? ":" : `printf '%s\\n' '{"kind":"voice","voice":"${voiceEvent}"}' >&2`;
  writeFileSync(
    binPath,
    `#!/bin/sh
if [ "$1" = "describe" ]; then
  printf '%s\\n' '${describeJson({ features })}'
  exit 0
fi
if [ "$1" = "say" ]; then
  cat > /dev/null
  : > '${argvPath}'
  out=""
  for a in "$@"; do
    printf '%s\\n' "$a" >> '${argvPath}'
    case "$a" in --out=*) out="\${a#--out=}" ;; esac
  done
  case " $* " in *" --voice auto "*) ${event} ;; esac
  printf 'RIFF' > "$out"
  exit 0
fi
exit 2
`,
  );
  chmodSync(binPath, 0o755);
  return {
    binPath,
    sayArgs: () => readFileSync(argvPath, "utf8").split("\n").filter(Boolean),
  };
}

const ROUTING = ["tts", "tts.voice_routing"];

async function synthesize(engine: SynthesizingEngine, args: Record<string, unknown>) {
  const prev = process.env.KESHA_ENGINE_BIN;
  process.env.KESHA_ENGINE_BIN = engine.binPath;
  try {
    const server = createKeshaMcpServer();
    const [c, s] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    const client = new Client({ name: "t", version: "0" });
    await client.connect(c);
    const res = await client.callTool({ name: "synthesize_speech", arguments: args });
    const text = (res.content as Array<{ type: string; text?: string }>).find((part) => part.type === "text")?.text ?? "";
    return { res, text, voice: (res.structuredContent as { voice: string } | undefined)?.voice };
  } finally {
    if (prev === undefined) delete process.env.KESHA_ENGINE_BIN;
    else process.env.KESHA_ENGINE_BIN = prev;
  }
}

describe("synthesize_speech reports the voice that spoke, from the voice event (#942, #1676)", () => {
  skipOnWin32("voice omitted: hands the engine --voice auto and reports the voice event's voice", async () => {
    const engine = synthesizingEngine(ROUTING, "es-em_alex");
    const { res, voice } = await synthesize(engine, { text: "Hola, la reunión empieza ahora." });

    expect(res.isError).toBeUndefined();
    expect(voice).toBe("es-em_alex");
    expect(engine.sayArgs().slice(0, 3)).toEqual(["say", "--voice", "auto"]);
  });

  skipOnWin32("empty voice routes the same as an omitted one (#1473)", async () => {
    const engine = synthesizingEngine(ROUTING, "ru-vosk-m02");
    const { res, voice } = await synthesize(engine, { text: "Совещание начинается.", voice: "" });

    expect(res.isError).toBeUndefined();
    expect(voice).toBe("ru-vosk-m02");
    expect(engine.sayArgs().slice(0, 3)).toEqual(["say", "--voice", "auto"]);
  });

  skipOnWin32("the caller's voice is echoed back verbatim, with no voice event to read", async () => {
    const engine = synthesizingEngine(ROUTING, null);
    const { res, voice } = await synthesize(engine, { text: "Hola", voice: "es-em_alex" });

    expect(res.isError).toBeUndefined();
    expect(voice).toBe("es-em_alex");
    expect(engine.sayArgs().slice(0, 3)).toEqual(["say", "--voice", "es-em_alex"]);
  });

  skipOnWin32("a capable engine that writes no voice event is E_ENGINE_PROTOCOL, never a guessed voice", async () => {
    const engine = synthesizingEngine(ROUTING, null);
    const { res, text, voice } = await synthesize(engine, { text: "Meeting starts now." });

    expect(res.isError).toBe(true);
    expect(text).toContain("error [E_ENGINE_PROTOCOL]:");
    expect(voice).toBeUndefined();
  });

  skipOnWin32("an older engine without voice routing gets no --voice and is reported as speaking the default voice", async () => {
    const engine = synthesizingEngine(["tts"], null);
    const { res, voice } = await synthesize(engine, { text: "Hola" });

    expect(res.isError).toBeUndefined();
    expect(voice).toBe("en-am_michael");
    expect(engine.sayArgs()).not.toContain("--voice");
  });
});

// The MCP server reports this voice for an engine without voice routing, as the one that
// spoke (#942). Two things have to hold for that report to stay true, so both are parsed
// out of the Rust source rather than copied: the constant's value, and the fact that
// `kesha-engine say` still applies *that* constant when no --voice reaches it.
describe("DEFAULT_VOICE_ID", () => {
  test("matches the engine's fallback voice", () => {
    const engineDefault = rustSource("tts", "voices.rs").match(/DEFAULT_VOICE_ID:\s*&str\s*=\s*"([^"]+)"/)?.[1];
    expect(engineDefault).toBe(DEFAULT_VOICE_ID);
  });

  test("is what the engine's own say applies when no voice reaches it", () => {
    const fallback = rustSource("cli", "say.rs").match(/voice_id\.unwrap_or\(([^)]*)\)/)?.[1];
    expect(fallback).toBe("tts::voices::DEFAULT_VOICE_ID");
  });
});
