import { join } from "node:path";
import type { SetClip } from "./benchmark-sets";

export type Answer = { text: string } | { error: string };
export type Resident = { transcribe(path: string, timeoutMs: number): Promise<Answer>; alive(): boolean; stop(): Promise<void> };

export const timeoutMs = (clip: SetClip) => Math.ceil(Math.max(clip.seconds * 10, 120) * 1000);

/** A child ended by a signal keeps a null exitCode. */
export const alive = (child: { exitCode: number | null; signalCode: string | null }) => child.exitCode === null && child.signalCode === null;

/** The measured programs' own environment: a KESHA_* preference of the shell would change which model runs or how long it stays. */
export function cleanEnv(own: Record<string, string>): Record<string, string | undefined> {
  return { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("KESHA_"))), ...own };
}

/** kesha needs a second to end its Engine, which runs in a group of its own. */
const KILL_GRACE_MS = 2_000;

export async function run(command: string[], env: Record<string, string>, timeout: number) {
  const started = performance.now();
  const child = Bun.spawn(command, { env: cleanEnv(env), stdout: "pipe", stderr: "pipe", detached: true });
  // The whole group: a grandchild left alive keeps the pipes open past the timeout.
  const killGroup = (signal: "SIGTERM" | "SIGKILL") => {
    try {
      process.kill(-child.pid, signal);
    } catch {
      // Our own group refuses a signal only once it has ended: ESRCH, or EPERM while macOS still holds its zombies.
    }
  };
  let force: Timer | undefined;
  const timer = setTimeout(() => {
    killGroup("SIGTERM");
    force = setTimeout(killGroup, KILL_GRACE_MS, "SIGKILL");
  }, timeout);
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  clearTimeout(timer);
  clearTimeout(force);
  if (force) killGroup("SIGKILL");
  const seconds = (performance.now() - started) / 1000;
  const maxRss = Number(/(\d+)\s+maximum resident set size/.exec(stderr)?.[1] ?? 0);
  return { code, stdout, stderr, seconds, maxRss };
}

/** The command a script's first line runs it with. */
export const interpreter = (script: string) => /^#!(.+)/.exec(script)?.[1]!.trim().split(/\s+/);

/** The Engine and the models a KESHA_HOME holds; the Engine pins the weights of each model. */
export async function installed(home: string): Promise<string[]> {
  const cache = join(home, "cache");
  const bin = join(cache, "engine", "bin", "kesha-engine");
  const models = Bun.spawnSync([bin, "models", "--json"], { env: cleanEnv({ KESHA_CACHE_DIR: cache }), timeout: 30_000 });
  if (!models.success) throw new Error(`${bin} models --json failed (${models.signalCode ?? models.exitCode}): ${models.stderr.toString()}`);
  return [String(Bun.hash(await Bun.file(bin).bytes())), models.stdout.toString()];
}

/** A failed warm-up voids the run. */
async function warmed(start: () => Promise<Resident>, first: SetClip): Promise<Resident> {
  const resident = await start();
  try {
    const warmup = await resident.transcribe(first.path, timeoutMs(first));
    if ("error" in warmup) throw new Error(`warm-up failed on ${first.id}: ${warmup.error}`);
    return resident;
  } catch (error) {
    await resident.stop();
    throw error;
  }
}

export async function timeResident(start: () => Promise<Resident>, sample: SetClip[]) {
  const started = performance.now();
  let resident: Resident | undefined = await warmed(start, sample[0]!);
  const coldStart = (performance.now() - started) / 1000;
  const timings: { clip: SetClip; seconds: number; failed: boolean }[] = [];
  try {
    for (const clip of sample) {
      resident ??= await warmed(start, sample[0]!);
      const at = performance.now();
      const answer = await resident.transcribe(clip.path, timeoutMs(clip));
      timings.push({ clip, seconds: (performance.now() - at) / 1000, failed: "error" in answer });
      // A server that lives on after a failure may have lost its Engine, and the next clip would time a model load.
      if ("error" in answer || !resident.alive()) {
        await resident.stop();
        resident = undefined;
      }
    }
  } finally {
    await resident?.stop();
  }
  return { coldStart, timings };
}
