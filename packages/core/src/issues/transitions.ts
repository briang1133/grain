// Stage transitions and the rules that guard them (issue #15).
import { STAGE_LABELS, STAGES, type RiskTier, type Stage } from "./index.ts";

/**
 * Human gates. `prd_signoff` is always required; the others follow the risk tier through the
 * policy (`gates:` in `.grain/policy.yml`, same names).
 */
export const GATE_TYPES = [
  "prd_signoff",
  "approve_design",
  "accept_evidence",
  "approve_pull_request",
] as const;
export type GateType = (typeof GATE_TYPES)[number];
export type PolicyGate = Exclude<GateType, "prd_signoff">;

export const GATE_LABELS: Record<GateType, string> = {
  prd_signoff: "PRD sign-off",
  approve_design: "Design approval",
  accept_evidence: "Evidence acceptance",
  approve_pull_request: "Pull request approval",
};

/** The stage each gate lets work leave. */
export const GATE_STAGE: Record<GateType, Stage> = {
  prd_signoff: "requirements",
  approve_design: "tech_design",
  accept_evidence: "verify",
  approve_pull_request: "review",
};

export const isGateType = (value: unknown): value is GateType =>
  typeof value === "string" && (GATE_TYPES as readonly string[]).includes(value);

/**
 * Gates each tier requires until the policy file is read (M5, issue #54). Matches the example
 * policy and the table in docs/product.md.
 */
export const DEFAULT_POLICY_GATES: Record<RiskTier, readonly PolicyGate[]> = {
  high: ["approve_design", "accept_evidence", "approve_pull_request"],
  medium: ["approve_pull_request"],
  low: [],
};

/** What the rules need to know about an issue. */
export interface TransitionFacts {
  stage: Stage;
  riskTier: RiskTier;
  /** Gates whose current decision is "approved". */
  approvedGates: ReadonlySet<GateType>;
  /** Gates the policy requires for this issue's tier. */
  policyGates?: readonly PolicyGate[];
}

export type TransitionCheck = { allowed: true } | { allowed: false; reasons: string[] };

const index = (stage: Stage) => STAGES.indexOf(stage);

/**
 * Whether an issue may move from its stage to `to`. Work moves forward one stage at a time and
 * may be sent back to any earlier stage. Moving forward into a stage checks that stage's gate.
 */
export function checkTransition(facts: TransitionFacts, to: Stage): TransitionCheck {
  const from = facts.stage;
  if (to === from) return { allowed: false, reasons: [`The issue is already in ${STAGE_LABELS[to]}.`] };
  if (index(to) < index(from)) return { allowed: true };
  if (index(to) > index(from) + 1) {
    return {
      allowed: false,
      reasons: [
        `Work moves one stage at a time: the next stage is ${STAGE_LABELS[STAGES[index(from) + 1]!]}.`,
      ],
    };
  }
  const gates = facts.policyGates ?? DEFAULT_POLICY_GATES[facts.riskTier];
  const reasons: string[] = [];
  if (to === "tech_design" && !facts.approvedGates.has("prd_signoff")) {
    reasons.push("The PRD must be signed off before tech design starts.");
  }
  if (to === "build" && gates.includes("approve_design") && !facts.approvedGates.has("approve_design")) {
    reasons.push(`Policy requires an approved TRD for ${facts.riskTier}-risk issues before build starts.`);
  }
  return reasons.length > 0 ? { allowed: false, reasons } : { allowed: true };
}

/**
 * Gates that sending work back to `to` clears: those of `to` and every later stage. Work that
 * goes back must be signed off and approved again (decision 32).
 */
export function gatesClearedBySendingBack(approvedGates: ReadonlySet<GateType>, to: Stage): GateType[] {
  return GATE_TYPES.filter((gate) => approvedGates.has(gate) && index(GATE_STAGE[gate]) >= index(to));
}

export interface StageMove {
  to: Stage;
  direction: "forward" | "back";
  check: TransitionCheck;
  /** For a move back: the approved gates it clears. */
  clears?: GateType[];
}

/** The moves a person can make from the issue's stage: the next stage and every earlier one. */
export function availableMoves(facts: TransitionFacts): StageMove[] {
  const at = index(facts.stage);
  const moves: StageMove[] = [];
  const next = STAGES[at + 1];
  if (next) moves.push({ to: next, direction: "forward", check: checkTransition(facts, next) });
  for (let i = at - 1; i >= 0; i--) {
    const to = STAGES[i]!;
    moves.push({
      to,
      direction: "back",
      check: { allowed: true },
      clears: gatesClearedBySendingBack(facts.approvedGates, to),
    });
  }
  return moves;
}
