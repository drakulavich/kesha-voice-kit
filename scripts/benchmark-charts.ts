#!/usr/bin/env bun
/** Draws the BENCHMARK.md charts from benchmark-results.json: bun scripts/benchmark-charts.ts */

const SYSTEMS = [
  { key: "kesha", name: "kesha: Parakeet", color: "#257de0" },
  { key: "kesha gigaam", name: "kesha: Parakeet + GigaAM", color: "#f47230" },
  { key: "mlx-whisper", name: "mlx-whisper", color: "#00b894" },
  { key: "openai-whisper", name: "openai-whisper", color: "#f2a600" },
];

const SETS = {
  "Spontaneous ru": "Russian, spontaneous",
  "Spontaneous en": "English, spontaneous",
  "FLEURS ru": "Russian, read aloud",
  "FLEURS en": "English, read aloud",
};

type Results = {
  accuracy: { set: string; system: string; wer: number }[];
  speed: { tables: { set: string; mode: string; rtf: Record<string, number> }[] };
};

const WIDTH = 720;
const LEFT = 160;
const PLOT = 490;
const BAR = 16;

const text = (x: number, y: number, body: string, attrs: string) => `<text x="${x}" y="${y}" ${attrs}>${body}</text>`;

function barChart(title: string, value: (set: string, system: string) => number, format: (v: number) => string) {
  const sets = Object.keys(SETS) as (keyof typeof SETS)[];
  const max = Math.max(...sets.flatMap((set) => SYSTEMS.map((s) => value(set, s.key))));
  const row = SYSTEMS.length * (BAR + 2) + 18;
  const height = 64 + sets.length * row;
  const body = sets.flatMap((set, i) => {
    const top = 66 + i * row;
    return [
      text(LEFT - 12, top + 40, SETS[set], 'font-size="13" text-anchor="end"'),
      ...SYSTEMS.flatMap((system, j) => {
        const v = value(set, system.key);
        const width = Number(((v / max) * PLOT).toFixed(1));
        const y = top + j * (BAR + 2);
        return [
          `<rect x="${LEFT}" y="${y}" width="${width}" height="${BAR}" rx="3" fill="${system.color}"/>`,
          text(Number((LEFT + width + 8).toFixed(1)), y + 12, format(v), 'font-size="12" fill="#666666"'),
        ];
      }),
    ];
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-label="${title}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" fill="#191919">`,
    `<rect width="${WIDTH}" height="${height}" rx="8" fill="#ffffff"/>`,
    text(16, 26, title, 'font-size="15" font-weight="600"'),
    ...SYSTEMS.flatMap((s, i) => {
      const x = [16, 170, 395, 540][i]!;
      return [`<rect x="${x}" y="40" width="12" height="12" rx="3" fill="${s.color}"/>`, text(x + 18, 50, s.name, 'font-size="12"')];
    }),
    ...body,
    "</svg>",
    "",
  ].join("\n");
}

const wer = (r: Results) =>
  barChart(
    "Word errors per 100 words (lower is better)",
    (set, system) => 100 * r.accuracy.find((a) => a.set === set && a.system === system)!.wer,
    (v) => v.toFixed(1),
  );

const speed = (mode: string, title: string) => (r: Results) =>
  barChart(
    title,
    (set, system) => 60 * r.speed.tables.find((t) => t.set === set && t.mode === mode)!.rtf[system]!,
    (v) => `${v.toFixed(1)} s`,
  );

export const CHARTS = {
  "docs/assets/benchmark-wer.svg": wer,
  "docs/assets/benchmark-speed-fresh.svg": speed("fresh", "Seconds per minute of audio, one command per file (lower is faster)"),
  "docs/assets/benchmark-speed-loaded.svg": speed("resident", "Seconds per minute of audio, model already loaded (lower is faster)"),
};

if (import.meta.main) {
  const results = (await Bun.file("benchmark-results.json").json()) as Results;
  for (const [path, draw] of Object.entries(CHARTS)) await Bun.write(path, draw(results));
}
