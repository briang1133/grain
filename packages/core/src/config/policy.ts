// Schema for `.grain/policy.yml`: how an issue's risk tier is worked out and which human gates
// each tier requires (M5). The file is data from the analytics repo: it is validated strictly and
// never executed. Policy changes reach Grain only through a pull request on that repo.
import { parseDocument } from "yaml";
import { z } from "zod";
import { RISK_TIERS, type RiskTier } from "../issues/index.ts";
import { GATE_TYPES, type GateType, type PolicyGate } from "../issues/transitions.ts";
import type { ConfigIssue, ConfigSource } from "./load.ts";
import { groupName } from "./schema.ts";

export const POLICY_PATH = ".grain/policy.yml";
const MAX_POLICY_BYTES = 64 * 1024;

/** Where a changed asset sits. `source` is a table the analytics repo reads but does not build. */
export const POLICY_LAYERS = ["source", "staging", "intermediate", "mart"] as const;
export type PolicyLayer = (typeof POLICY_LAYERS)[number];
/** What kind of asset changed. */
export const POLICY_ASSET_KINDS = ["model", "metric_view", "dashboard"] as const;
export type PolicyAssetKind = (typeof POLICY_ASSET_KINDS)[number];

const count = z.number().int().min(0).max(1_000_000);

/** One condition. Each names exactly one fact about the change; a tier matches when any holds. */
const conditionSchema = z.union([
  z.strictObject({ changes_layer: z.array(z.enum(POLICY_LAYERS)).min(1) }),
  z.strictObject({ changes_kind: z.array(z.enum(POLICY_ASSET_KINDS)).min(1) }),
  z.strictObject({ downstream_models_at_least: count }),
  z.strictObject({ downstream_dashboards_at_least: count }),
  z.strictObject({ affects_governed_metric: z.literal(true) }),
  z.strictObject({ adds_sensitive_columns: z.literal(true) }),
]);
export type PolicyCondition = z.infer<typeof conditionSchema>;

const tierSchema = z.union([
  z.strictObject({ any: z.array(conditionSchema).min(1).max(50) }),
  z.strictObject({ default: z.literal(true) }),
]);

const policyGate = z.enum(
  GATE_TYPES.filter((g): g is PolicyGate => g !== "prd_signoff") as [PolicyGate, ...PolicyGate[]],
);

export const policySchema = z
  .strictObject({
    /** Checked from high to low; an issue takes the first tier whose conditions it meets. */
    tiers: z.strictObject({ high: tierSchema, medium: tierSchema, low: tierSchema }),
    /** The gates a person must give at each tier. PRD sign-off is always required. */
    gates: z.strictObject({
      high: z.array(policyGate).max(3),
      medium: z.array(policyGate).max(3),
      low: z.array(policyGate).max(3),
    }),
    /**
     * Whether Grain moves issues on by itself between the gates a person must give: it runs the next
     * agent, commits the drafted TRD, gives the gates the policy does not ask a person for and opens
     * the pull request (decision 88). Off unless the policy turns it on.
     */
    auto_advance: z.boolean().default(false),
    /** Groups whose members may give a gate. A gate left out may be given by anyone signed in. */
    approvers: z.partialRecord(z.enum(GATE_TYPES), z.array(groupName).min(1).max(20)).default({}),
    /**
     * What agents may touch, written down for people. Grants on the app's service principal enforce
     * it (CLAUDE.md); Grain only refuses a policy that claims agents may merge.
     */
    agent_permissions: z
      .strictObject({
        write: z.literal("per_issue_dev_schemas_only").optional(),
        read_catalogs: z
          .array(z.string().regex(/^[a-z][a-z0-9_]{0,254}$/))
          .max(20)
          .optional(),
        can_merge: z.literal(false, "must be false: agents never merge pull requests"),
      })
      .optional(),
  })
  .superRefine((policy, ctx) => {
    const defaults = RISK_TIERS.filter((t) => "default" in policy.tiers[t]);
    if (defaults.length !== 1) {
      ctx.addIssue({
        code: "custom",
        path: ["tiers"],
        message: `must have exactly one tier with default: true, found ${defaults.length}`,
      });
    }
    for (const tier of RISK_TIERS) {
      const gates = policy.gates[tier];
      if (new Set(gates).size !== gates.length) {
        ctx.addIssue({ code: "custom", path: ["gates", tier], message: "names a gate twice" });
      }
    }
  });
export type Policy = z.infer<typeof policySchema>;

export type PolicyResult =
  | { ok: true; policy: Policy }
  | { ok: false; reason: "not_found" | "invalid"; issues: ConfigIssue[] };

export function parsePolicy(text: string): PolicyResult {
  if (Buffer.byteLength(text, "utf8") > MAX_POLICY_BYTES) {
    return invalid([{ path: "", message: `is larger than ${MAX_POLICY_BYTES} bytes` }]);
  }
  const doc = parseDocument(text, { schema: "core", uniqueKeys: true });
  if (doc.errors.length > 0) {
    return invalid(
      doc.errors.map((e) => ({ path: "", message: `is not valid YAML: ${e.message.split("\n")[0]}` })),
    );
  }
  let data: unknown;
  try {
    data = doc.toJS({ maxAliasCount: 50 });
  } catch (err) {
    return invalid([{ path: "", message: `could not be read: ${(err as Error).message}` }]);
  }
  const parsed = policySchema.safeParse(data);
  if (!parsed.success) {
    return invalid(
      parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message:
          issue.code === "unrecognized_keys"
            ? `has unknown field(s): ${issue.keys.join(", ")}`
            : issue.code === "invalid_union"
              ? "must be one condition such as changes_layer, changes_kind, downstream_models_at_least, downstream_dashboards_at_least, affects_governed_metric or adds_sensitive_columns"
              : issue.message,
      })),
    );
  }
  return { ok: true, policy: parsed.data };
}

/** Reads the policy at `path` (`policy` in grain.yml). */
export async function loadPolicy(source: ConfigSource, path = POLICY_PATH): Promise<PolicyResult> {
  const text = await source.readFile(path);
  if (text === null) {
    return {
      ok: false,
      reason: "not_found",
      issues: [{ path: "", message: `${path} not found in ${source.label}` }],
    };
  }
  return parsePolicy(text);
}

/** The gates a tier requires, in the order work meets them. */
export function policyGates(policy: Policy, tier: RiskTier): PolicyGate[] {
  return GATE_TYPES.filter(
    (g): g is PolicyGate => g !== "prd_signoff" && policy.gates[tier].includes(g as PolicyGate),
  );
}

/** The groups that may give a gate, or null when anyone signed in may. */
export const gateApprovers = (policy: Policy, gate: GateType): readonly string[] | null =>
  policy.approvers[gate] ?? null;

const invalid = (issues: ConfigIssue[]): PolicyResult => ({ ok: false, reason: "invalid", issues });
