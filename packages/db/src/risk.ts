// Risk scores (M5 task 3). grain.risk_score is append-only: an issue's tier is its newest score.
import { DEFAULT_POLICY_GATES, type PolicyGate, type RiskTier } from "@grain/core";
import type { SqlClient } from "./runner.ts";

export type RiskTrigger = "trd_committed" | "built" | "asked";

/** The policy file a score was computed with. */
export interface PolicyVersion {
  path: string;
  /** The file's blob sha on the default branch; null when there was no file. */
  sha: string | null;
  state: "valid" | "not_found" | "invalid";
}

export interface RiskScoreInput {
  issueId: number;
  tier: RiskTier;
  gates: readonly PolicyGate[];
  reasons: readonly string[];
  facts: Record<string, unknown>;
  policy: PolicyVersion;
  trigger: RiskTrigger;
  actorType: "user" | "agent" | "system";
  scoredBy: string;
}

export interface RiskScoreRecord extends Omit<RiskScoreInput, "issueId" | "actorType" | "gates" | "reasons"> {
  id: number;
  gates: PolicyGate[];
  reasons: string[];
  actorType: "user" | "agent" | "system";
  previousTier: RiskTier | null;
  at: string;
}

/**
 * Record a score, set the issue's tier to it and write a `risk.scored` audit event naming the
 * tier before and after, all in one statement.
 */
export async function recordRiskScore(client: SqlClient, s: RiskScoreInput): Promise<RiskScoreRecord> {
  const { rows } = await client.query<Row & { previous: RiskTier }>(
    `with before as (
       select risk_tier from grain.issue where id = $1
     ), score as (
       insert into grain.risk_score (issue_id, tier, gates, reasons, facts, policy, trigger, actor_type, scored_by)
       values ($1, $2, $3::text[], $4::jsonb, $5::jsonb, $6::jsonb, $7, $8, $9)
       returning *
     ), upd as (
       update grain.issue set risk_tier = $2, updated_at = now() where id = $1
     ), ev as (
       insert into grain.event (issue_id, actor_type, actor, type, payload)
       select $1, $8, $9, 'risk.scored',
              jsonb_build_object('tier', $2::text, 'previous', (select risk_tier from before),
                'gates', to_jsonb($3::text[]), 'reasons', $4::jsonb, 'policy', $6::jsonb, 'trigger', $7::text)
     )
     select score.*, (select risk_tier from before) as previous from score`,
    [
      s.issueId,
      s.tier,
      s.gates,
      JSON.stringify(s.reasons),
      JSON.stringify(s.facts),
      JSON.stringify(s.policy),
      s.trigger,
      s.actorType,
      s.scoredBy,
    ],
  );
  const row = rows[0]!;
  return { ...fromRow(row), previousTier: row.previous };
}

/** The issue's newest score, or null when it was never scored (it is then high risk). */
export async function latestRiskScore(client: SqlClient, issueId: number): Promise<RiskScoreRecord | null> {
  const { rows } = await client.query<Row & { previous: RiskTier | null }>(
    `select s.*, (select p.tier from grain.risk_score p where p.issue_id = s.issue_id and p.id < s.id
                  order by p.id desc limit 1) as previous
     from grain.risk_score s where s.issue_id = $1 order by s.id desc limit 1`,
    [issueId],
  );
  const row = rows[0];
  return row ? { ...fromRow(row), previousTier: row.previous } : null;
}

interface Row {
  id: number | string;
  tier: RiskTier;
  gates: PolicyGate[];
  reasons: string[];
  facts: Record<string, unknown>;
  policy: PolicyVersion;
  trigger: RiskTrigger;
  actor_type: "user" | "agent" | "system";
  scored_by: string;
  created_at: Date | string;
}

const fromRow = (r: Row) => ({
  id: Number(r.id),
  tier: r.tier,
  gates: r.gates,
  reasons: r.reasons,
  facts: r.facts,
  policy: r.policy,
  trigger: r.trigger,
  actorType: r.actor_type,
  scoredBy: r.scored_by,
  at: (r.created_at instanceof Date ? r.created_at : new Date(r.created_at)).toISOString(),
});

/**
 * The gates a person must give on this issue after PRD sign-off: those the policy asked for when
 * the issue was last scored. An issue never scored is high risk and needs every gate (decision 84).
 */
export async function requiredGates(
  client: SqlClient,
  issue: { id: number; riskTier: RiskTier },
): Promise<readonly PolicyGate[]> {
  const { rows } = await client.query<{ gates: PolicyGate[] }>(
    "select gates from grain.risk_score where issue_id = $1 order by id desc limit 1",
    [issue.id],
  );
  return rows[0]?.gates ?? DEFAULT_POLICY_GATES[issue.riskTier];
}

/**
 * The policy version behind each issue's latest score (M5 task 9), for the board: one query for
 * every issue. An issue never scored is left out.
 */
export async function latestPolicyVersions(
  client: SqlClient,
): Promise<Map<number, PolicyVersion & { at: string }>> {
  const { rows } = await client.query<{
    issue_id: string | number;
    policy: PolicyVersion;
    created_at: Date | string;
  }>(
    `select distinct on (issue_id) issue_id, policy, created_at
     from grain.risk_score order by issue_id, id desc`,
  );
  return new Map(
    rows.map((r) => [
      Number(r.issue_id),
      {
        ...r.policy,
        at: (r.created_at instanceof Date ? r.created_at : new Date(r.created_at)).toISOString(),
      },
    ]),
  );
}
