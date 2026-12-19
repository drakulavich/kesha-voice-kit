// install-e2e.ts: `kesha install --tts ru` over a cache that holds Vosk files, then both sentences of #1759.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cache = mkdtempSync(join(tmpdir(), "kesha-e2e-"));
const env = { ...process.env, KESHA_CACHE_DIR: cache };
let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
  if (!ok) failed++;
}
function kesha(...args: string[]): { code: number; out: string; err: string } {
  const run = Bun.spawnSync(["bun", "bin/kesha.js", ...args], { env, stdout: "pipe", stderr: "pipe" });
  return { code: run.exitCode, out: run.stdout.toString(), err: Bun.stripANSI(run.stderr.toString()) };
}
function bytes(path: string): number {
  return statSync(path).isDirectory() ? readdirSync(path).reduce((sum, name) => sum + bytes(join(path, name)), 0) : statSync(path).size;
}
function say(name: string, text: string, ...flags: string[]): string {
  const out = join(cache, `${name}.ogg`);
  const run = kesha("say", ...flags, "--format", "ogg-opus", "--out", out, text);
  const size = existsSync(out) ? statSync(out).size : 0;
  console.log(`--- ${name}: exit ${run.code}, ${size} bytes\n${run.err.trim()}`);
  check(`${name} is spoken`, run.code === 0 && size > 2000);
  if (existsSync(out)) { mkdirSync("heard", { recursive: true }); copyFileSync(out, join("heard", `${name}.ogg`)); }
  return run.err;
}

const mac = process.platform === "darwin";
const vosk = join(cache, "models", "vosk-ru");
mkdirSync(join(vosk, "bert"), { recursive: true });
writeFileSync(join(vosk, "model.onnx"), Buffer.alloc(1_500_000));
writeFileSync(join(vosk, "bert", "model.onnx"), Buffer.alloc(1_500_000));

if (mac) check("without the model Russian is Milena", /Milena/.test(say("milena", "Привет", "--verbose")));
const before = kesha("say", "--voice", "ru-giga-m01", "Привет");
check("without the model the voice names the install command", before.code === 1 && before.err.includes("kesha install --tts ru"), before.err.trim());
console.log(kesha("install", "--plan", "--tts", "ru").out);
console.log(kesha("install", "--plan", "--tts", "ru", "--engine-version", "2.10.0").out.split("\n").filter((l) => l.includes(" RU")).join("\n"));

const started = Date.now();
const install = kesha("install", "--tts", "ru");
const lines = `${install.out}\n${install.err}`.split("\n");
console.log(lines.filter((l) => !/\d+%/.test(l)).join("\n"));
console.log(`install took ${Math.round((Date.now() - started) / 1000)} s`);
check("install exits 0", install.code === 0, `exit ${install.code}`);
const removed = lines.findIndex((l) => l.includes("Removed the old Russian voice, freed 3.0 MB."));
const first = lines.findIndex((l) => l.includes("gigaedge-ru"));
check("the removal comes before the first file of the voice", removed >= 0 && first > removed, `lines ${removed} and ${first}`);
check("models/vosk-ru is gone", !existsSync(vosk));
for (const dir of readdirSync(join(cache, "models"))) console.log(`size models/${dir}: ${bytes(join(cache, "models", dir))}`);
check("the voice is 279639309 bytes", bytes(join(cache, "models", "gigaedge-ru")) === 279_639_309);

const voices = kesha("say", "--list-voices");
const russian = voices.out.split("\n").filter((l) => l.startsWith("ru-"));
check("both voices are listed", russian.join() === "ru-giga-f01,ru-giga-m01", russian.join());
const a =
  "Встреча перенесена на 12 декабря в 15:30, в офисе ООО «Ромашка». Бюджет 250 тысяч рублей. Ссылка на документ: github.com/drakulavich/kesha-voice-kit. До связи!";
const b =
  "Код лежит на github.com/drakulavich/kesha-voice-kit, а обсуждение в Slack. Открой README.md и запусти npm install.";
for (const [name, text] of [["a", a], ["b", b]] as const) {
  const err = say(name, text, "--voice", "ru-giga-m01");
  const other = err.split("\n").filter((l) => l.trim() && !/^\W*(Synthesizing|Saved) /.test(l.trim()));
  check(`${name} has no other line on stderr`, other.length === 0, other.join(" | "));
}
check("with the model Russian is ru-giga-m01", /ru-giga-m01/.test(say("auto", "Привет", "--verbose")));
console.log(kesha("status", "--disk").out);
console.log(failed === 0 ? "all checks passed" : `${failed} checks failed`);
process.exit(failed === 0 ? 0 : 1);
