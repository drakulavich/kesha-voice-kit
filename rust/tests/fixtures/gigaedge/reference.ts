#!/usr/bin/env bun
// Writes reference.jsonl: a line on the program, then what it makes of each case with zero noise. The audio goes to <wav-dir>.
// usage: bun reference.ts <audiocpp_cli> <gigaedge-tts-f32.gguf> <directory with yo.dict and morph.dict> <wav-dir>
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const VOICES = { female: "voice_1", male: "voice_2" };

const TEXTS: Record<string, string> = {
  "issue-1759-a":
    "Встреча перенесена на 12 декабря в 15:30, в офисе ООО «Ромашка». Бюджет 250 тысяч рублей. Ссылка на документ: github.com/drakulavich/kesha-voice-kit. До связи!",
  "issue-1759-b": "Код лежит на github.com/drakulavich/kesha-voice-kit, а обсуждение в Slack. Открой README.md и запусти npm install.",
  "link-and-command": "Код лежит на github.com/drakulavich/kesha-voice-kit. Запусти npm install.",
  ministry: "Звонили из МВД",
  capitals: "ДА ЧТО ВЫ",
  phone: "+7 999 123-45-67",
  "moved-stress": "Открой гитх+аб",
  acronyms: "ФСБ и ВОЗ",
  hello: "Привет мир",
  kesha: "Привет, это Кеша",
  build: "Сборка прошла успешно",
  "google-docs": "Ссылка на документ: docs.google.com/document/d/abc, пароль в 1Password.",
  ukrainian: "Привіт, як справи у вас сьогодні?",
  "english-product": "Установи Kesha Voice Kit сегодня",
  "mostly-latin": "Install Kesha Voice Kit today",
  // Not in the spec: the question rules and a pause of the pause model between two words.
  question: "Кто придёт завтра, ты или Маша?",
  pause: "Команда проекта закончила работу над новой версией программы и отправила отчёт заказчику",
};

const CASES = [
  ...Object.keys(TEXTS).flatMap((id) => [
    { id, voice: "male", speed: 1 },
    { id, voice: "female", speed: 1 },
  ]),
  { id: "issue-1759-b", voice: "male", speed: 0.5 },
  { id: "issue-1759-b", voice: "male", speed: 2 },
  { id: "issue-1759-b", voice: "female", speed: 1.25 },
] as { id: string; voice: keyof typeof VOICES; speed: number }[];

const [cli, model, textData, wavDir] = process.argv.slice(2);
if (!wavDir) throw new Error("usage: reference.ts <audiocpp_cli> <gguf> <text data directory> <wav-dir>");
mkdirSync(wavDir, { recursive: true });

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

function run(args: string[]): string {
  const result = Bun.spawnSync([cli, ...args]);
  const output = result.stdout.toString() + result.stderr.toString();
  if (result.exitCode !== 0) throw new Error(output);
  return output;
}

/// The number of samples and the RMS level of every 100 ms.
function measure(path: string): { samples: number; levels: number[] } {
  const wav = readFileSync(path);
  const format = [22, 34].map((at) => wav.readUInt16LE(at));
  if (String(format) !== "1,16" || wav.readUInt32LE(24) !== 24_000) throw new Error(`${path} is not 16-bit mono at 24 kHz`);
  const data = wav.indexOf("data", 12, "latin1");
  const samples = wav.readUInt32LE(data + 4) / 2;
  const audio = Array.from({ length: samples }, (_, i) => wav.readInt16LE(data + 8 + 2 * i) / 32768);
  const levels: number[] = [];
  for (let at = 0; at < samples; at += 2400) {
    const part = audio.slice(at, at + 2400);
    levels.push(Number(Math.sqrt(part.reduce((sum, x) => sum + x * x, 0) / part.length).toFixed(4)));
  }
  return { samples, levels };
}

const cases = CASES.map(({ id, voice, speed }) => {
  const wav = join(wavDir, `${id}-${voice}-${speed}.wav`);
  const options = { voice_id: VOICES[voice], speed, noise_scale: 0, noise_scale_w: 0 };
  const log = run([
    ..."--task tts --family gigaedge_tts --backend cpu --threads 2 --log".split(" "),
    ...["--model", model, "--text", TEXTS[id], "--out", wav],
    ...["--session-option", `gigaedge_tts.text_data_path=${textData}`],
    ...Object.entries(options).flatMap(([key, value]) => ["--request-option", `${key}=${value}`]),
  ]);
  for (const line of log.matchAll(/gigaedge_tts\.(homograph .*)/g)) console.log(`${id}: ${line[1]}`);
  const stage = (name: string) => [...log.matchAll(new RegExp(`gigaedge_tts\\.${name} (.*)`, "g"))].map((m) => m[1]);
  const [normalized, stressed, marked] = ["normalized", "stressed", "marked"].map(stage);
  return {
    id,
    text: TEXTS[id],
    voice,
    speed,
    sentences: normalized.map((text, i) => ({ normalized: text, stressed: stressed[i], marked: marked[i] })),
    ...measure(wav),
  };
});

const header = {
  program: { version: run(["--version"]).trim().split("\n"), sha256: sha256(cli) },
  model_sha256: sha256(model),
  settings: "--backend cpu --threads 2, noise_scale=0, noise_scale_w=0, gigaedge_tts.text_data_path set",
};
writeFileSync(join(import.meta.dir, "reference.jsonl"), [header, ...cases].map((line) => `${JSON.stringify(line)}\n`).join(""));
