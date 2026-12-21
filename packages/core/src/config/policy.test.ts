import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { gateApprovers, parsePolicy, policyGates } from "./policy.ts";

const EXAMPLE = readFileSync(
  new URL("../../../../examples/analytics-repo/.grain/policy.yml", import.meta.url),
  "utf8",
);

const MINIMAL = `
tiers:
  high: { any: [{ changes_layer: [source] }] }
  medium: { any: [{ downstream_models_at_least: 1 }] }
  low: { default: true }
gates:
  high: [approve_pull_request, approve_design]
  medium: [approve_pull_request]
  low: []
`;

const messages = (text: string) => {
  const result = parsePolicy(text);
  return result.ok ? [] : result.issues.map((i) => `${i.path}: ${i.message}`);
};

describe("parsePolicy", () => {
  it("accepts the example policy", () => {
    const result = parsePolicy(EXAMPLE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(policyGates(result.policy, "high")).toEqual([
      "approve_design",
      "accept_evidence",
      "approve_pull_request",
    ]);
    expect(policyGates(result.policy, "low")).toEqual([]);
  });

  it("orders gates as work meets them and defaults approvers to anyone", () => {
    const result = parsePolicy(MINIMAL);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(policyGates(result.policy, "high")).toEqual(["approve_design", "approve_pull_request"]);
    expect(gateApprovers(result.policy, "approve_design")).toBeNull();
  });

  it("takes groups as approvers and refuses people", () => {
    const ok = parsePolicy(`${MINIMAL}approvers:\n  approve_design: [analytics-leads]\n`);
    expect(ok.ok && gateApprovers(ok.policy, "approve_design")).toEqual(["analytics-leads"]);
    expect(messages(`${MINIMAL}approvers:\n  approve_design: [someone@example.com]\n`).join()).toMatch(
      /groups only/,
    );
  });

  it("needs exactly one default tier", () => {
    expect(
      messages(MINIMAL.replace("low: { default: true }", "low: { any: [{ changes_kind: [dashboard] }] }")),
    ).toEqual(["tiers: must have exactly one tier with default: true, found 0"]);
  });

  it("refuses unknown conditions, layers and gates", () => {
    expect(
      messages(MINIMAL.replace("changes_layer: [source]", "changes_layer: [core]")).length,
    ).toBeGreaterThan(0);
    expect(
      messages(MINIMAL.replace("downstream_models_at_least: 1", "row_count_at_least: 1")).join(),
    ).toMatch(/must be one condition/);
    expect(messages(MINIMAL.replace("low: []", "low: [merge]")).length).toBeGreaterThan(0);
    expect(messages(MINIMAL.replace("low: []", "low: [approve_pull_request, approve_pull_request]"))).toEqual(
      ["gates.low: names a gate twice"],
    );
  });

  it("refuses a policy that lets agents merge", () => {
    expect(messages(`${MINIMAL}agent_permissions:\n  can_merge: true\n`).join()).toMatch(
      /agents never merge/,
    );
  });

  it("refuses unknown fields and broken YAML", () => {
    expect(messages(`${MINIMAL}extra: 1\n`).join()).toMatch(/unknown field/);
    expect(messages("tiers: [").join()).toMatch(/not valid YAML/);
  });
});
