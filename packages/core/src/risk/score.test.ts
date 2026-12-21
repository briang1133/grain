import { describe, expect, it } from "vitest";
import { parsePolicy, type Policy } from "../config/policy.ts";
import type { EngineContext } from "../engine.ts";
import {
  dashboardNode,
  downstreamOf,
  metricViewNode,
  readersOf,
  repoLineage,
  type LineageNode,
} from "./lineage.ts";
import { riskFacts, scoreRisk, type ChangedAsset } from "./score.ts";

const POLICY_TEXT = `
tiers:
  high:
    any:
      - changes_layer: [source]
      - downstream_dashboards_at_least: 1
      - affects_governed_metric: true
      - adds_sensitive_columns: true
  medium:
    any:
      - changes_layer: [mart]
      - downstream_models_at_least: 2
  low:
    default: true
gates:
  high: [approve_design, accept_evidence, approve_pull_request]
  medium: [approve_pull_request]
  low: []
`;

function policyFrom(text: string): Policy {
  const result = parsePolicy(text);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.policy;
}
const POLICY = policyFrom(POLICY_TEXT);

const DASHBOARD = JSON.stringify({
  datasets: [{ name: "m", displayName: "M", queryLines: ["SELECT * FROM claims_by_payer"] }],
  pages: [],
});

// stg_claims -> int_claims -> claims_by_payer -> claims_metrics (metric view) -> payer dashboard
const LINEAGE: LineageNode[] = [
  { kind: "model", name: "stg_claims", reads: ["raw_claims"] },
  { kind: "model", name: "int_claims", reads: ["stg_claims"] },
  { kind: "model", name: "int_payers", reads: ["stg_payers"] },
  { kind: "model", name: "claims_by_payer", reads: ["int_claims", "int_payers"] },
  metricViewNode("claims_metrics", "version: '1.1'\nsource: workspace.dental_claims.claims_by_payer\n"),
  dashboardNode("payer_overview", DASHBOARD),
];

const model = (
  name: string,
  layer: ChangedAsset["layer"],
  sensitivity: ChangedAsset["sensitivity"] = "internal",
): ChangedAsset => ({
  kind: "model",
  name,
  layer,
  sensitivity,
});

describe("lineage", () => {
  it("reads metric view and dashboard sources by bare name", () => {
    expect(LINEAGE[4]).toEqual({ kind: "metric_view", name: "claims_metrics", reads: ["claims_by_payer"] });
    expect(LINEAGE[5]!.reads).toEqual(["claims_by_payer"]);
  });

  it("reads the repo's models, metric views and dashboards", async () => {
    const files: Record<string, string> = {
      "metric_views/claims_metrics.yml":
        "source: claims_by_payer\njoins:\n  - name: payer\n    source: dim_payer\n",
      "metric_views/README.md": "not a view",
      "databricks/payer_overview.lvdash.json": DASHBOARD,
    };
    const ctx = {
      paths: { pipelines: "pipelines", modelTests: "tests", resources: "resources" },
      files: {
        readFile: async (path: string) => files[path] ?? null,
        listFiles: async (dir: string) => Object.keys(files).filter((p) => p.startsWith(`${dir}/`)),
      },
    } satisfies EngineContext;
    const engine = {
      lineage: async () => [
        {
          asset: { kind: "model" as const, name: "claims_by_payer", path: "pipelines/c.sql" },
          reads: ["Workspace.X.Int_Claims"],
        },
      ],
    };
    expect(await repoLineage(engine, ctx, { metricViews: "metric_views", dashboards: "databricks" })).toEqual(
      [
        { kind: "model", name: "claims_by_payer", reads: ["int_claims"] },
        { kind: "metric_view", name: "claims_metrics", reads: ["claims_by_payer", "dim_payer"] },
        { kind: "dashboard", name: "payer_overview", reads: ["claims_by_payer"] },
      ],
    );
  });

  it("follows readers through every level and leaves out the changed assets", () => {
    expect(downstreamOf(LINEAGE, ["stg_claims"]).map((n) => n.name)).toEqual([
      "claims_by_payer",
      "claims_metrics",
      "int_claims",
      "payer_overview",
    ]);
    expect(downstreamOf(LINEAGE, ["payer_overview"])).toEqual([]);
  });

  it("gives each reader a shortest chain from the change (M5 task 8)", () => {
    expect(
      readersOf(LINEAGE, ["stg_claims"]).map((r) => `${r.kind} ${r.name} via ${r.via.join(" > ")}`),
    ).toEqual([
      "model int_claims via stg_claims",
      "model claims_by_payer via stg_claims > int_claims",
      "metric_view claims_metrics via stg_claims > int_claims > claims_by_payer",
      "dashboard payer_overview via stg_claims > int_claims > claims_by_payer",
    ]);
  });
});

describe("scoreRisk", () => {
  it("scores a change that feeds a governed metric and a dashboard as high, giving both reasons", () => {
    const score = scoreRisk(POLICY, riskFacts([model("int_claims", "intermediate")], LINEAGE));
    expect(score.tier).toBe("high");
    expect(score.reasons).toEqual([
      "1 dashboard reads what it changes (payer_overview); the policy's limit is 1.",
      "It affects governed metrics in claims_metrics.",
    ]);
  });

  it("scores a mart model nothing reads as medium", () => {
    const lineage = LINEAGE.filter((n) => n.kind === "model");
    const score = scoreRisk(POLICY, riskFacts([model("claims_by_payer", "mart")], lineage));
    expect(score).toEqual({ tier: "medium", reasons: ["It changes mart model claims_by_payer."] });
  });

  it("scores a staging model with one reader as low, the default", () => {
    const score = scoreRisk(POLICY, riskFacts([model("stg_payers", "staging")], LINEAGE.slice(0, 3)));
    expect(score.tier).toBe("low");
    expect(score.reasons[0]).toMatch(/default tier, low/);
  });

  it("follows a changed threshold", () => {
    const facts = riskFacts([model("stg_payers", "staging")], LINEAGE.slice(0, 3));
    const lower = policyFrom(
      POLICY_TEXT.replace("downstream_models_at_least: 2", "downstream_models_at_least: 1"),
    );
    expect(scoreRisk(lower, facts)).toEqual({
      tier: "medium",
      reasons: ["1 model reads what it changes (int_payers); the policy's limit is 1."],
    });
  });

  it("treats a restricted model as sensitive", () => {
    const score = scoreRisk(POLICY, riskFacts([model("stg_payers", "staging", "restricted")], []));
    expect(score.tier).toBe("high");
    expect(score.reasons[0]).toMatch(/stg_payers, marked confidential or restricted/);
  });

  it("treats every issue as high risk without a valid policy", () => {
    expect(scoreRisk(null, riskFacts([], [])).tier).toBe("high");
  });
});
