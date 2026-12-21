// Moving issues between stages (issue #15). The rules live in @grain/core; this applies them to
// what Lakebase holds and records the move in the audit log.
import {
  availableMoves,
  checkTransition,
  gatesClearedBySendingBack,
  isGateType,
  STAGES,
  type GateType,
  type Stage,
  type StageMove,
} from "@grain/core/issues";
import { getIssue, InputError, type Issue } from "./issues.ts";
import { requiredGates } from "./risk.ts";
import type { SqlClient } from "./runner.ts";

/** Gates whose newest decision is "approved". */
export async function approvedGates(client: SqlClient, issueId: number): Promise<Set<GateType>> {
  const { rows } = await client.query<{ gate_type: string; decision: string }>(
    `select distinct on (gate_type) gate_type, decision
     from grain.gate where issue_id = $1
     order by gate_type, id desc`,
    [issueId],
  );
  return new Set(
    rows
      .filter((r) => r.decision === "approved" && isGateType(r.gate_type))
      .map((r) => r.gate_type as GateType),
  );
}

export async function stageMoves(client: SqlClient, issue: Issue): Promise<StageMove[]> {
  return availableMoves({
    stage: issue.stage,
    riskTier: issue.riskTier,
    approvedGates: await approvedGates(client, issue.id),
    policyGates: await requiredGates(client, issue),
  });
}

export type MoveResult =
  | { state: "moved"; issue: Issue }
  | { state: "blocked"; issue: Issue; reasons: string[] }
  | { state: "conflict"; issue: Issue }
  | { state: "not_found" };

export async function moveIssue(
  client: SqlClient,
  actor: string,
  id: number,
  version: number,
  to: Stage,
): Promise<MoveResult> {
  if (!/^[^\s@]+@[^\s@]+$/.test(actor)) throw new Error("A signed-in workspace identity is required.");
  const issue = await getIssue(client, id);
  if (!issue) return { state: "not_found" };
  if (issue.version !== version) return { state: "conflict", issue };
  const approved = await approvedGates(client, id);
  const check = checkTransition(
    {
      stage: issue.stage,
      riskTier: issue.riskTier,
      approvedGates: approved,
      policyGates: await requiredGates(client, issue),
    },
    to,
  );
  if (!check.allowed) return { state: "blocked", issue, reasons: check.reasons };
  // Work sent back must be signed off and approved again (decision 32).
  const backward = STAGES.indexOf(to) < STAGES.indexOf(issue.stage);
  const cleared = backward ? gatesClearedBySendingBack(approved, to) : [];

  const { rows } = await client.query<{ id: string }>(
    `with i as (
       update grain.issue set stage = $4, version = version + 1, updated_at = now()
       where id = $1 and version = $2 and stage = $5
       returning id
     ), g as (
       insert into grain.gate (issue_id, gate_type, decision, actor_type, decided_by, reason)
       select i.id, gate_type, 'cleared', 'user', $3, 'Sent back to ' || $4::text
       from i, unnest($6::text[]) as gate_type
     ), ev as (
       insert into grain.event (issue_id, actor_type, actor, type, payload)
       select i.id, 'user', $3, 'issue.stage_changed',
              jsonb_build_object('from', $5::text, 'to', $4::text, 'cleared_gates', to_jsonb($6::text[]))
       from i
     )
     select id from i`,
    [id, version, actor, to, issue.stage, cleared],
  );
  const latest = await getIssue(client, id);
  if (!latest) return { state: "not_found" };
  return rows.length === 0 ? { state: "conflict", issue: latest } : { state: "moved", issue: latest };
}

/** Validate a move request: the version it was made against and the stage to move to. */
export function parseStageMove(body: unknown): { version: number; to: Stage } {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new InputError("body", "must be an object");
  const b = body as Record<string, unknown>;
  for (const key of Object.keys(b))
    if (key !== "version" && key !== "to") throw new InputError(key, "is not part of a move");
  if (typeof b.to !== "string" || !(STAGES as readonly string[]).includes(b.to)) {
    throw new InputError("to", `must be one of ${STAGES.join(", ")}`);
  }
  if (typeof b.version !== "number" || !Number.isSafeInteger(b.version) || b.version < 1) {
    throw new InputError("version", "is required: the version of the issue the move was made against");
  }
  return { version: b.version, to: b.to as Stage };
}
