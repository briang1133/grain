// Reading and clearing human gates (issues #20 and #21). grain.gate is append-only: a gate's
// state is its newest row, and every decision is kept.
import { isGateType, type Criterion, type GateType } from "@grain/core";
import type { SqlClient } from "./runner.ts";

export interface SignOff {
  /** The requirements as they were signed off. */
  requirements: Criterion[];
  decidedBy: string;
  decidedAt: string;
}

/** The most recent PRD sign-off, even if cleared since: the baseline that changes are measured against. */
export async function lastPrdSignOff(client: SqlClient, issueId: number): Promise<SignOff | null> {
  const { rows } = await client.query<{
    snapshot: { requirements?: Criterion[] } | null;
    decided_by: string;
    created_at: Date | string;
  }>(
    `select snapshot, decided_by, created_at from grain.gate
     where issue_id = $1 and gate_type = 'prd_signoff' and decision = 'approved'
     order by id desc limit 1`,
    [issueId],
  );
  const row = rows[0];
  if (!row || !Array.isArray(row.snapshot?.requirements)) return null;
  return {
    requirements: row.snapshot.requirements,
    decidedBy: row.decided_by,
    decidedAt: (row.created_at instanceof Date ? row.created_at : new Date(row.created_at)).toISOString(),
  };
}

/**
 * Clear approved gates because of something a person did, with the reason, in one statement that
 * also writes the audit event. Gates that are not approved are left alone. Returns those cleared.
 */
export async function clearGates(
  client: SqlClient,
  issueId: number,
  gates: readonly GateType[],
  actor: string,
  reason: string,
  detail: Record<string, unknown> = {},
): Promise<GateType[]> {
  if (gates.some((g) => !isGateType(g))) throw new Error("Unknown gate type.");
  const { rows } = await client.query<{ gate_type: string }>(
    `with current as (
       select distinct on (gate_type) gate_type, decision
       from grain.gate where issue_id = $1 and gate_type = any($2::text[])
       order by gate_type, id desc
     ), cleared as (
       insert into grain.gate (issue_id, gate_type, decision, actor_type, decided_by, reason)
       select $1, gate_type, 'cleared', 'user', $3, $4 from current where decision = 'approved'
       returning gate_type
     ), ev as (
       insert into grain.event (issue_id, actor_type, actor, type, payload)
       select $1, 'user', $3, 'gates.cleared',
              jsonb_build_object('gates', jsonb_agg(gate_type order by gate_type), 'reason', $4::text) || $5::jsonb
       from cleared having count(*) > 0
     )
     select gate_type from cleared order by gate_type`,
    [issueId, gates, actor, reason, JSON.stringify(detail)],
  );
  return rows.map((r) => r.gate_type as GateType);
}

export interface GateRecord {
  gate: GateType;
  decision: "approved" | "cleared";
  actorType: "user" | "system";
  decidedBy: string;
  reason: string;
  snapshot: Record<string, unknown> | null;
  at: string;
}

/** Every decision on an issue's gates, newest first. */
export async function gateHistory(client: SqlClient, issueId: number): Promise<GateRecord[]> {
  const { rows } = await client.query<{
    gate_type: GateType;
    decision: "approved" | "cleared";
    actor_type: "user" | "system";
    decided_by: string;
    reason: string;
    snapshot: Record<string, unknown> | null;
    created_at: Date | string;
  }>(
    "select gate_type, decision, actor_type, decided_by, reason, snapshot, created_at from grain.gate where issue_id = $1 order by id desc",
    [issueId],
  );
  return rows.map((r) => ({
    gate: r.gate_type,
    decision: r.decision,
    actorType: r.actor_type,
    decidedBy: r.decided_by,
    reason: r.reason,
    snapshot: r.snapshot,
    at: (r.created_at instanceof Date ? r.created_at : new Date(r.created_at)).toISOString(),
  }));
}

/**
 * Record a person's approval of a gate, with what they approved, and its audit event, in one
 * statement. Refuses (returns null) when the gate is already approved, unless `again`.
 */
export async function approveGate(
  client: SqlClient,
  issueId: number,
  gate: GateType,
  actor: string,
  reason: string,
  snapshot: Record<string, unknown>,
  /** Record a new approval over an existing one, for example a PRD signed off again after a change. */
  again = false,
): Promise<GateRecord | null> {
  if (!isGateType(gate)) throw new Error("Unknown gate type.");
  if (!/^[^\s@]+@[^\s@]+$/.test(actor)) throw new Error("A signed-in workspace identity is required.");
  const { rows } = await client.query<{ id: string }>(
    `with current as (
       select decision from grain.gate where issue_id = $1 and gate_type = $2 order by id desc limit 1
     ), g as (
       insert into grain.gate (issue_id, gate_type, decision, actor_type, decided_by, reason, snapshot)
       select $1, $2, 'approved', 'user', $3, $4, $5::jsonb
       where $6 or coalesce((select decision from current), 'none') <> 'approved'
       returning id
     ), ev as (
       insert into grain.event (issue_id, actor_type, actor, type, payload)
       select $1, 'user', $3, 'gate.approved', jsonb_build_object('gate', $2::text, 'reason', $4::text) || ($5::jsonb - 'requirements')
       from g
     )
     select id from g`,
    [issueId, gate, actor, reason, JSON.stringify(snapshot), again],
  );
  if (rows.length === 0) return null;
  return (await gateHistory(client, issueId))[0]!;
}
