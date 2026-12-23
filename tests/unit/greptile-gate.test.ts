import { describe, expect, test } from "bun:test";
import { blockingFindings, failureReport, fetchReviewState, runGate, type GhApi, type ReviewComment } from "../../.github/scripts/greptile-gate";
import recorded from "../fixtures/greptile/review-comments.json";

const COMMENTS = recorded as ReviewComment[];
const UNANSWERED_P2 = 4111349883;
const UNANSWERED_P1 = 4055136594;
const ANSWERED_P1 = 4131549953;

const byId = (id: number) => {
  const comment = COMMENTS.find((c) => c.id === id);
  if (!comment) throw new Error(`fixture has no comment ${id}`);
  return comment;
};
const ids = (findings: ReviewComment[]) => findings.map((f) => f.id);
const replyTo = (root: number, login: string, id = 1): ReviewComment => ({
  id,
  in_reply_to_id: root,
  user: { login },
  html_url: `https://github.com/drakulavich/kesha-voice-kit/pull/1#discussion_r${id}`,
  body: "Fixed in abc123.",
});

describe("blockingFindings", () => {
  test("fails the recorded P1 and P2 roots that nobody answered", () => {
    expect(ids(blockingFindings(COMMENTS)).sort()).toEqual([UNANSWERED_P1, UNANSWERED_P2].sort());
  });

  test("a P1 with a reply passes", () => {
    expect(ids(blockingFindings([byId(ANSWERED_P1), ...COMMENTS.filter((c) => c.in_reply_to_id === ANSWERED_P1)]))).toEqual([]);
  });

  test("a resolved thread passes without a reply", () => {
    expect(ids(blockingFindings(COMMENTS, new Set([UNANSWERED_P2, UNANSWERED_P1])))).toEqual([]);
  });

  test("an unanswered P3 does not block", () => {
    const p2 = byId(UNANSWERED_P2);
    const p3 = { ...p2, body: p2.body.replace('alt="P2"', 'alt="P3"').replace("p2.svg", "p3.svg") };

    expect(ids(blockingFindings([p3]))).toEqual([]);
  });

  test("an unanswered finding whose priority markup is unrecognised blocks", () => {
    const p2 = byId(UNANSWERED_P2);
    const restyled = {
      ...p2,
      body: p2.body.replace(/<a href="#"><img [^>]*><\/a>/, '<span data-priority="P2"></span>'),
    };

    expect(ids(blockingFindings([restyled]))).toEqual([UNANSWERED_P2]);
    expect(failureReport([restyled])).toContain("unrecognised priority Test misses same-size replacements");
  });

  test("an answered finding with unrecognised priority markup passes", () => {
    const p1 = byId(ANSWERED_P1);
    const restyled = { ...p1, body: p1.body.replace(/<a href="#"><img [^>]*><\/a>/, "") };

    expect(ids(blockingFindings([restyled, ...COMMENTS.filter((c) => c.in_reply_to_id === ANSWERED_P1)]))).toEqual([]);
  });

  test("Greptile answering its own finding does not count as a reply", () => {
    expect(ids(blockingFindings([byId(UNANSWERED_P1), replyTo(UNANSWERED_P1, "greptile-apps[bot]")]))).toEqual([UNANSWERED_P1]);
  });

  test("a reply from a login that merely contains greptile answers the finding", () => {
    expect(ids(blockingFindings([byId(UNANSWERED_P1), replyTo(UNANSWERED_P1, "notgreptile")]))).toEqual([]);
  });

  test("a reply to another thread does not answer this one", () => {
    expect(ids(blockingFindings([byId(UNANSWERED_P1), replyTo(UNANSWERED_P2, "drakulavich")]))).toEqual([UNANSWERED_P1]);
  });

  test("a P1 badge in someone else's root comment is not a Greptile finding", () => {
    const quoted = { ...byId(UNANSWERED_P1), id: 7, user: { login: "drakulavich" } };

    expect(ids(blockingFindings([quoted]))).toEqual([]);
  });
});

describe("failureReport", () => {
  test("names each finding's priority, title and link", () => {
    const report = failureReport(blockingFindings(COMMENTS));

    expect(report).toContain(`P2 Test misses same-size replacement`);
    expect(report).toContain(byId(UNANSWERED_P2).html_url);
    expect(report).toContain(byId(UNANSWERED_P1).html_url);
  });
});

describe("fetchReviewState", () => {
  const thread = (root: number, isResolved: boolean) => ({ isResolved, comments: { nodes: [{ databaseId: root }] } });
  const threadsPage = (nodes: unknown[], endCursor: string | null) => ({
    data: {
      repository: {
        pullRequest: { reviewThreads: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes } },
      },
    },
  });
  let graphqlCalls = 0;
  const fakeGh: GhApi = async (args) => {
    if (args[0] !== "graphql") return [COMMENTS.slice(0, 4), COMMENTS.slice(4)];
    if (++graphqlCalls > 2) throw new Error("asked for a third GraphQL page of two");
    return args.includes("after=page-2") ? threadsPage([thread(UNANSWERED_P2, true)], null) : threadsPage([thread(UNANSWERED_P1, false)], "page-2");
  };

  test("reads every REST page and a resolved thread from the second GraphQL page", async () => {
    const { comments, resolved } = await fetchReviewState(fakeGh, "drakulavich/kesha-voice-kit", "1");

    expect(comments).toHaveLength(COMMENTS.length);
    expect(ids(blockingFindings(comments, resolved))).toEqual([UNANSWERED_P1]);
  });
});

describe("runGate (#1361)", () => {
  const REPO = "drakulavich/kesha-voice-kit";
  const SHA = "0123456789abcdef0123456789abcdef01234567";
  const NO_THREADS = { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } } };
  type Pr = { number: number; sha: string; comments: ReviewComment[] };

  /** Two pages of open PRs, the last PR alone on the second. */
  function fakeGh(prs: Pr[]) {
    const statuses: string[] = [];
    const gh: GhApi = async (args) => {
      if (args[0] === "graphql") return NO_THREADS;
      if (args[0] === `repos/${REPO}/statuses/${SHA}`) {
        const field = (k: string) => args.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1);
        statuses.push(`${field("context")} ${field("state")}`);
        return {};
      }
      const path = args.at(-1);
      if (path === `repos/${REPO}/pulls?state=open&per_page=100`) {
        const items = prs.map((p) => ({ number: p.number, head: { sha: p.sha } }));
        return [items.slice(0, -1), items.slice(-1)];
      }
      const pr = prs.find((p) => path === `repos/${REPO}/pulls/${p.number}/comments`);
      if (!pr) throw new Error(`HTTP 502 for ${path}`);
      return [pr.comments];
    };
    return { gh, statuses };
  }

  test("an unanswered finding sets the unanswered-findings status on the head commit to failure", async () => {
    const { gh, statuses } = fakeGh([{ number: 1, sha: SHA, comments: COMMENTS }]);
    expect(await runGate(gh, REPO, SHA)).toBe(1);
    expect(statuses.at(-1)).toBe("unanswered-findings failure");
  });

  test("once every finding is answered, the next run turns the same status from failure to success", async () => {
    const pr = { number: 1, sha: SHA, comments: COMMENTS };
    const { gh, statuses } = fakeGh([pr]);
    expect(await runGate(gh, REPO, SHA)).toBe(1);
    pr.comments = [...COMMENTS, replyTo(UNANSWERED_P1, "drakulavich", 1), replyTo(UNANSWERED_P2, "drakulavich", 2)];
    expect(await runGate(gh, REPO, SHA)).toBe(0);
    expect(statuses).toEqual(["unanswered-findings pending", "unanswered-findings failure", "unanswered-findings pending", "unanswered-findings success"]);
  });

  test("a clean PR does not pass the commit it shares with a PR that has an unanswered finding (#1875)", async () => {
    const { gh, statuses } = fakeGh([
      { number: 1, sha: SHA, comments: [] },
      { number: 2, sha: SHA, comments: COMMENTS },
    ]);
    expect(await runGate(gh, REPO, SHA)).toBe(1);
    expect(statuses.at(-1)).toBe("unanswered-findings failure");
  });

  test("another commit's findings do not count", async () => {
    const { gh, statuses } = fakeGh([
      { number: 1, sha: "f".repeat(40), comments: COMMENTS },
      { number: 2, sha: SHA, comments: [] },
    ]);
    expect(await runGate(gh, REPO, SHA)).toBe(0);
    expect(statuses.at(-1)).toBe("unanswered-findings success");
  });

  test("a commit no open PR has as its head never passes", async () => {
    const { gh, statuses } = fakeGh([{ number: 1, sha: "f".repeat(40), comments: [] }]);
    expect(await runGate(gh, REPO, SHA)).toBe(0);
    expect(statuses).toEqual(["unanswered-findings pending"]);
  });

  for (const unreadable of ["pulls?state=open&per_page=100", "pulls/1/comments"]) {
    test(`a run that cannot read ${unreadable} leaves the status pending, never an earlier success`, async () => {
      const { gh, statuses } = fakeGh([{ number: 1, sha: SHA, comments: [] }]);
      await runGate(gh, REPO, SHA);
      expect(statuses.at(-1)).toBe("unanswered-findings success");
      const failing: GhApi = async (args) => {
        if (args.at(-1) === `repos/${REPO}/${unreadable}`) throw new Error("HTTP 502 from api.github.com");
        return gh(args);
      };
      await expect(runGate(failing, REPO, SHA)).rejects.toThrow(/502/);
      expect(statuses.at(-1)).toBe("unanswered-findings pending");
    });
  }
});
