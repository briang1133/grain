// Agent runs (issue #24). The app requests a run and starts its job; the worker, running as the
// app's service principal in that job, reports start, progress and the result. Each step changes
// grain.agent_run and writes its audit event in one statement.
import { AGENT_NAME } from "@grain/core";
import { actorTypeOf } from "./actors.ts";
import type { SqlClient } from "./runner.ts";

export const RUN_STATUSES = ["requested", "queued", "running", "succeeded", "failed", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const ACTIVE_STATUSES: readonly RunStatus[] = ["requested", "queued", "running"];

export interface AgentRun {
  id: number;
  issueId: number;
  agent: string;
  status: RunStatus;
  jobRunId: number | null;
  requestedBy: string;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  summary: string;
  error: string | null;
  heartbeatAt: string | null;
}

interface RunRow {
  id: string | number;
  issue_id: string | number;
  agent: string;
  status: RunStatus;
  job_run_id: string | number | null;
  requested_by: string;
  requested_at: Date | string;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  summary: string;
  error: string | null;
  heartbeat_at: Date | string | null;
}

const iso = (v: Date | string | null) =>
  v === null ? null : (v instanceof Date ? v : new Date(v)).toISOString();

const toRun = (r: RunRow): AgentRun => ({
  id: Number(r.id),
  issueId: Number(r.issue_id),
  agent: r.agent,
  status: r.status,
  jobRunId: r.job_run_id === null ? null : Number(r.job_run_id),
  requestedBy: r.requested_by,
  requestedAt: iso(r.requested_at)!,
  startedAt: iso(r.started_at),
  finishedAt: iso(r.finished_at),
  summary: r.summary,
  error: r.error,
  heartbeatAt: iso(r.heartbeat_at),
});

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * A step that changes a run, guarded by the statuses it may come from, with its audit event.
 * Returns the run, or null when the run was not in an allowed status (nothing is written then).
 */
async function step(
  client: SqlClient,
  runId: number,
  from: readonly RunStatus[],
  set: string,
  params: unknown[],
  event: {
    actorType: "user" | "agent" | "system";
    actor: string;
    type: string;
    payload: Record<string, unknown>;
  },
): Promise<AgentRun | null> {
  const base = [runId, from, event.actorType, event.actor, event.type, JSON.stringify(event.payload)];
  const { rows } = await client.query<RunRow>(
    `with r as (
       update grain.agent_run set ${set}
       where id = $1 and status = any($2::text[])
       returning *
     ), ev as (
       insert into grain.event (issue_id, agent_run_id, actor_type, actor, type, payload)
       select r.issue_id, r.id, $3, $4, $5, $6::jsonb || jsonb_build_object('agent', r.agent) from r
     )
     select * from r`,
    [...base, ...params],
  );
  return rows[0] ? toRun(rows[0]) : null;
}

/** A person asks for an agent to run on an issue. */
export async function requestRun(
  client: SqlClient,
  input: { issueId: number; agent: string; requestedBy: string },
): Promise<AgentRun> {
  if (!AGENT_NAME.test(input.agent)) throw new Error(`"${input.agent}" is not an agent name.`);
  const { rows } = await client.query<RunRow>(
    `with r as (
       insert into grain.agent_run (issue_id, agent, requested_by) values ($1, $2, $3) returning *
     ), ev as (
       insert into grain.event (issue_id, agent_run_id, actor_type, actor, type, payload)
       select r.issue_id, r.id, $4, $3, 'agent.run_requested', jsonb_build_object('agent', r.agent) from r
     )
     select * from r`,
    [input.issueId, input.agent, input.requestedBy, actorTypeOf(input.requestedBy)],
  );
  return toRun(rows[0]!);
}

/** The app started the run's job. */
export const runQueued = (client: SqlClient, runId: number, jobRunId: number) =>
  step(client, runId, ["requested"], "status = 'queued', job_run_id = $7", [jobRunId], {
    actorType: "system",
    actor: "grain",
    type: "agent.run_queued",
    payload: { job_run_id: jobRunId },
  });

/** The worker began. */
export const runStarted = (client: SqlClient, runId: number, agent: string) =>
  step(
    client,
    runId,
    ["requested", "queued"],
    "status = 'running', started_at = now(), heartbeat_at = now()",
    [],
    {
      actorType: "agent",
      actor: agent,
      type: "agent.run_started",
      payload: {},
    },
  );

/** A step of progress, shown on the board while the run is active. */
export async function runProgress(
  client: SqlClient,
  runId: number,
  agent: string,
  message: string,
  detail: Record<string, unknown> = {},
): Promise<AgentRun | null> {
  const text = clip(message.trim(), 500);
  return step(client, runId, ["running"], "summary = $7, heartbeat_at = now()", [text], {
    actorType: "agent",
    actor: agent,
    type: "agent.progress",
    payload: { message: text, ...detail },
  });
}

/** The run ended. */
export async function runFinished(
  client: SqlClient,
  runId: number,
  agent: string,
  outcome: { ok: true; summary: string } | { ok: false; error: string },
): Promise<AgentRun | null> {
  return outcome.ok
    ? step(
        client,
        runId,
        ["running"],
        "status = 'succeeded', finished_at = now(), summary = $7, heartbeat_at = now()",
        [clip(outcome.summary, 500)],
        {
          actorType: "agent",
          actor: agent,
          type: "agent.run_succeeded",
          payload: { summary: clip(outcome.summary, 500) },
        },
      )
    : step(
        client,
        runId,
        ACTIVE_STATUSES,
        "status = 'failed', finished_at = now(), error = $7",
        [clip(outcome.error, 4000)],
        {
          actorType: "agent",
          actor: agent,
          type: "agent.run_failed",
          payload: { error: clip(outcome.error, 4000) },
        },
      );
}

/** The app found the run's job gone or failed without the worker reporting it. */
export const runLost = (client: SqlClient, runId: number, reason: string) =>
  step(
    client,
    runId,
    ACTIVE_STATUSES,
    "status = 'failed', finished_at = now(), error = $7",
    [clip(reason, 4000)],
    {
      actorType: "system",
      actor: "grain",
      type: "agent.run_failed",
      payload: { error: clip(reason, 4000) },
    },
  );

export async function getRun(client: SqlClient, runId: number): Promise<AgentRun | null> {
  const { rows } = await client.query<RunRow>("select * from grain.agent_run where id = $1", [runId]);
  return rows[0] ? toRun(rows[0]) : null;
}

export async function listRuns(client: SqlClient, issueId: number, limit = 20): Promise<AgentRun[]> {
  const { rows } = await client.query<RunRow>(
    "select * from grain.agent_run where issue_id = $1 order by id desc limit $2",
    [issueId, Math.min(Math.max(limit, 1), 100)],
  );
  return rows.map(toRun);
}

/** The newest run of one agent on an issue, whatever its status, or null when it has never run. */
export async function latestRun(client: SqlClient, issueId: number, agent: string): Promise<AgentRun | null> {
  const { rows } = await client.query<RunRow>(
    "select * from grain.agent_run where issue_id = $1 and agent = $2 order by id desc limit 1",
    [issueId, agent],
  );
  return rows[0] ? toRun(rows[0]) : null;
}

/** The newest active run of each issue that has one: what the board shows as "agent working". */
export async function activeRuns(client: SqlClient): Promise<Map<number, AgentRun>> {
  const { rows } = await client.query<RunRow>(
    `select distinct on (issue_id) * from grain.agent_run
     where status in ('requested', 'queued', 'running')
     order by issue_id, id desc`,
  );
  return new Map(rows.map((r) => [Number(r.issue_id), toRun(r)]));
}

/** Every active run, oldest first: what the app checks against the workspace for lost runs. */
export async function listActiveRuns(client: SqlClient): Promise<AgentRun[]> {
  const { rows } = await client.query<RunRow>(
    "select * from grain.agent_run where status in ('requested', 'queued', 'running') order by id",
  );
  return rows.map(toRun);
}
