// items.ts <dir> <set>: <dir>/<set>.jsonl with one line per file to transcribe.
import { join } from "node:path";
const [dir = "", set = ""] = process.argv.slice(2);
const rows = async (lang: string, split: string) =>
  (await Bun.file(join(dir, lang, `${split}.tsv`)).text()).trim().split("\n").map((l) => l.split("\t")).map((c) => ({ id: c[1]!, ref: c[2]!, split, audioSeconds: Number(c[5]) / 16000, path: join(dir, lang, split, c[1]!) }));
let items: object[];
if (set === "joined-ru") {
  // The clips and the 0.3 s between them are those of the first study.
  const clips = (await rows("ru_ru", "test")).toSorted((a, b) => (a.id < b.id ? -1 : 1));
  const parts: Uint8Array[] = [];
  const refs: object[] = [];
  let bytes = 0;
  for (const clip of clips) {
    if (bytes >= 900 * 32000) break;
    const raw = Bun.spawnSync(["ffmpeg", "-v", "error", "-i", clip.path, "-f", "s16le", "-ac", "1", "-ar", "16000", "-"]);
    if (raw.exitCode !== 0 || raw.stdout.length === 0) throw new Error(`${clip.path}: ${raw.stderr}`);
    refs.push({ start: bytes / 32000, text: clip.ref, status: "final", seg_id: refs.length, chunk: 0 });
    parts.push(raw.stdout, new Uint8Array(9600));
    bytes += raw.stdout.length + 9600;
  }
  await Bun.write(join(dir, "joined.raw"), Buffer.concat(parts));
  const made = Bun.spawnSync(["ffmpeg", "-v", "error", "-y", "-f", "s16le", "-ac", "1", "-ar", "16000", "-i", join(dir, "joined.raw"), join(dir, "joined-ru.wav")]);
  if (made.exitCode !== 0) throw new Error(made.stderr.toString());
  await Bun.write("out/joined-ru.ref.jsonl", refs.map((r) => `${JSON.stringify(r)}\n`).join(""));
  items = [{ id: set, path: join(dir, "joined-ru.wav") }];
} else if (set.includes("-")) items = [{ id: set, path: join(dir, `${set}.wav`) }];
// The test split whole, and the long clips of dev, since test has few of them.
else items = [...(await rows(set, "test")), ...(await rows(set, "dev")).filter((r) => r.audioSeconds >= 20)];
await Bun.write(join(dir, `${set}.jsonl`), items.map((i) => `${JSON.stringify(i)}\n`).join(""));
await Bun.write(`out/${set}.items.jsonl`, items.map((i) => `${JSON.stringify(i)}\n`).join(""));
console.log(set, items.length, "files");
