// Data diffs (issue #31, decision 56). The data diff agent records each model it compared, with the
// engine's whole result, in one statement with its audit event. Verify and the evidence pack read the
// newest run's. Metric views (M3) are recorded in the same table, with asset kind `metric_view`, and
// come back apart from the models, as `measures`. Dashboards (M4), asset kind `dashboard`, come
// back as `dashboards`: each one's change list compared with main.
import type { DiffResult } from "@grain/core";
import type { DashboardDiff } from "@grain/core/dashboards";
import type { MetricViewDiff } from "@grain/core/metric-views";
import type { SqlClient } from "./runner.ts";

export interface DiffRun {
  agentRunId: number;
  /** Main's version, built at the same time, as catalog.schema. */
  baseTarget: string;
  /** The issue's version, as catalog.schema. */
  target: string;
  at: string;
  results: DiffResult[];
  /** Each metric view's comparison, measure by measure (M3). */
  measures: MetricViewDiff[];
  /** Each dashboard's change list compared with main (M4). */
  dashboards: DashboardDiff[];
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
    measures?: MetricViewDiff[];
    dashboards?: DashboardDiff[];
    /** What the event says, such as each model's one-line summary. */
    outcome: Record<string, unknown>;
  },
): Promise<number> {
  const rows = [...input.results, ...(input.measures ?? []), ...(input.dashboards ?? [])].map((r) => ({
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
        models: input.results.length,
        ...(input.measures?.length ? { metricViews: input.measures.length } : {}),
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
  asset_kind: string;
  result: DiffResult | MetricViewDiff | DashboardDiff | string;
}

/** The newest run's comparisons on an issue, in the order they ran, or null when none has run. */
export async function latestDiffRun(client: SqlClient, issueId: number): Promise<DiffRun | null> {
  const { rows } = await client.query<DiffRow>(
    `select agent_run_id, base_target, target, created_at, asset_kind, result from grain.data_diff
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
    results: rows.filter((r) => r.asset_kind === "model").map((r) => parsed<DiffResult>(r.result)),
    measures: rows.filter((r) => r.asset_kind === "metric_view").map((r) => parsed<MetricViewDiff>(r.result)),
    dashboards: rows.filter((r) => r.asset_kind === "dashboard").map((r) => parsed<DashboardDiff>(r.result)),
  };
}

const parsed = <T>(v: unknown): T => (typeof v === "string" ? (JSON.parse(v) as T) : (v as T));
