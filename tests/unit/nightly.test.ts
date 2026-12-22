import { describe, expect, test } from "bun:test";
import { parseRepoYaml } from "../helpers/repo";

type Job = { if?: string; needs?: unknown; concurrency?: { group?: string }; strategy?: { matrix?: unknown } };
const nightly = parseRepoYaml(".github/workflows/nightly.yml") as {
  on: { schedule: { cron: string }[]; workflow_dispatch: { inputs: { job: { options: string[] } } } };
  jobs: Record<string, Job>;
};
const crons = nightly.on.schedule.map((s) => s.cron);
// A job with `needs` runs only behind the job it follows, so it owns no cron or dispatch option.
const jobs = Object.entries(nightly.jobs).filter(([, job]) => !job.needs);

// A job whose cron the trigger list lacks never runs, and two jobs on one cron run together.
describe("nightly.yml", () => {
  // The whole condition, not a substring: `… || true` would otherwise pass while running on every cron.
  test("every job runs only on its own cron or its own dispatch, and every cron has exactly one job", () => {
    const owned = jobs.flatMap(([name, job]) => {
      const dispatch = `github.event_name == 'workflow_dispatch' && inputs.job == '${name}'`;
      const mine = crons.filter((cron) => job.if?.includes(`github.event.schedule == '${cron}'`));
      if (mine.length === 0) {
        expect([name, job.if]).toEqual([name, dispatch]);
        return [];
      }
      expect([name, mine.length]).toEqual([name, 1]);
      expect([name, job.if]).toEqual([name, `github.event.schedule == '${mine[0]}' || (${dispatch})`]);
      return mine;
    });
    expect([...owned].sort()).toEqual([...crons].sort());
  });

  test("the dispatch input offers exactly the jobs", () => {
    expect([...nightly.on.workflow_dispatch.inputs.job.options].sort()).toEqual(jobs.map(([name]) => name).sort());
  });

  // A group holds one running and one pending job, so matrix rows sharing one would evict each other.
  test("a matrix job's concurrency group is distinct for every row", () => {
    for (const [name, job] of jobs.filter(([, job]) => job.strategy?.matrix)) {
      const rows = (job.strategy!.matrix as { include: Record<string, string>[] }).include;
      const groups = rows.map((row) => String(job.concurrency?.group).replace(/\$\{\{\s*matrix\.(\w+)\s*\}\}/g, (_, key: string) => row[key] ?? ""));
      expect([name, new Set(groups).size]).toEqual([name, rows.length]);
    }
  });
});
