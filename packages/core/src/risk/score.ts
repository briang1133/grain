// The risk scorer (M5 task 2): the facts about a change, then the tier the policy gives them and
// the reasons, in plain language. Pure: the facts are gathered elsewhere.
import type { AssetKind } from "../engine.ts";
import type { RiskTier } from "../issues/index.ts";
import type { Policy, PolicyCondition, PolicyLayer } from "../config/policy.ts";
import { downstreamOf, readersOf, type LineageNode, type Reader } from "./lineage.ts";

/** An asset the TRD changes. Models carry their layer and sensitivity from the layout. */
export interface ChangedAsset {
  kind: AssetKind;
  name: string;
  layer?: PolicyLayer;
  sensitivity?: "public" | "internal" | "confidential" | "restricted";
}

/** What the policy's conditions are checked against. Every list holds names. */
export interface RiskFacts {
  changed: ChangedAsset[];
  downstreamModels: string[];
  downstreamDashboards: string[];
  /** Metric views the change touches, or that read what it touches. */
  governedMetrics: string[];
  /** Changed models marked confidential or restricted: their columns are sensitive. */
  sensitiveModels: string[];
  /** Every reader of what it changes, with the chain it reads through (M5 task 8). */
  readers?: Reader[];
}

const SENSITIVE = new Set(["confidential", "restricted"]);

export function riskFacts(changed: readonly ChangedAsset[], lineage: readonly LineageNode[]): RiskFacts {
  const below = downstreamOf(
    lineage,
    changed.map((c) => c.name),
  );
  const names = (kind: AssetKind) => below.filter((n) => n.kind === kind).map((n) => n.name);
  return {
    changed: [...changed],
    downstreamModels: names("model"),
    downstreamDashboards: names("dashboard"),
    governedMetrics: [
      ...new Set([
        ...changed.filter((c) => c.kind === "metric_view").map((c) => c.name),
        ...names("metric_view"),
      ]),
    ],
    sensitiveModels: changed.filter((c) => c.sensitivity && SENSITIVE.has(c.sensitivity)).map((c) => c.name),
    readers: readersOf(
      lineage,
      changed.map((c) => c.name),
    ),
  };
}

export interface RiskScore {
  tier: RiskTier;
  /** Why, in plain language, one sentence each. */
  reasons: string[];
}

const list = (names: string[], max = 5) =>
  names.length <= max ? names.join(", ") : `${names.slice(0, max).join(", ")} and ${names.length - max} more`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const KIND_WORDS: Record<AssetKind, string> = {
  model: "model",
  metric_view: "metric view",
  dashboard: "dashboard",
};

/** The sentence for a condition that holds, or null when it does not. */
function holds(c: PolicyCondition, f: RiskFacts): string | null {
  if ("changes_layer" in c) {
    const hit = f.changed.filter((a) => a.layer && c.changes_layer.includes(a.layer));
    return hit.length === 0 ? null : `It changes ${hit.map((a) => `${a.layer} model ${a.name}`).join(", ")}.`;
  }
  if ("changes_kind" in c) {
    const hit = f.changed.filter((a) => c.changes_kind.includes(a.kind));
    return hit.length === 0
      ? null
      : `It changes ${hit.map((a) => `${KIND_WORDS[a.kind]} ${a.name}`).join(", ")}.`;
  }
  if ("downstream_models_at_least" in c) {
    const n = f.downstreamModels.length;
    return n >= c.downstream_models_at_least && n > 0
      ? `${plural(n, "model reads", "models read")} what it changes (${list(f.downstreamModels)}); the policy's limit is ${c.downstream_models_at_least}.`
      : n >= c.downstream_models_at_least
        ? `No models read what it changes, which meets the policy's limit of ${c.downstream_models_at_least}.`
        : null;
  }
  if ("downstream_dashboards_at_least" in c) {
    const n = f.downstreamDashboards.length;
    return n >= c.downstream_dashboards_at_least && n > 0
      ? `${plural(n, "dashboard reads", "dashboards read")} what it changes (${list(f.downstreamDashboards)}); the policy's limit is ${c.downstream_dashboards_at_least}.`
      : n >= c.downstream_dashboards_at_least
        ? `No dashboards read what it changes, which meets the policy's limit of ${c.downstream_dashboards_at_least}.`
        : null;
  }
  if ("affects_governed_metric" in c) {
    return f.governedMetrics.length === 0
      ? null
      : `It affects governed metrics in ${list(f.governedMetrics)}.`;
  }
  return f.sensitiveModels.length === 0
    ? null
    : `It changes ${list(f.sensitiveModels)}, marked confidential or restricted, so its columns are sensitive.`;
}

const ORDER = ["high", "medium", "low"] as const;

/**
 * The first tier, from high to low, with a condition that holds; else the policy's default. With no
 * valid policy every issue is high risk (decision 84).
 */
export function scoreRisk(policy: Policy | null, facts: RiskFacts): RiskScore {
  if (!policy) {
    return {
      tier: "high",
      reasons: ["There is no valid .grain/policy.yml, so every issue is treated as high risk."],
    };
  }
  for (const tier of ORDER) {
    const rule = policy.tiers[tier];
    if (!("any" in rule)) continue;
    const reasons = rule.any.map((c) => holds(c, facts)).filter((r): r is string => r !== null);
    if (reasons.length > 0) return { tier, reasons };
  }
  const fallback = ORDER.find((t) => "default" in policy.tiers[t])!;
  return {
    tier: fallback,
    reasons: [
      `None of the policy's conditions for a higher tier hold, so it takes the default tier, ${fallback}.`,
    ],
  };
}
