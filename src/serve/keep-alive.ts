import { KeshaError } from "../engine/events";

export const DEFAULT_KEEP_ALIVE = "5m";
const UNIT_MS: Record<string, number> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 };
/** A longer `setTimeout` fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

function parseKeepAlive(raw: string, source: string): number {
  const text = raw.trim();
  const negative = text.startsWith("-");
  const body = negative ? text.slice(1) : text;
  let ms: number | undefined;
  if (/^\d+(\.\d+)?$/.test(body)) ms = Number(body) * 1_000;
  else if (/^(\d+(\.\d+)?(ms|s|m|h))+$/.test(body)) {
    ms = 0;
    for (const [, n, unit] of body.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g)) ms += Number(n) * UNIT_MS[unit!]!;
  }
  if (ms === undefined) {
    throw new KeshaError("E_INVALID_ARG", `${source} ${raw} is not a duration: use 30s, 5m, 1h, a number of seconds, 0 or -1`);
  }
  if (negative && ms > 0) return Infinity;
  if (ms > MAX_TIMER_MS) throw new KeshaError("E_INVALID_ARG", `${source} ${raw} is over 24 days: use -1 to keep the models`);
  return ms;
}

export function resolveKeepAlive(flag: string | undefined, env: Record<string, string | undefined> = process.env): number {
  if (flag !== undefined) return parseKeepAlive(flag, "--keep-alive");
  const fromEnv = env.KESHA_KEEP_ALIVE;
  if (fromEnv !== undefined && fromEnv !== "") return parseKeepAlive(fromEnv, "KESHA_KEEP_ALIVE");
  return parseKeepAlive(DEFAULT_KEEP_ALIVE, "--keep-alive");
}
