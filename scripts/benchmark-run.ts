/** A child ended by a signal keeps a null exitCode. */
export const alive = (child: { exitCode: number | null; signalCode: string | null }) => child.exitCode === null && child.signalCode === null;

export async function run(command: string[], env: Record<string, string>, timeout: number) {
  const started = performance.now();
  const child = Bun.spawn(command, { env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe", detached: true });
  // The whole group: a grandchild left alive keeps the pipes open past the timeout.
  const timer = setTimeout(() => process.kill(-child.pid, "SIGKILL"), timeout);
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  clearTimeout(timer);
  const seconds = (performance.now() - started) / 1000;
  const maxRss = Number(/(\d+)\s+maximum resident set size/.exec(stderr)?.[1] ?? 0);
  return { code, stdout, stderr, seconds, maxRss };
}
