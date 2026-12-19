// The prod deployment of an issue's merged pull request (decision 69). Grain never deploys: the
// analytics repo's workflow does, as the deploy principal. Grain records what GitHub reports.
import type { SqlClient } from "./runner.ts";

export type DeploymentStatus = "waiting" | "running" | "succeeded" | "failed";

export interface Deployment {
  pullRequest: number;
  mergeCommit: string;
  mergedBy: string;
  mergedAt: string;
  status: DeploymentStatus;
  /** GitHub's conclusion for a finished run, such as success, failure or cancelled. */
  conclusion: string | null;
  url: string | null;
  updatedAt: string;
}

interface Row {
  pull_request: number;
  merge_commit: string;
  merged_by: string;
  merged_at: Date | string;
  status: DeploymentStatus;
  conclusion: string | null;
  url: string | null;
  updated_at: Date | string;
}
const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString();
const toDeployment = (r: Row): Deployment => ({
  pullRequest: Number(r.pull_request),
  mergeCommit: r.merge_commit,
  mergedBy: r.merged_by,
  mergedAt: iso(r.merged_at),
  status: r.status,
  conclusion: r.conclusion,
  url: r.url,
  updatedAt: iso(r.updated_at),
});

/**
 * Record what GitHub reports about a merge and its deploy, in one statement with the audit events:
 * `pull_request.merged` the first time the merge is seen, and `deploy.<status>` each time the
 * status changes. A finished deployment is not changed again.
 */
export async function recordDeployment(
  client: SqlClient,
  input: {
    issueId: number;
    pullRequest: number;
    mergeCommit: string;
    mergedBy: string;
    mergedAt: string;
    status: DeploymentStatus;
    conclusion: string | null;
    url: string | null;
  },
): Promise<Deployment> {
  const { rows } = await client.query<Row>(
    `with prev as (
       select status from grain.deployment where issue_id = $1 and merge_commit = $3
     ), d as (
       insert into grain.deployment (issue_id, pull_request, merge_commit, merged_by, merged_at, status, conclusion, url)
       values ($1, $2, $3, $4, $5, $6::text, $7, $8)
       on conflict (issue_id, merge_commit) do update
         set status = excluded.status, conclusion = excluded.conclusion, url = excluded.url, updated_at = now()
         where grain.deployment.status in ('waiting', 'running')
       returning *
     ), ev as (
       -- The merge before the deploy, so the audit log reads in order.
       insert into grain.event (issue_id, actor_type, actor, type, payload)
       select $1, 'system', v.actor, v.type, v.payload
       from (values
         (1, 'github', 'pull_request.merged', $9::jsonb, not exists (select 1 from prev)),
         (2, 'deploy workflow', 'deploy.' || $6::text, $10::jsonb,
          $6::text <> 'waiting' and exists (select 1 from d) and not exists (select 1 from prev where status = $6::text))
       ) as v (ord, actor, type, payload, wanted)
       where v.wanted
       order by v.ord
     )
     select * from d
     union all
     select * from grain.deployment where issue_id = $1 and merge_commit = $3 and not exists (select 1 from d)`,
    [
      input.issueId,
      input.pullRequest,
      input.mergeCommit,
      input.mergedBy,
      input.mergedAt,
      input.status,
      input.conclusion,
      input.url,
      JSON.stringify({
        pull_request: input.pullRequest,
        commit: input.mergeCommit,
        merged_by: input.mergedBy,
        merged_at: input.mergedAt,
      }),
      JSON.stringify({
        pull_request: input.pullRequest,
        commit: input.mergeCommit,
        conclusion: input.conclusion,
        url: input.url,
      }),
    ],
  );
  return toDeployment(rows[0]!);
}

/** The newest recorded deployment of an issue, or null. */
export async function issueDeployment(client: SqlClient, issueId: number): Promise<Deployment | null> {
  const { rows } = await client.query<Row>(
    "select * from grain.deployment where issue_id = $1 order by merged_at desc, id desc limit 1",
    [issueId],
  );
  return rows[0] ? toDeployment(rows[0]) : null;
}
