// Findings (issue #32): what a Verify gate found that should change. A gate's agent records all of
// its run's findings, possibly none, in one statement with a `findings.recorded` audit event; the fix
// agent applies them later, one at a time, and records what it did with each (`finding_fix`). Verify
// reads the newest successful run's findings.
import type { AssetKind } from "@grain/core";
import { latestRun } from "./agent-runs.ts";
import { evidenceRuns, type EvidenceRuns } from "./evidence.ts";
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

/** What the fix agent did with a finding (decision 62). */
export interface FindingHandled {
  outcome: "applied" | "skipped";
  /** The commit on the issue's branch, for an applied fix. */
  commitSha: string | null;
  detail: string;
  agentRunId: number;
}

export interface StoredFinding extends NewFinding {
  id: number;
  /** What the fix agent did with it, or null while it is open. */
  handled: FindingHandled | null;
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
  fix_outcome?: "applied" | "skipped" | null;
  fix_commit?: string | null;
  fix_detail?: string | null;
  fix_run?: string | number | null;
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
    `select f.*, x.outcome as fix_outcome, x.commit_sha as fix_commit, x.detail as fix_detail,
            x.agent_run_id as fix_run
     from grain.finding f left join grain.finding_fix x on x.finding_id = f.id
     where f.agent_run_id = $1 and f.gate = $2 order by f.path, f.line nulls first, f.id`,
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
      handled: r.fix_outcome
        ? {
            outcome: r.fix_outcome,
            commitSha: r.fix_commit ?? null,
            detail: r.fix_detail ?? "",
            agentRunId: Number(r.fix_run),
          }
        : null,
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

/** The agent that scans for sensitive data (M5 task 7, decision 91). */
export const SENSITIVE_AGENT = "sensitive-data";

/**
 * Why the sensitive data scan does not let the evidence through yet, or null when it does: its newest
 * run must come after the latest build and have found nothing.
 */
export async function sensitiveScanRefusal(client: SqlClient, issueId: number): Promise<string | null> {
  const build = await latestRun(client, issueId, "build");
  const scan = await latestFindings(client, issueId, SENSITIVE_AGENT, "sensitive_data");
  if (!scan || (build && scan.agentRunId < build.id))
    return "Scan for sensitive data: the evidence is written once the scan has run on the latest build.";
  const n = scan.findings.length;
  if (n === 0) return null;
  const columns = [...new Set(scan.findings.map((f) => `${f.assetName}.${f.quote.split(/\s/)[0]}`))];
  return `The sensitive data scan found ${n === 1 ? "a column that looks" : `${n} columns that look`} like personal data (${columns.slice(0, 3).join(", ")}${columns.length > 3 ? ", …" : ""}). Mark the model confidential or restricted, or leave the column out, then build and scan again.`;
}

/** The runs the evidence comes from once the sensitive data scan lets them through, or why not yet. */
export async function evidenceReady(
  client: SqlClient,
  issueId: number,
): Promise<{ ok: true; runs: EvidenceRuns } | { ok: false; reason: string }> {
  const ready = await evidenceRuns(client, issueId);
  if (!ready.ok) return ready;
  const refusal = await sensitiveScanRefusal(client, issueId);
  return refusal ? { ok: false, reason: refusal } : ready;
}

export interface OpenFinding extends StoredFinding {
  gate: FindingGate;
  agentRunId: number;
}

/**
 * The findings the fix agent has still to handle, in the order it handles them: by gate, in the
 * order Verify runs them, then by file and line. For each gate they come from its newest successful
 * check, and only when that check came after the latest build, which rewrites the files. A finding
 * the fix agent applied or skipped is not open; checking the gate again records new findings.
 */
export async function openFindings(client: SqlClient, issueId: number): Promise<OpenFinding[]> {
  const { rows } = await client.query<FindingRow & { gate: FindingGate; agent_run_id: string | number }>(
    `with build as (
       select coalesce(max(id), 0) as id from grain.agent_run where issue_id = $1 and agent = 'build'
     ), latest as (
       select distinct on (e.payload->>'gate') e.payload->>'gate' as gate, r.id
       from grain.event e join grain.agent_run r on r.id = e.agent_run_id
       where e.issue_id = $1 and e.type = 'findings.recorded' and r.status = 'succeeded'
       order by e.payload->>'gate', r.id desc
     )
     select f.* from grain.finding f
     join latest l on l.id = f.agent_run_id and l.gate = f.gate
     cross join build b
     where l.id > b.id
       and not exists (select 1 from grain.finding_fix x where x.finding_id = f.id)`,
    [issueId],
  );
  const order = (g: FindingGate) => FINDING_GATES.indexOf(g);
  return rows
    .map((r) => ({
      id: Number(r.id),
      gate: r.gate,
      agentRunId: Number(r.agent_run_id),
      assetKind: r.asset_kind,
      assetName: r.asset_name,
      path: r.path,
      line: r.line === null ? null : Number(r.line),
      rule: r.rule,
      quote: r.quote,
      message: r.message,
      fix: r.fix,
      handled: null,
    }))
    .toSorted(
      (a, b) =>
        order(a.gate) - order(b.gate) ||
        a.path.localeCompare(b.path) ||
        (a.line ?? 0) - (b.line ?? 0) ||
        a.id - b.id,
    );
}

export type FixOutcome = "applied" | "skipped";

/**
 * Record what the fix agent did with one finding, in one statement with its audit event
 * (`finding.fixed` or `finding.skipped`). A finding is handled once; a second record is refused.
 */
export async function recordFindingFix(
  client: SqlClient,
  input: {
    findingId: number;
    agentRunId: number;
    issueId: number;
    agent: string;
    outcome: FixOutcome;
    /** The commit on the issue's branch, for an applied fix. */
    commitSha: string | null;
    /** What changed, or why nothing did. */
    detail: string;
  },
): Promise<void> {
  if ((input.outcome === "applied") !== (input.commitSha !== null))
    throw new Error("An applied fix has a commit, and a skipped one has none.");
  const { rows } = await client.query<{ id: string | number }>(
    `with fix as (
       insert into grain.finding_fix (finding_id, agent_run_id, issue_id, outcome, commit_sha, detail)
       select f.id, $2, $3, $4, $5, $6 from grain.finding f
       where f.id = $1 and f.issue_id = $3
       on conflict (finding_id) do nothing
       returning id
     ), ev as (
       insert into grain.event (issue_id, agent_run_id, actor_type, actor, type, payload)
       select $3, $2, 'agent', $7, $8, $9::jsonb from fix
     )
     select id from fix`,
    [
      input.findingId,
      input.agentRunId,
      input.issueId,
      input.outcome,
      input.commitSha,
      clip(input.detail.trim() || input.outcome, 1000),
      input.agent,
      input.outcome === "applied" ? "finding.fixed" : "finding.skipped",
      JSON.stringify({ finding: input.findingId, commit: input.commitSha, detail: clip(input.detail, 1000) }),
    ],
  );
  if (rows.length === 0)
    throw new Error(`Finding ${input.findingId} is not on this issue or has already been handled.`);
}

/** Why the fix agent cannot start yet, or null when there is something to fix. */
export async function fixGateRefusal(client: SqlClient, issueId: number): Promise<string | null> {
  if ((await openFindings(client, issueId)).length > 0) return null;
  return "There is nothing to fix: no check since the latest build has findings left open. Check the standards first.";
}
