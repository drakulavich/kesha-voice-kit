import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AsrModelCapability, DescribeDocument, FlagSchema, TtsLanguageCapability } from "../../src/engine/describe";
import { engineChecksums } from "../../src/engine-install";
import { writeExecutable } from "./executable";
import { removeTempDir, tempDir } from "./temp-dir";

const ENGINE_ENV = ["KESHA_ENGINE_BIN", "KESHA_CACHE_DIR", "KESHA_HOME", "HOME", "KESHA_MODEL_MIRROR", "KESHA_STATS_DB"] as const;

export interface StagedEngineHome {
  /** The temp directory standing in for `$HOME`; the suite tears it down. */
  dir: string;
  cache: string;
  binDir: string;
  binPath: string;
}

/**
 * Creates a temp `$HOME` holding the engine cache layout and points `HOME`, `KESHA_CACHE_DIR`
 * and `KESHA_ENGINE_BIN` at it. The bin directory exists; no engine is written, so the caller
 * decides whether it is healthy, mute or absent.
 *
 * Restore the environment with `saveEngineEnv()`'s undo; the directory needs no cleanup.
 */
export function stageEngineHome(prefix: string): StagedEngineHome {
  const dir = tempDir(prefix);
  const cache = join(dir, ".cache", "kesha");
  const binDir = join(cache, "engine", "bin");
  mkdirSync(binDir, { recursive: true });
  const binPath = join(binDir, "kesha-engine");
  process.env.HOME = dir;
  process.env.KESHA_CACHE_DIR = cache;
  process.env.KESHA_ENGINE_BIN = binPath;
  return { dir, cache, binDir, binPath };
}

/** Snapshots the engine-related env so a test can point them at a temp dir and restore afterwards. */
export function saveEngineEnv(): () => void {
  const saved = ENGINE_ENV.map((key) => [key, process.env[key]] as const);
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

/**
 * Redirects the whole engine cache into a throwaway dir for one test, and returns the undo.
 *
 * #796: pointing `KESHA_ENGINE_BIN` at a temp path is opt-in per test, so a test that reaches
 * `installEngine` before staging one falls back to `~/.cache/kesha` and overwrites the
 * developer's real engine. Overriding `KESHA_CACHE_DIR` makes that fallback harmless instead
 * of relying on every test to remember.
 */
export function isolateEngineCache(): () => void {
  const restore = saveEngineEnv();
  const dir = mkdtempSync(join(tmpdir(), "kesha-cache-isolated-"));
  process.env.KESHA_CACHE_DIR = dir;
  delete process.env.KESHA_ENGINE_BIN;
  return () => {
    restore();
    engineChecksums.forRelease = realChecksums;
    engineChecksums.pins = realPins;
    removeTempDir(dir);
  };
}

const realChecksums = engineChecksums.forRelease;
const realPins = engineChecksums.pins;

/**
 * Makes the installer expect the SHA-256 of the stand-in body a test serves for a release, since no
 * stub can hash to the real pins. `isolateEngineCache`'s undo restores the real check, which
 * `engine-integrity.test.ts` covers.
 */
export function expectServedBody(bodyFor: (version: string) => string): void {
  engineChecksums.forRelease = (version) => async () => ({
    sha256: createHash("sha256").update(bodyFor(version)).digest("hex"),
    source: "the SHA-256 of the body this test serves",
  });
}

type Row = [command: string, flag: string, schema: FlagSchema];

/** Mirror of `gate_rows()` in `rust/src/protocol/describe.rs`; `describe-template.test.ts` pins it to the released document. */
const DESCRIBE_ROWS: Row[] = [
  ["transcribe", "vad", { gate: null, conflicts: ["no-vad"] }],
  ["transcribe", "no-vad", { gate: null, conflicts: ["vad"] }],
  ["transcribe", "itn", { gate: "transcribe.itn" }],
  ["transcribe", "asr", { gate: ["transcribe.cohere", "transcribe.gigaam"] }],
  ["transcribe", "lang", { gate: ["transcribe.cohere", "transcribe.gigaam"] }],
  ["transcribe", "lang-id", { gate: "transcribe.lang_id" }],
  ["record", "out", { gate: null, conflicts: ["live"] }],
  ["record", "live", { gate: "record.live" }],
  ["record", "max-seconds", { gate: null }],
  ["record", "auto-stop", { gate: "record.live.auto-stop", requires: ["live"] }],
  ["record", "auto-stop-silence-ms", { gate: "record.live.auto-stop", requires: ["auto-stop"] }],
  ["record", "auto-stop-threshold", { gate: "record.live.auto-stop", requires: ["auto-stop"] }],
  ["record", "auto-stop-min-speech-ms", { gate: "record.live.auto-stop", requires: ["auto-stop"] }],
  ["models", "json", { gate: "models" }],
  ["install", "no-cache", { gate: null }],
  ["install", "vad", { gate: null }],
  ["install", "no-warmup", { gate: null }],
  ["install", "tts", { gate: "tts", values: "langs" }],
  ["install", "cohere", { gate: null }],
  ["install", "gigaam", { gate: null }],
  ["say", "voice", { gate: "tts" }],
  ["say", "lang", { gate: "tts" }],
  ["say", "out", { gate: "tts" }],
  ["say", "rate", { gate: "tts.prosody_rate" }],
  ["say", "list-voices", { gate: "tts" }],
  ["say", "ssml", { gate: "tts" }],
  ["say", "format", { gate: "tts" }],
  ["say", "bitrate", { gate: "tts" }],
  ["say", "sample-rate", { gate: "tts" }],
  ["say", "model", { gate: "tts", requires: ["voice-file"] }],
  ["say", "voice-file", { gate: "tts", requires: ["model"] }],
  ["say", "stdin-loop", { gate: "tts" }],
  ["say", "no-expand-abbrev", { gate: "tts.en_acronym_expansion", whenUngated: "drop" }],
];
const FLAGLESS_COMMANDS = ["describe", "detect-lang", "detect-text-lang"];

export interface DescribeOptions {
  backend?: string;
  profile?: string;
  features?: string[];
  tts?: { languages: TtsLanguageCapability[] };
  asr?: { models: AsrModelCapability[] };
  protocolVersion?: number;
}

export function describeDocument(opts: DescribeOptions = {}): DescribeDocument {
  const features = opts.features ?? ["tts"];
  const ttsBuild = features.includes("tts");
  const commands: DescribeDocument["commands"] = {};
  for (const name of FLAGLESS_COMMANDS) commands[name] = { flags: {} };
  for (const [command, flag, schema] of DESCRIBE_ROWS) {
    if ((command === "say" || (command === "install" && flag === "tts")) && !ttsBuild) continue;
    if (command === "install" && flag === "cohere" && !features.includes("transcribe.cohere")) continue;
    if (command === "install" && flag === "gigaam" && !features.includes("transcribe.gigaam")) continue;
    // The recorded pacts predate --lang-id; every Engine that has the flag advertises the feature.
    if (command === "transcribe" && flag === "lang-id" && !features.includes("transcribe.lang_id")) continue;
    if (command === "models" && !features.includes("models")) continue;
    commands[command] ??= { flags: {} };
    commands[command].flags[flag] = schema;
  }
  const sorted = Object.fromEntries(
    Object.keys(commands)
      .sort()
      .map((name) => [name, { flags: Object.fromEntries(Object.entries(commands[name]!.flags).sort()) }]),
  );
  const doc: DescribeDocument = {
    protocolVersion: opts.protocolVersion ?? 4,
    backend: opts.backend ?? "fake",
    profile: opts.profile ?? "linux",
    features,
    commands: sorted,
  };
  if (opts.tts) doc.tts = opts.tts;
  if (opts.asr) doc.asr = opts.asr;
  return doc;
}

/** Engines up to v2.12 list the flags of the removed speaker labels and segments; the CLI reads none of them. */
export function withoutRemovedFlags(doc: DescribeDocument): DescribeDocument {
  delete doc.commands.transcribe?.flags.speakers;
  delete doc.commands.transcribe?.flags.json;
  delete doc.commands.install?.flags.diarize;
  return doc;
}

export function describeJson(opts: DescribeOptions = {}): string {
  return JSON.stringify(describeDocument(opts));
}

/** Answers `describe` and exits 2 otherwise; `null` writes a mute engine. */
export function writeFakeEngine(binDir: string, features: string[] | null = ["tts"]): string {
  mkdirSync(binDir, { recursive: true });
  const binPath = join(binDir, "kesha-engine");
  const body =
    features === null
      ? ""
      : `if [ "$1" = "describe" ]; then\n  printf '%s\\n' '${describeJson({ backend: "fake-coreml", profile: "darwin", features })}'\n  exit 0\nfi\n`;
  writeExecutable(binPath, `#!/bin/sh\n${body}exit 2\n`);
  return binPath;
}

/**
 * Advertises `models` and answers `models --json` with `components`, so a caller reads install state from it alone.
 * `null` fails that command with E_CACHE_CORRUPT; `"hang"` never answers it; `"garbage"` answers what is not JSON.
 */
export function writeModelStateEngine(binDir: string, components: Record<string, unknown> | null | "hang" | "garbage", backend = "onnx"): string {
  mkdirSync(binDir, { recursive: true });
  const binPath = join(binDir, "kesha-engine");
  const answer =
    components === "hang"
      ? "exec sleep 30"
      : components === "garbage"
        ? `printf "%s\\n" 'not json'\n  exit 0`
        : components === null
          ? `printf "%s\\n" '{"kind":"error","code":"E_CACHE_CORRUPT","message":"models dir unreadable"}' >&2\n  exit 1`
          : `printf "%s\\n" '${JSON.stringify({ components })}'\n  exit 0`;
  writeExecutable(
    binPath,
    `#!/bin/sh
if [ "$1" = "describe" ]; then
  printf "%s\\n" '${describeJson({ backend, features: ["models"] })}'
  exit 0
fi
if [ "$1" = "models" ] && [ "$2" = "--json" ]; then
  ${answer}
fi
exit 2
`,
  );
  return binPath;
}

export function writeTranscribingEngine(prefix: string, features: string[], transcribeBody: string, detectedLang?: string): string {
  const dir = tempDir(prefix);
  const path = join(dir, "kesha-engine");
  writeExecutable(
    path,
    `#!/bin/sh
if [ "$1" = "describe" ]; then
  printf '%s\\n' '${describeJson({ features: detectedLang === undefined ? features : [...features, "detect-text-lang"] })}'
  exit 0
fi
if [ "$1" = "transcribe" ]; then
${transcribeBody}
  exit 0
fi
${
  detectedLang === undefined
    ? ""
    : `if [ "$1" = "detect-lang" ] || [ "$1" = "detect-text-lang" ]; then
  cat > /dev/null
  printf '%s\\n' '{"code":"${detectedLang}","confidence":0.9}'
  exit 0
fi
`
}exit 2
`,
  );
  return path;
}

/**
 * An engine that, run as `command`, writes its pid to `pidFile` and never exits; another command exits 2. With `features` it
 * answers `describe` first. It runs on Bun because `$$` in an MSYS shell is not a Windows pid.
 */
export function writeHangingEngine(path: string, pidFile: string, command: string, features?: string[]): string {
  const describe = features && `if (Bun.argv[2] === "describe") {\n  console.log(${JSON.stringify(describeJson({ features }))});\n  process.exit(0);\n}\n`;
  writeExecutable(
    path,
    `#!${process.execPath}\n${describe ?? ""}if (Bun.argv[2] !== ${JSON.stringify(command)}) process.exit(2);\nawait Bun.write(${JSON.stringify(pidFile)}, String(process.pid));\nawait Bun.sleep(30_000);\n`,
  );
  return path;
}

/**
 * A stub engine that echoes the environment it was handed, for asserting what a spawned
 * child actually inherits (#874).
 *
 * Returns the argv pair rather than a path, because the interpreter is the binary and the
 * script is its argument.
 */
export function envEchoEngine(vars: string[]): { binPath: string; args: string[] } {
  const dir = tempDir("kesha-env-echo-");
  const script = join(dir, "echo-env.js");
  writeFileSync(script, `for (const v of ${JSON.stringify(vars)}) console.log(v + "=" + (process.env[v] ?? "UNSET"));\n`);
  return { binPath: process.execPath, args: [script] };
}

/** A fake engine that answers `say --list-voices` as well as `describe`, so a caller's voice inventory is assertable without a real engine. */
export function writeVoiceListingEngine(binDir: string, voices: string[], features: string[] = ["tts"]): string {
  mkdirSync(binDir, { recursive: true });
  const binPath = join(binDir, "kesha-engine");
  writeExecutable(
    binPath,
    `#!/bin/sh
if [ "$1" = "describe" ]; then
  printf '%s\\n' '${describeJson({ backend: "fake-coreml", profile: "darwin", features })}'
  exit 0
fi
if [ "$1" = "say" ] && [ "$2" = "--list-voices" ]; then
  printf '%s\\n' ${voices.map((v) => `'${v}'`).join(" ")}
  exit 0
fi
exit 2
`,
  );
  return binPath;
}

/** A stub whose `command` reads `--out` the way clap does: a separate value starting with `-` is refused as a flag, `--out=<v>` takes any value. It writes `RIFF` to the out path. */
export function writeOutParsingEngine(prefix: string, command: string, features: string[]): string {
  const path = join(tempDir(prefix), "kesha-engine");
  writeExecutable(
    path,
    `#!/bin/sh
if [ "$1" = "describe" ]; then
  printf '%s\\n' '${describeJson({ features })}'
  exit 0
fi
[ "$1" = "${command}" ] || exit 2
shift
while [ $# -gt 0 ]; do
  case "$1" in
    --out=*) out="\${1#--out=}" ;;
    --out)
      case "$2" in -*)
        printf '%s\\n' '{"kind":"error","code":"E_INVALID_ARG","message":"error: unexpected argument found"}' >&2
        exit 2 ;;
      esac
      out="$2"; shift ;;
  esac
  shift
done
${command === "record" ? "" : "cat > /dev/null"}
printf 'RIFF' > "$out"
`,
  );
  return path;
}
