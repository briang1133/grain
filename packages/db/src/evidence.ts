// The evidence pack's inputs and its pull request (issue #34). Evidence is ready when the latest
// build succeeded, the tests ran after it and passed with every signed-off requirement covered, and
// the data diff ran after the tests. A rebuild or a new test run makes what came after it stale.
import { latestRun, type AgentRun } from "./agent-runs.ts";
import { latestDiffRun } from "./data-diffs.ts";
import type { GateRecord } from "./gates.ts";
import { actorTypeOf } from "./actors.ts";
import type { SqlClient } from "./runner.ts";
import { testsGateRefusal } from "./test-results.ts";

export interface EvidenceRuns {
  build: AgentRun;
  test: AgentRun;
  diff: AgentRun;
}

/** The runs the evidence comes from, or why there is no evidence to publish yet. */
export async function evidenceRuns(
  client: SqlClient,
  issueId: number,
  /** What waits for these runs, as in "the evidence is written" or "the standards are checked". */
  next = "the evidence is written",
): Promise<{ ok: true; runs: EvidenceRuns } | { ok: false; reason: string }> {
  const build = await latestRun(client, issueId, "build");
  if (build?.status !== "succeeded")
    return { ok: false, reason: `Build with the agent first: ${next} once a build succeeds.` };
  const tests = await testsGateRefusal(client, issueId, next);
  if (tests) return { ok: false, reason: tests };
  const test = (await latestRun(client, issueId, "test"))!;
  if (test.id < build.id)
    return { ok: false, reason: "Run the tests again: the models were rebuilt after the last test run." };
  const diff = await latestRun(client, issueId, "data-diff");
  if (!diff) return { ok: false, reason: `Compare with main first: ${next} once the data diff has run.` };
  if (diff.status !== "succeeded")
    return {
      ok: false,
      reason: `The latest data diff ${diff.status === "failed" ? "failed" : `is ${diff.status}`}. Compare with main again.`,
    };
  if (diff.id < test.id)
    return { ok: false, reason: "Compare with main again: the tests ran again after the last data diff." };
  if ((await latestDiffRun(client, issueId))?.agentRunId !== diff.id)
    return { ok: false, reason: "The latest data diff recorded no results. Compare with main again." };
  return { ok: true, runs: { build, test, diff } };
}

/** The run ids an acceptance or a publish refers to, so later runs show the evidence changed. */
export const runIds = (runs: EvidenceRuns) => ({
  build: runs.build.id,
  test: runs.test.id,
  diff: runs.diff.id,
});

/** Whether an evidence acceptance names exactly these runs. jsonb reorders keys, so compare each id. */
export function acceptsRuns(
  record: GateRecord | null | undefined,
  runs: { build: number; test: number; diff: number },
): boolean {
  if (record?.decision !== "approved") return false;
  const accepted = (record.snapshot as { runs?: Record<string, unknown> } | null)?.runs;
  return Boolean(accepted) && (["build", "test", "diff"] as const).every((k) => accepted![k] === runs[k]);
}

export interface IssuePullRequest {
  number: number;
  url: string;
  head: string;
  base: string;
  openedBy: string;
  evidenceCommit: string;
  publishedBy: string;
  createdAt: string;
  updatedAt: string;
}

interface Row {
  number: number;
  url: string;
  head: string;
  base: string;
  opened_by: string;
  evidence_commit: string;
  published_by: string;
  created_at: Date | string;
  updated_at: Date | string;
}
const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString();

/**
 * Record that the evidence was published to a pull request, in one statement with its audit event.
 * Publishing to the same pull request again updates its row.
 */
export async function recordPublishedEvidence(
  client: SqlClient,
  input: {
    issueId: number;
    by: string;
    pullRequest: { number: number; url: string; head: string; base: string };
    opened: boolean;
    evidenceCommit: string;
    runs: { build: number; test: number; diff: number };
  },
): Promise<IssuePullRequest> {
  const { rows } = await client.query<Row>(
    `with pr as (
       insert into grain.pull_request (issue_id, number, url, head, base, opened_by, evidence_commit, published_by)
       values ($1, $2, $3, $4, $5, $6, $7, $6)
       on conflict (issue_id, number) do update
         set url = excluded.url, evidence_commit = excluded.evidence_commit,
             published_by = excluded.published_by, updated_at = now()
       returning *
     ), ev as (
       insert into grain.event (issue_id, actor_type, actor, type, payload)
       values ($1, $9, $6, 'evidence.published', $8::jsonb)
     )
     select * from pr`,
    [
      input.issueId,
      input.pullRequest.number,
      input.pullRequest.url,
      input.pullRequest.head,
      input.pullRequest.base,
      input.by,
      input.evidenceCommit,
      JSON.stringify({
        pull_request: input.pullRequest.number,
        url: input.pullRequest.url,
        opened: input.opened,
        commit: input.evidenceCommit,
        runs: input.runs,
      }),
      actorTypeOf(input.by),
    ],
  );
  return toPullRequest(rows[0]!);
}

const toPullRequest = (r: Row): IssuePullRequest => ({
  number: Number(r.number),
  url: r.url,
  head: r.head,
  base: r.base,
  openedBy: r.opened_by,
  evidenceCommit: r.evidence_commit,
  publishedBy: r.published_by,
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

/** The pull request most recently published for an issue, or null. */
export async function issuePullRequest(client: SqlClient, issueId: number): Promise<IssuePullRequest | null> {
  const { rows } = await client.query<Row>(
    "select * from grain.pull_request where issue_id = $1 order by updated_at desc, id desc limit 1",
    [issueId],
  );
  return rows[0] ? toPullRequest(rows[0]) : null;
}
