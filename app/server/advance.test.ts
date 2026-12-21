import type { AddressInfo } from "node:net";
import type { PGlite } from "@electric-sql/pglite";
import { createEngineRegistry, parseGrainConfig } from "@grain/core";
import { emptyPrd, renderTrd, type Prd } from "@grain/core/documents";
import { agentAuthor, getIssue, saveDraft, type SqlClient } from "@grain/db";
import { lakeflowEngine } from "@grain/engine-lakeflow";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { takeStep, type AdvanceDeps } from "./advance.ts";
import { registerDocumentRoutes } from "./documents-api.ts";
import { registerGateRoutes } from "./gates-api.ts";
import { registerIssueRoutes } from "./issues-api.ts";
import { memoryDatabase, memoryRepo } from "./testing.ts";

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

const policy = (fallback: "low" | "high") => `auto_advance: true
tiers:
  high: ${fallback === "high" ? "{ default: true }" : "{ any: [{ adds_sensitive_columns: true }] }"}
  medium: { any: [{ changes_layer: [mart] }] }
  low: ${fallback === "low" ? "{ default: true }" : "{ any: [{ changes_kind: [dashboard] }] }"}
gates: { high: [approve_design, accept_evidence, approve_pull_request], medium: [approve_pull_request], low: [] }
`;

const prd: Prd = {
  ...emptyPrd(),
  businessCase: "Finance cannot compare payers.",
  users: "Finance lead",
  metric: "Days to payment",
  outOfScope: "Denied claims",
  questions: "Median, not average.",
  requirements: [{ id: "R1", text: "One row per payer and month", acceptance: "no duplicates", notes: "" }],
};
const TRD = renderTrd(
  {
    summary: "A monthly mart.",
    criteria: [{ id: "R1", text: "One row per payer and month", acceptance: "no duplicates" }],
    changes: "- new mart [R1]",
    verification: "- unique key [R1]",
    maintenance: "Data team owns it.",
    decisions: "None.",
    tasks: "1. Build",
    extra: [],
  },
  "GR-1",
  "Payer mart",
);

let base: string;
let close: () => void;
let db: PGlite;
let client: SqlClient;
let git: ReturnType<typeof memoryRepo>;
let started: string[];
let deps: AdvanceDeps;

beforeEach(async () => {
  const mem = await memoryDatabase();
  db = mem.db;
  client = mem.client;
  git = memoryRepo();
  started = [];
  const documents = {
    db: client,
    databaseReady: () => true,
    specsDir: async () => "specs",
    specRepo: () => git.repo,
    model: () => null,
  };
  deps = {
    db: client,
    settings: async () => ({ config: CONFIG.config, autoAdvance: true }),
    specRepo: () => git.repo,
    startAgent: async (_issueId, agent) => {
      started.push(agent);
      return null;
    },
    documents,
    evidence: {
      ...documents,
      pullRequests: () => null,
      defaultBranch: async () => "main",
    },
    risk: {
      db: client,
      databaseReady: () => true,
      config: async () => ({ ok: true, config: CONFIG.config }),
      specRepo: () => git.repo,
      engines: createEngineRegistry([lakeflowEngine]),
    },
  };
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  registerIssueRoutes(app, { db: client, databaseReady: () => true, analyticsRepo: "acme/analytics" });
  registerDocumentRoutes(app, documents);
  registerGateRoutes(app, documents);
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
afterEach(() => close());

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(base + path, {
    method,
    headers: {
      "x-forwarded-email": ANA,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

/** A person writes and signs off the PRD and moves the issue into Requirements: their last action. */
async function signedOff(fallback: "low" | "high") {
  git.files.set("main:.grain/policy.yml", { content: policy(fallback), sha: "p1" });
  await call("POST", "/api/issues", { title: "Payer mart", kind: "model" });
  await call("PUT", "/api/issues/GR-1/prd", { version: 0, prd });
  await call("POST", "/api/issues/GR-1/prd/commit", { version: 1 });
  const issue = (await call("GET", "/api/issues/GR-1")).body;
  await call("POST", "/api/issues/GR-1/stage", { version: issue.version, to: "requirements" });
  expect((await call("POST", "/api/issues/GR-1/gates/prd_signoff/approve", {})).status).toBe(200);
}

const step = async () => takeStep(deps, (await getIssue(client, 1))!);

describe("moving an issue on by itself", () => {
  it("takes a low-risk issue from PRD sign-off to its build with no person (criterion 2)", async () => {
    await signedOff("low");

    expect(await step()).toEqual({ step: { do: "move", to: "tech_design" }, waiting: null });
    expect(await step()).toEqual({ step: { do: "run", agent: "design" }, waiting: null });
    expect(started).toEqual(["design"]);

    // The design agent drafts the TRD.
    await saveDraft(client, agentAuthor("design"), 1, "trd", 0, TRD);
    expect(await step()).toMatchObject({ step: { do: "commit_trd" }, waiting: null });
    expect(git.files.get("grain/gr-1:specs/GR-1/trd.md")?.content).toBe(TRD);
    expect(git.commits.at(-1)?.author).toEqual({ name: "Grain", email: "grain@grain.invalid" });

    expect(await step()).toMatchObject({ step: { do: "score" }, waiting: null });
    expect((await getIssue(client, 1))?.riskTier).toBe("low");

    expect(await step()).toEqual({ step: { do: "give_design" }, waiting: null });
    expect(await step()).toEqual({ step: { do: "move", to: "build" }, waiting: null });
    expect(await step()).toEqual({ step: { do: "run", agent: "build" }, waiting: null });
    expect(started).toEqual(["design", "build"]);

    // Everything Grain did is in the audit log as the system actor, with the gate it gave.
    const { rows } = await db.query<{ actor_type: string; actor: string; type: string }>(
      "select actor_type, actor, type from grain.event where actor = 'grain' order by id",
    );
    expect(rows.map((r) => `${r.actor_type} ${r.type}`)).toEqual([
      "system issue.stage_changed",
      "system document.committed",
      "system risk.scored",
      "system gate.approved",
      "system issue.stage_changed",
    ]);
    const gate = await db.query<{ actor_type: string; decided_by: string; reason: string }>(
      "select actor_type, decided_by, reason from grain.gate where gate_type = 'approve_design'",
    );
    expect(gate.rows).toEqual([
      {
        actor_type: "system",
        decided_by: "grain",
        reason: "Not required at low risk; the TRD passes Grain's checks.",
      },
    ]);
  });

  it("stops a high-risk issue at design approval (criterion 1)", async () => {
    await signedOff("high");
    await step();
    await saveDraft(client, agentAuthor("design"), 1, "trd", 0, TRD);
    await step();
    await step();
    expect((await getIssue(client, 1))?.riskTier).toBe("high");
    expect(await step()).toEqual({
      step: { wait: "Design approval: the risk tier asks a person to approve the TRD." },
      waiting: "Design approval: the risk tier asks a person to approve the TRD.",
    });
    expect(
      (await call("GET", "/api/issues/GR-1/gates")).body.gates.find((g: any) => g.gate === "approve_design"),
    ).toMatchObject({
      state: "none",
      required: true,
    });
  });

  it("leaves a TRD a person is editing alone", async () => {
    await signedOff("low");
    await step();
    await saveDraft(client, ANA, 1, "trd", 0, TRD);
    expect((await step()).waiting).toBe("The TRD has changes a person has not committed yet.");
  });
});
