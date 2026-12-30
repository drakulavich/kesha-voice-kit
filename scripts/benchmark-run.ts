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

export async function run(command: string[], env: Record<string, string>, timeout: number) {
  const started = performance.now();
  const child = Bun.spawn(command, { env: cleanEnv(env), stdout: "pipe", stderr: "pipe", detached: true });
  // The whole group: a grandchild left alive keeps the pipes open past the timeout.
  const timer = setTimeout(() => process.kill(-child.pid, "SIGKILL"), timeout);
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  clearTimeout(timer);
  const seconds = (performance.now() - started) / 1000;
  const maxRss = Number(/(\d+)\s+maximum resident set size/.exec(stderr)?.[1] ?? 0);
  return { code, stdout, stderr, seconds, maxRss };
}

/** What a script's first line runs it with. */
export const interpreter = (script: string) => /^#!(.+)$/m.exec(script.split("\n")[0]!)?.[1];

/** A dead process is restarted and warmed up again, uncounted; a failed warm-up voids the run. */
async function warmed(start: () => Promise<Resident>, first: SetClip): Promise<Resident> {
  const resident = await start();
  const warmup = await resident.transcribe(first.path, timeoutMs(first));
  if ("error" in warmup) throw new Error(`warm-up failed on ${first.id}: ${warmup.error}`);
  return resident;
}

export async function timeResident(start: () => Promise<Resident>, sample: SetClip[]) {
  const started = performance.now();
  let resident = await warmed(start, sample[0]!);
  const coldStart = (performance.now() - started) / 1000;
  const timings: { clip: SetClip; seconds: number; failed: boolean }[] = [];
  for (const clip of sample) {
    const at = performance.now();
    const answer = await resident.transcribe(clip.path, timeoutMs(clip));
    timings.push({ clip, seconds: (performance.now() - at) / 1000, failed: "error" in answer });
    if (!resident.alive()) resident = await warmed(start, sample[0]!);
  }
  await resident.stop();
  return { coldStart, timings };
}
