import { readFileSync } from "node:fs";
import { join } from "node:path";

export type SetClip = { id: string; path: string; reference: string; seconds: number; speaker?: string };

const rows = (path: string) =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => line.replace(/\r$/, "").split("\t"));

const byFileName = (a: SetClip, b: SetClip) => (a.id < b.id ? -1 : 1);

export function fleursClips(tsvDir: string, audioDir: string): SetClip[] {
  return rows(join(tsvDir, "test.tsv"))
    .map(([, file, reference, , , samples]) => ({ id: file!, path: join(audioDir, file!), reference: reference!, seconds: Number(samples) / 16000 }))
    .sort(byFileName);
}

export function spsClips(dir: string, lang: string, split: "test" | "dev"): SetClip[] {
  const [header, ...body] = rows(join(dir, `ss-corpus-${lang}.tsv`));
  const column = (name: string) => {
    const index = header!.indexOf(name);
    if (index < 0) throw new Error(`ss-corpus-${lang}.tsv has no ${name} column`);
    return index;
  };
  const [speaker, file, duration, text, splitColumn] = ["client_id", "audio_file", "duration_ms", "transcription", "split"].map(column);
  return body
    .filter((row) => row[splitColumn!] === split)
    .map((row) => ({
      id: row[file!]!,
      path: join(dir, "audios", row[file!]!),
      reference: row[text!]!,
      seconds: Number(row[duration!]) / 1000,
      speaker: row[speaker!]!,
    }))
    .sort(byFileName);
}

export const speedSample = <T>(clips: T[], size: number): T[] => clips.slice(0, size);
