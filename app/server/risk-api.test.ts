import type { AddressInfo } from "node:net";
import { createEngineRegistry, parseGrainConfig } from "@grain/core";
import { createIssue, listEvents, type SqlClient } from "@grain/db";
import type { SpecRepo } from "@grain/github";
import { lakeflowEngine } from "@grain/engine-lakeflow";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerRiskRoutes, scoreLater, type RiskApiDeps } from "./risk-api.ts";
import { memoryDatabase } from "./testing.ts";

const ANA = "ana@example.com";
const CONFIG = parseGrainConfig(
  `platform: databricks
analytical: { warehouse: starter, environments: { dev: { catalog: dev }, prod: { catalog: prod } } }
engine: lakeflow
git: { provider: github, repo: acme/analytics }
secrets: { scope: grain, github_app_key: key }
`,
  { knownEngines: ["lakeflow"] },
);
if (!CONFIG.ok) throw new Error("bad test config");

const POLICY = `tiers:
  high: { any: [{ downstream_models_at_least: 2 }] }
  medium: { any: [{ downstream_models_at_least: 1 }] }
  low: { default: true }
gates: { high: [approve_design, accept_evidence, approve_pull_request], medium: [approve_pull_request], low: [] }
`;
const TRD = `# TRD for GR-1: Staging

## Proposed changes

\`\`\`yaml grain-model
name: stg_claims
description: Claims.
layer: staging
grain: one row per claim
sources: [raw_claims]
keys: { primary: [claim_id], requirement: R1 }
columns:
  - { name: claim_id, type: STRING, description: The claim. }
\`\`\`
`;
const model = (name: string, reads: string) =>
  `CREATE OR REFRESH MATERIALIZED VIEW ${name} AS SELECT * FROM ${reads}`;

let base: string;
let close: () => void;
let client: SqlClient;
let files: Map<string, string>;
let deps: RiskApiDeps;

const repo: SpecRepo = {
  readFile: async (p, branch) => {
    const content = files.get(`${branch}:${p}`);
    return content === undefined ? null : { content, sha: `sha-${branch}` };
  },
  listFiles: async (dir, branch) =>
    [...files.keys()].filter((k) => k.startsWith(`${branch}:${dir}/`)).map((k) => k.slice(branch.length + 1)),
  ensureBranch: async () => ({ created: false }),
  writeFile: async () => ({ state: "conflict" }),
};

beforeEach(async () => {
  client = (await memoryDatabase()).client;
  files = new Map([
    ["main:.grain/policy.yml", POLICY],
    ["main:pipelines/int_claims.sql", model("int_claims", "stg_claims")],
    ["grain/gr-1:specs/GR-1/trd.md", TRD],
  ]);
  deps = {
    db: client,
    databaseReady: () => true,
    config: async () => ({ ok: true, config: CONFIG.config }),
    specRepo: () => repo,
    engines: createEngineRegistry([lakeflowEngine]),
  };
  const app = express();
  registerRiskRoutes(app, deps);
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
  await createIssue(client, ANA, "acme/analytics", { title: "Staging", kind: "model" });
});
afterEach(() => close());

const call = async (method: "GET" | "POST", user: string | null = ANA) => {
  const res = await fetch(`${base}/api/issues/GR-1/risk`, {
    method,
    headers: user ? { "x-forwarded-email": user } : {},
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

describe("risk API", () => {
  it("starts high and unscored", async () => {
    expect((await call("GET")).body).toEqual({ tier: "high", score: null });
    expect((await call("GET", null)).status).toBe(401);
  });

  it("scores from the committed TRD and the repo, and keeps the reasons", async () => {
    const { status, body } = await call("POST");
    expect(status).toBe(200);
    expect(body.tier).toBe("medium");
    expect(body.score).toMatchObject({
      gates: ["approve_pull_request"],
      reasons: ["1 model reads what it changes (int_claims); the policy's limit is 1."],
      trigger: "asked",
      scoredBy: ANA,
      policy: { path: ".grain/policy.yml", sha: "sha-main", state: "valid" },
    });
    expect((await call("GET")).body.tier).toBe("medium");
  });

  it("follows a changed threshold on the next score (criterion 3)", async () => {
    await call("POST");
    files.set(
      "main:.grain/policy.yml",
      POLICY.replace("downstream_models_at_least: 2", "downstream_models_at_least: 1"),
    );
    expect((await call("POST")).body).toMatchObject({ tier: "high", score: { previousTier: "medium" } });
  });

  it("says what is missing instead of scoring", async () => {
    files.delete("grain/gr-1:specs/GR-1/trd.md");
    expect(await call("POST")).toEqual({
      status: 409,
      body: { error: "Commit a TRD first: Grain scores the changes it lists." },
    });
  });

  it("records a failure to score in the background in the audit log", async () => {
    files.delete("grain/gr-1:specs/GR-1/trd.md");
    const issue = { id: 1, key: "GR-1", branch: null } as Parameters<typeof scoreLater>[1];
    scoreLater(deps, issue, "trd_committed", ANA);
    await new Promise((r) => setTimeout(r, 50));
    const { events } = await listEvents(client, 1);
    expect(events.find((e) => e.type === "risk.failed")?.payload).toMatchObject({ trigger: "trd_committed" });
  });
});
