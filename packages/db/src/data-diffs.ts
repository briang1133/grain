// Data diffs (issue #31, decision 56). The data diff agent records each model it compared, with the
// engine's whole result, in one statement with its audit event. Verify and the evidence pack read the
// newest run's.
import type { DiffResult } from "@grain/core";
import type { SqlClient } from "./runner.ts";

export interface DiffRun {
  agentRunId: number;
  /** Main's version, built at the same time, as catalog.schema. */
  baseTarget: string;
  /** The issue's version, as catalog.schema. */
  target: string;
  at: string;
  results: DiffResult[];
}

/**
 * Record one run's comparisons and the audit event that sums them up. A run records once; a second
 * call for the same run is refused, so a run's rows are always one consistent set.
 */
export async function recordDiffResults(
  client: SqlClient,
  input: {
    agentRunId: number;
    issueId: number;
    agent: string;
    baseTarget: string;
    target: string;
    results: DiffResult[];
    /** What the event says, such as each model's one-line summary. */
    outcome: Record<string, unknown>;
  },
): Promise<number> {
  const rows = input.results.map((r) => ({
    asset_kind: r.asset.kind,
    asset_name: r.asset.name,
    status: r.status,
    result: r,
  }));
  const { rows: written } = await client.query<{ n: string | number; fresh: string | number }>(
    `with fresh as (
       select 1 where not exists (select 1 from grain.data_diff where agent_run_id = $1)
     ), ins as (
       insert into grain.data_diff (agent_run_id, issue_id, base_target, target, asset_kind, asset_name, status, result)
       select $1, $2, $3, $4, t.asset_kind, t.asset_name, t.status, t.result
       from fresh, jsonb_to_recordset($5::jsonb) as t(asset_kind text, asset_name text, status text, result jsonb)
       returning 1
     ), ev as (
       insert into grain.event (issue_id, agent_run_id, actor_type, actor, type, payload)
       select $2, $1, 'agent', $6, 'diff.recorded', $7::jsonb from fresh
     )
     select (select count(*) from ins) as n, (select count(*) from fresh) as fresh`,
    [
      input.agentRunId,
      input.issueId,
      input.baseTarget,
      input.target,
      JSON.stringify(rows),
      input.agent,
      JSON.stringify({
        base: input.baseTarget,
        target: input.target,
        models: rows.length,
        ...input.outcome,
      }),
    ],
  );
  if (Number(written[0]?.fresh ?? 0) === 0)
    throw new Error(`Agent run ${input.agentRunId} has already recorded its data diff.`);
  return Number(written[0]?.n ?? 0);
}

interface DiffRow {
  agent_run_id: string | number;
  base_target: string;
  target: string;
  created_at: Date | string;
  result: DiffResult | string;
}

/** The newest run's comparisons on an issue, in the order they ran, or null when none has run. */
export async function latestDiffRun(client: SqlClient, issueId: number): Promise<DiffRun | null> {
  const { rows } = await client.query<DiffRow>(
    `select agent_run_id, base_target, target, created_at, result from grain.data_diff
     where agent_run_id = (select max(agent_run_id) from grain.data_diff where issue_id = $1)
     order by id`,
    [issueId],
  );
  const first = rows[0];
  if (!first) return null;
  return {
    agentRunId: Number(first.agent_run_id),
    baseTarget: first.base_target,
    target: first.target,
    at: (first.created_at instanceof Date ? first.created_at : new Date(first.created_at)).toISOString(),
    results: rows.map((r) =>
      typeof r.result === "string" ? (JSON.parse(r.result) as DiffResult) : r.result,
    ),
  };
}
