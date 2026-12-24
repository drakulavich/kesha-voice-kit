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
