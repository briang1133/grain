import { describe, expect, it } from "vitest";
import { parseGrainConfig } from "../config/load.ts";
import { assessRisk, changedAssets, type RiskRepo } from "./assess.ts";

const CONFIG = (() => {
  const result = parseGrainConfig(
    `platform: databricks
analytical: { warehouse: starter, environments: { dev: { catalog: dev }, prod: { catalog: prod } } }
engine: lakeflow
git: { provider: github, repo: acme/analytics }
secrets: { scope: grain, github_app_key: github-app-private-key }
paths: { dashboards: databricks }
`,
    { knownEngines: ["lakeflow"] },
  );
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.config;
})();

const POLICY = `tiers:
  high: { any: [{ downstream_dashboards_at_least: 1 }] }
  medium: { any: [{ changes_layer: [mart] }] }
  low: { default: true }
gates: { high: [approve_design, accept_evidence, approve_pull_request], medium: [approve_pull_request], low: [] }
`;

const TRD = (layer: string) => `## Proposed changes

\`\`\`yaml grain-model
name: claims_by_payer
description: Claims by payer.
layer: ${layer}
grain: one row per payer
sources: [int_claims]
keys: { primary: [payer_id], requirement: R1 }
columns:
  - { name: payer_id, type: STRING, description: The payer. }
\`\`\`
`;

const DASHBOARD = JSON.stringify({
  datasets: [{ name: "d", displayName: "D", queryLines: ["SELECT * FROM claims_by_payer"] }],
  pages: [],
});

function repoWith(files: Record<string, Record<string, string>>): RiskRepo {
  return {
    readFile: async (path, branch) => {
      const content = files[branch]?.[path];
      return content === undefined ? null : { content, sha: `${branch}-${path.length}` };
    },
    listFiles: async (dir, branch) => Object.keys(files[branch] ?? {}).filter((p) => p.startsWith(`${dir}/`)),
  };
}

const engine = { lineage: async () => [] };

describe("assessRisk", () => {
  it("reads what the TRD changes", () => {
    expect(changedAssets(TRD("mart"))).toEqual([
      { kind: "model", name: "claims_by_payer", layer: "mart", sensitivity: "internal" },
    ]);
  });

  it("scores with the default branch's policy and counts readers on either branch", async () => {
    const repo = repoWith({
      main: { ".grain/policy.yml": POLICY, "databricks/payer.lvdash.json": DASHBOARD },
      "grain/gr-1": {
        ".grain/policy.yml": POLICY.replace(
          "downstream_dashboards_at_least: 1",
          "downstream_dashboards_at_least: 9",
        ),
      },
    });
    const result = await assessRisk({
      repo,
      config: CONFIG,
      engine,
      branch: "grain/gr-1",
      trdMarkdown: TRD("mart"),
    });
    expect(result.tier).toBe("high");
    expect(result.gates).toEqual(["approve_design", "accept_evidence", "approve_pull_request"]);
    expect(result.facts.downstreamDashboards).toEqual(["payer"]);
    expect(result.policy).toEqual({
      path: ".grain/policy.yml",
      sha: "main-17",
      state: "valid",
      problems: [],
    });
  });

  it("gives the medium tier and its gates when no dashboard reads the change", async () => {
    const repo = repoWith({ main: { ".grain/policy.yml": POLICY } });
    const result = await assessRisk({
      repo,
      config: CONFIG,
      engine,
      branch: "grain/gr-1",
      trdMarkdown: TRD("mart"),
    });
    expect(result).toMatchObject({
      tier: "medium",
      gates: ["approve_pull_request"],
      reasons: ["It changes mart model claims_by_payer."],
    });
  });

  it("asks for every gate when the policy is missing or invalid", async () => {
    const missing = await assessRisk({
      repo: repoWith({}),
      config: CONFIG,
      engine,
      branch: "b",
      trdMarkdown: TRD("staging"),
    });
    expect(missing).toMatchObject({
      tier: "high",
      gates: ["approve_design", "accept_evidence", "approve_pull_request"],
      policy: { state: "not_found", sha: null },
    });
    const invalid = await assessRisk({
      repo: repoWith({ main: { ".grain/policy.yml": "tiers: {}\n" } }),
      config: CONFIG,
      engine,
      branch: "b",
      trdMarkdown: TRD("staging"),
    });
    expect(invalid.policy.state).toBe("invalid");
    expect(invalid.policy.problems.length).toBeGreaterThan(0);
    expect(invalid.tier).toBe("high");
  });
});
