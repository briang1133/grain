import type { AddressInfo } from "node:net";
import type { PGlite } from "@electric-sql/pglite";
import type { DiffResult } from "@grain/core";
import {
  askQuestions,
  answerQuestion,
  approveGate,
  recordDiffResults,
  recordFindings,
  recordTestResults,
  requestRun,
  runFinished,
  runStarted,
  type SqlClient,
} from "@grain/db";
import { emptyPrd, type Prd } from "@grain/core/documents";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerDocumentRoutes } from "./documents-api.ts";
import type { ApproverGroups, GateApprovers } from "./approvers.ts";
import { registerGateRoutes } from "./gates-api.ts";
import { registerIssueRoutes } from "./issues-api.ts";
import { memoryDatabase, memoryRepo } from "./testing.ts";

const ANA = "ana@example.com";
let base: string;
let close: () => void;
let db: PGlite;
let git: ReturnType<typeof memoryRepo>;
let client: SqlClient;
// The policy's approver groups and the signed-in person's groups; a thrown lookup is an Error.
let approverGroups: ApproverGroups | Error = {};
let myGroups: string[] | Error = [];
const approvers: GateApprovers = {
  groups: async () => {
    if (approverGroups instanceof Error) throw approverGroups;
    return approverGroups;
  },
  groupsOf: async () => {
    if (myGroups instanceof Error) throw myGroups;
    return myGroups;
  },
};

beforeEach(async () => {
  const mem = await memoryDatabase();
  db = mem.db;
  client = mem.client;
  git = memoryRepo();
  approverGroups = {};
  myGroups = [];
  const deps = {
    db: mem.client,
    databaseReady: () => true,
    specsDir: async () => "specs",
    specRepo: () => git.repo,
    model: () => null,
  };
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  registerIssueRoutes(app, { db: mem.client, databaseReady: () => true, analyticsRepo: "acme/analytics" });
  registerDocumentRoutes(app, deps);
  registerGateRoutes(app, deps, approvers);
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
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

const prd: Prd = {
  ...emptyPrd(),
  businessCase: "Finance cannot compare payers.",
  users: "Finance lead",
  metric: "Days to payment",
  outOfScope: "Denied claims",
  questions: "Median, not average.",
  requirements: [
    { id: "R1", text: "One row per payer, plan and month", acceptance: "no duplicates", notes: "" },
    { id: "R2", text: "Voids excluded", acceptance: "counts match", notes: "" },
    { id: "R3", text: "Median days", acceptance: "spot check", notes: "" },
  ],
};

const trd = (criteria: unknown) => ({
  summary: "A monthly mart.",
  criteria,
  changes: "- new mart [R1, R3]\n- fact excludes voids [R2]",
  verification: "- unique key [R1]\n- reconciliation [R2]\n- spot check [R3]",
  maintenance: "Data team owns it.",
  decisions: "None.",
  tasks: "1. Build",
  extra: [],
});

type Gates = {
  gate: string;
  state: string;
  required: boolean;
  approvers: string[] | null;
  blockers: string[];
  current: { decidedBy: string } | null;
  stale: string | null;
}[];
const gates = async () => (await call("GET", "/api/issues/GR-1/gates")).body.gates as Gates;
const gate = async (name: string) => (await gates()).find((g) => g.gate === name)!;
const move = async (to: string) => {
  const issue = (await call("GET", "/api/issues/GR-1")).body;
  return call("POST", "/api/issues/GR-1/stage", { version: issue.version, to });
};

/** Write, commit and sign off the PRD, then write and commit the TRD. */
async function preparedIssue() {
  await call("POST", "/api/issues", { title: "Payer mart", kind: "model" });
  await call("PUT", "/api/issues/GR-1/prd", { version: 0, prd });
  await call("POST", "/api/issues/GR-1/prd/commit", { version: 1 });
}

describe("sign-offs and approvals", () => {
  it("runs the lifecycle by hand: PRD sign-off, tech design, design approval, build (criterion 1)", async () => {
    await preparedIssue();
    expect((await move("requirements")).status).toBe(200);
    expect((await move("tech_design")).status).toBe(422);

    const signed = await call("POST", "/api/issues/GR-1/gates/prd_signoff/approve", {
      reason: "Finance lead agreed in review",
    });
    expect(signed.status).toBe(200);
    expect(await gate("prd_signoff")).toMatchObject({ state: "approved", current: { decidedBy: ANA } });
    expect((await move("tech_design")).status).toBe(200);

    const carried = (await call("GET", "/api/issues/GR-1/trd")).body.prdRequirements;
    await call("PUT", "/api/issues/GR-1/trd", { version: 0, trd: trd(carried) });
    expect((await gate("approve_design")).blockers).toEqual([
      "Commit the TRD first, so the version approved is in Git.",
    ]);
    await call("POST", "/api/issues/GR-1/trd/commit", { version: 1 });
    expect((await gate("approve_design")).blockers).toEqual([]);
    expect((await move("build")).status).toBe(422);

    expect((await call("POST", "/api/issues/GR-1/gates/approve_design/approve", {})).status).toBe(200);
    expect((await move("build")).status).toBe(200);

    const { rows } = await db.query<{ type: string }>(
      "select type from grain.event where type like 'gate.%' order by id",
    );
    expect(rows.map((r) => r.type)).toEqual(["gate.approved", "gate.approved"]);
  });

  it("records what was signed off: the committed requirements", async () => {
    await preparedIssue();
    await call("POST", "/api/issues/GR-1/gates/prd_signoff/approve", {});
    const { rows } = await db.query<{ snapshot: { path: string; commit: string; requirements: unknown[] } }>(
      "select snapshot from grain.gate where gate_type = 'prd_signoff'",
    );
    expect(rows[0]!.snapshot).toMatchObject({ path: "specs/GR-1/prd.md", commit: expect.any(String) });
    expect(rows[0]!.snapshot.requirements).toHaveLength(3);
  });

  it("refuses a sign-off while the PRD has problems or uncommitted changes, naming them", async () => {
    await call("POST", "/api/issues", { title: "Payer mart", kind: "model" });
    expect((await gate("prd_signoff")).blockers).toEqual(["Write the PRD first."]);
    await call("PUT", "/api/issues/GR-1/prd", { version: 0, prd: { ...prd, metric: "" } });
    const refused = await call("POST", "/api/issues/GR-1/gates/prd_signoff/approve", {});
    expect(refused).toMatchObject({
      status: 422,
      body: {
        blockers: ["Metric definition is empty.", "Commit the PRD first, so the version approved is in Git."],
      },
    });
  });

  it("needs every requirement covered before design approval", async () => {
    await preparedIssue();
    await call("POST", "/api/issues/GR-1/gates/prd_signoff/approve", {});
    const carried = (await call("GET", "/api/issues/GR-1/trd")).body.prdRequirements;
    await call("PUT", "/api/issues/GR-1/trd", {
      version: 0,
      trd: {
        ...trd(carried),
        changes: "- new mart [R1]",
        verification: "- unique key [R1]",
        decisions: "- first or final payment? [R3]",
      },
    });
    await call("POST", "/api/issues/GR-1/trd/commit", { version: 1 });
    expect((await gate("approve_design")).blockers).toEqual([
      "R2 is not covered by the TRD.",
      "R3 has an open decision in the TRD.",
    ]);
  });

  it("clears design approval when a signed-off requirement changes, and re-signing sets a new baseline (criterion 2)", async () => {
    await preparedIssue();
    await call("POST", "/api/issues/GR-1/gates/prd_signoff/approve", {});
    const carried = (await call("GET", "/api/issues/GR-1/trd")).body.prdRequirements;
    await call("PUT", "/api/issues/GR-1/trd", { version: 0, trd: trd(carried) });
    await call("POST", "/api/issues/GR-1/trd/commit", { version: 1 });
    await call("POST", "/api/issues/GR-1/gates/approve_design/approve", {});

    const edited = {
      ...prd,
      requirements: prd.requirements.map((r) =>
        r.id === "R2" ? { ...r, acceptance: "counts match after exclusions" } : r,
      ),
    };
    await call("PUT", "/api/issues/GR-1/prd", { version: 1, prd: edited });
    expect(await gate("approve_design")).toMatchObject({ state: "cleared" });
    expect(await gate("prd_signoff")).toMatchObject({ state: "approved" });

    // The PRD can be signed off again in one step once the change is committed.
    expect(await gate("prd_signoff")).toMatchObject({
      changedSince: ["R2"],
      blockers: ["Commit the PRD first, so the version approved is in Git."],
    });
    await call("POST", "/api/issues/GR-1/prd/commit", { version: 2 });
    const again = await call("POST", "/api/issues/GR-1/gates/prd_signoff/approve", {
      reason: "Finance agreed to the new check",
    });
    expect(again.status).toBe(200);
    expect(await gate("prd_signoff")).toMatchObject({ state: "approved", changedSince: [] });
    const cov = (await call("GET", "/api/issues/GR-1/coverage")).body.requirements as {
      id: string;
      state: string;
    }[];
    expect(cov.find((r) => r.id === "R2")!.state).toBe("stale"); // the TRD still carries the old R2
    expect((await gate("approve_design")).blockers).toContain(
      "R2 is stale: The TRD carries an older version of it.",
    );
    expect((await call("POST", "/api/issues/GR-1/gates/prd_signoff/approve", {})).status).toBe(409);
  });

  it("stops design approval until a person answers an agent's decision (M5 task 6)", async () => {
    await preparedIssue();
    await call("POST", "/api/issues/GR-1/gates/prd_signoff/approve", {});
    const carried = (await call("GET", "/api/issues/GR-1/trd")).body.prdRequirements;
    await call("PUT", "/api/issues/GR-1/trd", { version: 0, trd: trd(carried) });
    await call("POST", "/api/issues/GR-1/trd/commit", { version: 1 });
    const run = await requestRun(client, { issueId: 1, agent: "design", requestedBy: ANA });
    const [q] = await askQuestions(client, run, [
      "Clarifying only?",
      { question: "Count voided claims?", recommendation: "Leave them out." },
    ]).then((list) => list.slice(1));
    expect((await gate("approve_design")).blockers).toEqual([
      "Answer the design agent's decision: Count voided claims?",
    ]);
    await answerQuestion(client, ANA, 1, q!.id, "Leave them out.");
    expect((await gate("approve_design")).blockers).toEqual([]);
  });

  it("withdraws a gate with a reason, and refuses one with no reason or nothing to withdraw", async () => {
    await preparedIssue();
    expect((await call("POST", "/api/issues/GR-1/gates/prd_signoff/withdraw", { reason: "x" })).status).toBe(
      409,
    );
    await call("POST", "/api/issues/GR-1/gates/prd_signoff/approve", {});
    expect((await call("POST", "/api/issues/GR-1/gates/prd_signoff/withdraw", {})).status).toBe(400);
    expect(
      (
        await call("POST", "/api/issues/GR-1/gates/prd_signoff/withdraw", {
          reason: "Finance asked for a change",
        })
      ).status,
    ).toBe(200);
    expect(await gate("prd_signoff")).toMatchObject({ state: "cleared" });
  });

  it("shows which gates policy requires, and that the evidence waits for a build, tests and a data diff", async () => {
    await call("POST", "/api/issues", { title: "Payer mart", kind: "model" });
    const all = await gates();
    expect(all.map((g) => [g.gate, g.required])).toEqual([
      ["prd_signoff", true],
      ["approve_design", true],
      ["accept_evidence", true],
      ["approve_pull_request", true],
    ]);
    expect(all.find((g) => g.gate === "accept_evidence")!.blockers).toEqual([
      "Build with the agent first: the evidence is written once a build succeeds.",
    ]);
    expect(all.find((g) => g.gate === "approve_pull_request")!.blockers).toEqual([
      "Arrives with the reviewer agent in M2.",
    ]);
    expect((await call("POST", "/api/issues/GR-1/gates/nope/approve", {})).status).toBe(404);
  });

  it("accepts the evidence for the runs it came from, and asks again when a later run replaces them", async () => {
    await call("POST", "/api/issues", { title: "Payer mart", kind: "model" });
    await approveGate(client, 1, "prd_signoff", ANA, "", {
      requirements: [{ id: "R1", text: "Keys", acceptance: "" }],
    });
    const asset = { kind: "model" as const, name: "mart_x", path: "pipelines/mart_x.sql" };
    const finished = async (agent: string) => {
      const run = await requestRun(client, { issueId: 1, agent, requestedBy: ANA });
      await runStarted(client, run.id, agent);
      if (agent === "test")
        await recordTestResults(client, {
          agentRunId: run.id,
          issueId: 1,
          agent,
          target: "w.s",
          results: [{ name: "pk", asset, requirementId: "R1", passed: true }],
          outcome: {},
        });
      if (agent === "data-diff")
        await recordDiffResults(client, {
          agentRunId: run.id,
          issueId: 1,
          agent,
          baseTarget: "w.s_base",
          target: "w.s",
          results: [{ asset, status: "new" } as DiffResult],
          outcome: {},
        });
      if (agent === "sensitive-data")
        await recordFindings(client, {
          agentRunId: run.id,
          issueId: 1,
          agent,
          gate: "sensitive_data",
          findings: [],
          outcome: {},
        });
      await runFinished(client, run.id, agent, { ok: true, summary: "Done" });
      return run.id;
    };
    /** The data diff, then a clean sensitive data scan (M5 task 7). */
    const diffed = async () => {
      const id = await finished("data-diff");
      await finished("sensitive-data");
      return id;
    };
    const build = await finished("build");
    const test = await finished("test");
    const diff = await diffed();
    const accepted = await call("POST", "/api/issues/GR-1/gates/accept_evidence/approve", {
      reason: "Looks right",
    });
    expect(accepted.status).toBe(200);
    const { rows } = await db.query<{ snapshot: unknown }>(
      "select snapshot from grain.gate where gate_type = 'accept_evidence' order by id desc limit 1",
    );
    expect(rows[0]!.snapshot).toEqual({ runs: { build, test, diff }, required: true });
    expect((await call("POST", "/api/issues/GR-1/gates/accept_evidence/approve", {})).status).toBe(409);

    await finished("test");
    await diffed();
    const evidence = (await gates()).find((g) => g.gate === "accept_evidence")!;
    expect(evidence.stale).toBe(
      "The build, tests or data diff ran again after the evidence was accepted. Accept it again.",
    );
    expect((await call("POST", "/api/issues/GR-1/gates/accept_evidence/approve", {})).status).toBe(200);
    expect((await gates()).find((g) => g.gate === "accept_evidence")!.stale).toBeNull();
  });
});

describe("approver groups (M5 task 5)", () => {
  it("lets only members of the policy's approver groups give a gate, and records the group", async () => {
    await preparedIssue();
    approverGroups = { prd_signoff: ["analytics-leads", "finance-owners"] };
    myGroups = ["analytics-reviewers"];
    expect(await gate("prd_signoff")).toMatchObject({
      approvers: ["analytics-leads", "finance-owners"],
      blockers: ["Only members of analytics-leads or finance-owners may give this gate."],
    });
    const refused = await call("POST", "/api/issues/GR-1/gates/prd_signoff/approve", {});
    expect(refused).toMatchObject({
      status: 403,
      body: { error: "Only members of analytics-leads or finance-owners may give this gate." },
    });

    myGroups = ["Finance-Owners"];
    expect((await gate("prd_signoff")).blockers).toEqual([]);
    expect((await call("POST", "/api/issues/GR-1/gates/prd_signoff/approve", {})).status).toBe(200);
    const { rows } = await db.query<{ snapshot: { approverGroup: string } }>(
      "select snapshot from grain.gate where gate_type = 'prd_signoff'",
    );
    expect(rows[0]!.snapshot.approverGroup).toBe("finance-owners");
    // Gates the policy names no groups for stay open to anyone signed in.
    expect((await gate("approve_design")).approvers).toBeNull();
  });

  it("refuses a restricted gate when the groups or the policy cannot be read", async () => {
    await preparedIssue();
    approverGroups = { prd_signoff: ["analytics-leads"] };
    myGroups = new Error("SCIM said no");
    const refused = await call("POST", "/api/issues/GR-1/gates/prd_signoff/approve", {});
    expect(refused.status).toBe(403);
    expect(refused.body.error).toContain("could not look up your groups");

    approverGroups = new Error("policy unreadable");
    expect((await call("POST", "/api/issues/GR-1/gates/prd_signoff/approve", {})).body.error).toContain(
      "The risk policy cannot be read",
    );
  });
});
