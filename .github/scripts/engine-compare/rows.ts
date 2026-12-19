import { Glob } from "bun";
import { join } from "node:path";

export type Row = { engine: string; set: string; id: string; ref: string; hyp: string; chunk?: number; start?: number; seconds: number; audioSeconds?: number; peakKb: number; ok: boolean; cpuModel: string; vnni: boolean; avx512: boolean };
export type Shard = { loads: { model: string; loadSeconds: number }[]; rows: Row[] };
export const readShards = (dir: string): Promise<Shard[]> => Promise.all([...new Glob("engine-*.json").scanSync(dir)].toSorted().map((f) => Bun.file(join(dir, f)).json()));
