import { join } from "node:path";
import { writeExecutable } from "./executable";
import { describeJson } from "./fake-engine";
import { holdWhile } from "./process";

/**
 * A fake Engine typed against the `transcribe --stdin-loop` wire of design D5. Each loop process appends `spawn <pid>`
 * to `calls.log`, and each request `req <pid> <tag>`. The tag is in the WAV's data: `hang` writes `<pid>.hang` and never
 * answers, `slow` writes `<pid>.slow` and a progress event `loading the speech model`, and answers after 400 ms, `held` writes `<pid>.held` and answers once `release` is in `dir`, `stray` writes a JSON line that is no answer before its answer, `parting` writes `<pid>.parting`, answers only on SIGTERM and exits 300 ms later.
 * `holds_<model>_<model>` answers with those models as `loaded`, `fails_<model>` fails with them; any other answer adds the models its `asr` event names. A file that is not RIFF fails as the real Engine does.
 * Each request writes a debug event `loop <tag>` and a warn event `library <tag>` to stderr. At the end of stdin a loop logs `exit <pid>`, 300 ms later when `linger` is in `dir`.
 * A cold `transcribe <file>` logs `cold <tag>` and answers as the loop does, `held` included; `hang` it answers, and `stuck` is its own `hang`. The `asr` event says `asked` and no language for `--asr gigaam`, else `audio` and Russian. `flags` gets the request's flags as its text, `long` 500,000 letters and `warns` a warning.
 */
export function writeLoopEngine(dir: string, features = ["transcribe.gigaam", "transcribe.lang_id", "transcribe.itn", "transcribe.stdin_loop"]): string {
  const path = join(dir, "kesha-engine");
  const calls = join(dir, "calls.log");
  const heldUntilRelease = holdWhile(`existsSync(${JSON.stringify(dir)}) && !existsSync(${JSON.stringify(dir)} + "/release")`);
  writeExecutable(
    path,
    `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const args = Bun.argv.slice(2);
if (args[0] === "describe") {
  console.log(${JSON.stringify(describeJson({ features }))});
  process.exit(0);
}
if (args[0] !== "transcribe") process.exit(2);
const transcript = (tag, flags) => (tag === "flags" ? flags.join(" ") : tag === "long" ? "a".repeat(500_000) : "текст " + tag);
const warnings = (tag) => (tag === "warns" ? [{ code: "W_GENERIC", message: "the audio is quiet" }] : []);
const asr = (flags) => ({
  kind: "asr", model: "gigaam", cohere: "unsupported",
  ...(flags.join(" ").includes("--asr gigaam") ? { reason: "asked" } : { language: { code: "ru", confidence: 0.97 }, reason: "audio" }),
});
if (args[1] !== "--stdin-loop") {
  const audio = readFileSync(args[args.length - 1]);
  const tag = /tag=(\\w+);/.exec(audio.toString("latin1", 44, 80))?.[1] ?? "none";
  appendFileSync(${JSON.stringify(calls)}, "cold " + tag + "\\n");
  if (["stuck", "held"].includes(tag)) writeFileSync(${JSON.stringify(dir)} + "/" + process.pid + "." + tag, String(process.pid));
  if (tag === "stuck") ${holdWhile()}
  if (tag === "held") ${heldUntilRelease}
  if (audio.toString("latin1", 0, 4) !== "RIFF") {
    console.error(JSON.stringify({ kind: "error", code: "E_BAD_AUDIO", message: "unsupported audio format" }));
    process.exit(1);
  }
  for (const warning of warnings(tag)) console.error(JSON.stringify({ kind: "warn", ...warning }));
  console.error(JSON.stringify(asr(args)));
  console.log(transcript(tag, args.slice(1, -2)));
  process.exit(0);
}
appendFileSync(${JSON.stringify(calls)}, "spawn " + process.pid + "\\n");
let pending = "";
let kept = [];
for await (const chunk of Bun.stdin.stream()) {
  pending += new TextDecoder().decode(chunk);
  let at;
  while ((at = pending.indexOf("\\n")) >= 0) {
    const { id, args: request } = JSON.parse(pending.slice(0, at));
    pending = pending.slice(at + 1);
    const audio = readFileSync(request[request.length - 1]);
    if (audio.toString("latin1", 0, 4) !== "RIFF") {
      console.log(JSON.stringify({ id, ok: false, error: { code: "E_BAD_AUDIO", message: "unsupported audio format" }, loaded: kept }));
      continue;
    }
    const tag = /tag=([\\w-]+);/.exec(audio.toString("latin1", 44, 80))?.[1] ?? "none";
    appendFileSync(${JSON.stringify(calls)}, "req " + process.pid + " " + tag + "\\n");
    console.error(JSON.stringify({ kind: "debug", t_ms: 7, message: "loop " + tag }));
    console.error(JSON.stringify({ kind: "warn", code: "W_GENERIC", message: "library " + tag }));
    if (["hang", "slow", "held", "parting"].includes(tag)) writeFileSync(${JSON.stringify(dir)} + "/" + process.pid + "." + tag, String(process.pid));
    if (tag === "hang") ${holdWhile()}
    if (tag === "slow") {
      console.error(JSON.stringify({ kind: "progress", phase: "transcribe", message: "loading the speech model" }));
      await Bun.sleep(400);
    }
    if (tag === "held") ${heldUntilRelease}
    if (tag === "parting") {
      let asked = false;
      process.on("SIGTERM", () => (asked = true));
      ${holdWhile("!asked")}
      setTimeout(() => process.exit(0), 300);
    }
    if (tag === "stray") console.log(JSON.stringify({ stray: true }));
    const [outcome, ...loaded] = tag.split("_");
    const picked = asr(request);
    kept = outcome === "holds" || outcome === "fails" ? loaded : [...new Set([...kept, picked.model, ...(picked.language ? ["lang-id"] : [])])];
    if (outcome === "fails") {
      console.log(JSON.stringify({ id, ok: false, error: { code: "E_TRANSCRIBE_FAILED", message: "no text" }, loaded: kept }));
      continue;
    }
    console.log(JSON.stringify({ id, ok: true, text: transcript(tag, request.slice(0, -2)), asr: picked, warnings: warnings(tag), loaded: kept }));
  }
}
if (existsSync(${JSON.stringify(dir)} + "/linger")) await Bun.sleep(300);
appendFileSync(${JSON.stringify(calls)}, "exit " + process.pid + "\\n");
`,
  );
  return path;
}

/** 16 kHz mono 16-bit PCM of `seconds`, its data opening with `tag=<tag>;`. */
export function wav(seconds: number, tag: string): Blob {
  const dataBytes = Math.round(seconds * 32_000);
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVEfmt ", 8, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16_000, 24);
  buf.writeUInt32LE(32_000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  buf.write(`tag=${tag};`, 44, "latin1");
  return new Blob([buf]);
}
