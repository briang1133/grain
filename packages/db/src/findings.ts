// Findings (issue #32): what a Verify gate found that should change. A gate's agent records all of
// its run's findings, possibly none, in one statement with a `findings.recorded` audit event; the fix
// agent applies them later. Verify reads the newest successful run's findings.
import type { AssetKind } from "@grain/core";
import { evidenceRuns } from "./evidence.ts";
import type { SqlClient } from "./runner.ts";

export const FINDING_GATES = [
  "tests",
  "data_diff",
  "cost",
  "standards",
  "sensitive_data",
  "coverage",
] as const;
export type FindingGate = (typeof FINDING_GATES)[number];

export interface NewFinding {
  assetKind: AssetKind;
  assetName: string;
  path: string;
  line: number | null;
  rule: string;
  quote: string;
  message: string;
  fix: string;
}

export interface StoredFinding extends NewFinding {
  id: number;
}

export interface FindingRun {
  agentRunId: number;
  gate: FindingGate;
  at: string;
  findings: StoredFinding[];
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * Record one run's findings and the audit event that says what the run checked. A run records its
 * findings once; a second call for the same run is refused, even when the first found nothing.
 */
export async function recordFindings(
  client: SqlClient,
  input: {
    agentRunId: number;
    issueId: number;
    agent: string;
    gate: FindingGate;
    findings: NewFinding[];
    /** What the event says, such as which files and rules were checked. */
    outcome: Record<string, unknown>;
  },
): Promise<number> {
  const rows = input.findings.map((f) => ({
    asset_kind: f.assetKind,
    asset_name: f.assetName,
    path: clip(f.path, 500),
    line: f.line,
    rule: clip(f.rule, 200),
    quote: clip(f.quote, 500),
    message: clip(f.message, 1000),
    fix: clip(f.fix, 1000),
  }));
  const { rows: written } = await client.query<{ n: string | number; fresh: string | number }>(
    `with fresh as (
       select 1 where not exists (
         select 1 from grain.event where agent_run_id = $1 and type = 'findings.recorded')
     ), ins as (
       insert into grain.finding
         (agent_run_id, issue_id, gate, asset_kind, asset_name, path, line, rule, quote, message, fix)
       select $1, $2, $3, f.asset_kind, f.asset_name, f.path, f.line, f.rule, f.quote, f.message, f.fix
       from fresh, jsonb_to_recordset($4::jsonb) as f(
         asset_kind text, asset_name text, path text, line integer, rule text,
         quote text, message text, fix text)
       returning 1
     ), ev as (
       insert into grain.event (issue_id, agent_run_id, actor_type, actor, type, payload)
       select $2, $1, 'agent', $5, 'findings.recorded', $6::jsonb from fresh
     )
     select (select count(*) from ins) as n, (select count(*) from fresh) as fresh`,
    [
      input.agentRunId,
      input.issueId,
      input.gate,
      JSON.stringify(rows),
      input.agent,
      JSON.stringify({ gate: input.gate, findings: rows.length, ...input.outcome }),
    ],
  );
  if (Number(written[0]?.fresh ?? 0) === 0)
    throw new Error(`Agent run ${input.agentRunId} has already recorded its findings.`);
  return Number(written[0]?.n ?? 0);
}

interface FindingRow {
  id: string | number;
  asset_kind: AssetKind;
  asset_name: string;
  path: string;
  line: number | null;
  rule: string;
  quote: string;
  message: string;
  fix: string;
}

/**
 * The findings of an agent's newest successful run on an issue, in file and line order, or null
 * when the agent has not succeeded on it. A run that found nothing has an empty list.
 */
export async function latestFindings(
  client: SqlClient,
  issueId: number,
  agent: string,
  gate: FindingGate,
): Promise<FindingRun | null> {
  const { rows: runs } = await client.query<{ id: string | number; finished_at: Date | string | null }>(
    `select id, finished_at from grain.agent_run
     where issue_id = $1 and agent = $2 and status = 'succeeded' order by id desc limit 1`,
    [issueId, agent],
  );
  const run = runs[0];
  if (!run) return null;
  const { rows } = await client.query<FindingRow>(
    "select * from grain.finding where agent_run_id = $1 and gate = $2 order by path, line nulls first, id",
    [run.id, gate],
  );
  const at = run.finished_at ?? new Date(0);
  return {
    agentRunId: Number(run.id),
    gate,
    at: (at instanceof Date ? at : new Date(at)).toISOString(),
    findings: rows.map((r) => ({
      id: Number(r.id),
      assetKind: r.asset_kind,
      assetName: r.asset_name,
      path: r.path,
      line: r.line === null ? null : Number(r.line),
      rule: r.rule,
      quote: r.quote,
      message: r.message,
      fix: r.fix,
    })),
  };
}

/**
 * Why the standards agent cannot start yet, or null when it can. Verify's gates run in order
 * (docs/product.md): standards come after the data diff, as the evidence does, so the code it reads
 * is the code that was built, tested and compared.
 */
export async function standardsGateRefusal(client: SqlClient, issueId: number): Promise<string | null> {
  const ready = await evidenceRuns(client, issueId, "the standards are checked");
  return ready.ok ? null : ready.reason;
}
