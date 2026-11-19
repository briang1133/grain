// Test results (issue #30). The test agent records every test it ran, with the requirement it names,
// in one statement with its audit event. Verify and the evidence pack read the newest run's results.
import type { AssetKind, TestResult } from "@grain/core";
import type { SqlClient } from "./runner.ts";

export interface StoredTestResult {
  assetKind: AssetKind;
  assetName: string;
  name: string;
  /** Empty when the test names no requirement. */
  requirementId: string;
  passed: boolean;
  failingRows: number | null;
  detail: string;
}

export interface TestRun {
  agentRunId: number;
  /** Where the tests ran, as catalog.schema. */
  target: string;
  at: string;
  results: StoredTestResult[];
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * Record one run's results and the audit event that says what they show. A run records its results
 * once; a second call for the same run is refused, so a run's rows are always one consistent set.
 */
export async function recordTestResults(
  client: SqlClient,
  input: {
    agentRunId: number;
    issueId: number;
    agent: string;
    target: string;
    results: TestResult[];
    /** What the event says, such as which tests failed and which requirements have none. */
    outcome: Record<string, unknown>;
  },
): Promise<number> {
  const rows = input.results.map((r) => ({
    asset_kind: r.asset.kind,
    asset_name: r.asset.name,
    test_name: clip(r.name, 255),
    requirement_id: r.requirementId,
    passed: r.passed,
    failing_rows: r.failingRows ?? null,
    detail: clip(r.detail ?? "", 4000),
  }));
  const { rows: written } = await client.query<{ n: string | number; fresh: string | number }>(
    `with fresh as (
       select 1 where not exists (select 1 from grain.test_result where agent_run_id = $1)
     ), ins as (
       insert into grain.test_result
         (agent_run_id, issue_id, target, asset_kind, asset_name, test_name, requirement_id, passed, failing_rows, detail)
       select $1, $2, $3, t.asset_kind, t.asset_name, t.test_name, t.requirement_id, t.passed, t.failing_rows, t.detail
       from fresh, jsonb_to_recordset($4::jsonb) as t(
         asset_kind text, asset_name text, test_name text, requirement_id text,
         passed boolean, failing_rows bigint, detail text)
       returning 1
     ), ev as (
       insert into grain.event (issue_id, agent_run_id, actor_type, actor, type, payload)
       select $2, $1, 'agent', $5, 'tests.recorded', $6::jsonb from fresh
     )
     select (select count(*) from ins) as n, (select count(*) from fresh) as fresh`,
    [
      input.agentRunId,
      input.issueId,
      input.target,
      JSON.stringify(rows),
      input.agent,
      JSON.stringify({ target: input.target, tests: rows.length, ...input.outcome }),
    ],
  );
  if (Number(written[0]?.fresh ?? 0) === 0)
    throw new Error(`Agent run ${input.agentRunId} has already recorded its test results.`);
  return Number(written[0]?.n ?? 0);
}

interface ResultRow {
  agent_run_id: string | number;
  target: string;
  created_at: Date | string;
  asset_kind: AssetKind;
  asset_name: string;
  test_name: string;
  requirement_id: string;
  passed: boolean;
  failing_rows: string | number | null;
  detail: string;
}

/** The newest run's results on an issue, in the order they ran, or null when no tests have run. */
export async function latestTestRun(client: SqlClient, issueId: number): Promise<TestRun | null> {
  const { rows } = await client.query<ResultRow>(
    `select * from grain.test_result
     where agent_run_id = (select max(agent_run_id) from grain.test_result where issue_id = $1)
     order by id`,
    [issueId],
  );
  const first = rows[0];
  if (!first) return null;
  return {
    agentRunId: Number(first.agent_run_id),
    target: first.target,
    at: (first.created_at instanceof Date ? first.created_at : new Date(first.created_at)).toISOString(),
    results: rows.map((r) => ({
      assetKind: r.asset_kind,
      assetName: r.asset_name,
      name: r.test_name,
      requirementId: r.requirement_id,
      passed: r.passed,
      failingRows: r.failing_rows === null ? null : Number(r.failing_rows),
      detail: r.detail,
    })),
  };
}
