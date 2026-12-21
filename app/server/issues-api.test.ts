import type { AddressInfo } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import {
  approveGate,
  MIGRATIONS,
  recordRiskScore,
  requestRun,
  runFinished,
  runMigrations,
  runProgress,
  runStarted,
  type SqlClient,
} from "@grain/db";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerIssueRoutes, type IssueApiDeps } from "./issues-api.ts";

const ANA = "ana@example.com";
let base: string;
let close: () => void;
let deps: IssueApiDeps;

beforeEach(async () => {
  const db = new PGlite();
  const client: SqlClient = {
    query: async <T>(text: string, params?: unknown[]) => {
      if (params === undefined && text.includes(";")) {
        await db.exec(text);
        return { rows: [] as T[] };
      }
      return { rows: (await db.query<T>(text, params)).rows };
    },
  };
  await runMigrations(client, MIGRATIONS);
  deps = { db: client, databaseReady: () => true, analyticsRepo: "acme/analytics" };
  const app = express();
  app.use(express.json()); // AppKit's server does this for every request
  registerIssueRoutes(app, deps);
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

afterEach(() => close());

const call = async (method: string, path: string, body?: unknown, user: string | null = ANA) => {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(user ? { "x-forwarded-email": user } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe("issues API", () => {
  it("creates, reads, lists and edits an issue", async () => {
    const created = await call("POST", "/api/issues", { title: "Mart", kind: "model" });
    expect(created).toMatchObject({ status: 201, body: { key: "GR-1", createdBy: ANA, version: 1 } });
    expect((await call("GET", "/api/issues/GR-1")).body).toMatchObject({ title: "Mart" });
    expect((await call("GET", "/api/issues")).body.issues).toHaveLength(1);
    const edited = await call("PATCH", "/api/issues/GR-1", { version: 1, owner: "ben@example.com" });
    expect(edited).toMatchObject({ status: 200, body: { owner: "ben@example.com", version: 2 } });
  });

  it("returns 409 with the current issue when an edit is stale", async () => {
    await call("POST", "/api/issues", { title: "Mart", kind: "model" });
    await call("PATCH", "/api/issues/GR-1", { version: 1, title: "Mine" });
    const stale = await call("PATCH", "/api/issues/GR-1", { version: 1, title: "Theirs" });
    expect(stale).toMatchObject({ status: 409, body: { issue: { title: "Mine" } } });
  });

  it("names the field when input is bad", async () => {
    const bad = await call("POST", "/api/issues", { title: "Mart", kind: "notebook" });
    expect(bad).toMatchObject({ status: 400, body: { field: "kind" } });
  });

  it("never takes identity from the body", async () => {
    const res = await call("POST", "/api/issues", {
      title: "Mart",
      kind: "model",
      createdBy: "eve@example.com",
    });
    expect(res.status).toBe(400);
  });

  it("requires a signed-in user", async () => {
    expect((await call("GET", "/api/issues", undefined, null)).status).toBe(401);
  });

  it("returns 404 for keys that are not issues", async () => {
    expect((await call("GET", "/api/issues/GR-9")).status).toBe(404);
    expect((await call("GET", "/api/issues/drop-table")).status).toBe(404);
  });

  it("refuses to create issues until the analytics repo is configured", async () => {
    deps.analyticsRepo = null;
    expect((await call("POST", "/api/issues", { title: "Mart", kind: "model" })).status).toBe(409);
  });

  it("creates and lists epics, and groups issues under them", async () => {
    const epic = await call("POST", "/api/epics", { title: "Payer timeliness" });
    expect(epic.status).toBe(201);
    const issue = await call("POST", "/api/issues", { title: "Mart", kind: "model", epicId: epic.body.id });
    expect(issue.body.epicTitle).toBe("Payer timeliness");
    expect((await call("GET", "/api/epics")).body.epics).toHaveLength(1);
  });
});

describe("stage moves API", () => {
  it("removes the dev build when an issue moves to done, and only then", async () => {
    const closed: [number, string][] = [];
    deps.onClosed = async (id, user) => {
      closed.push([id, user]);
    };
    await call("POST", "/api/issues", { title: "Mart", kind: "model" });
    await call("POST", "/api/issues/GR-1/stage", { version: 1, to: "requirements" });
    expect(closed).toEqual([]);
    await deps.db.query("update grain.issue set stage = 'review', risk_tier = 'low' where id = 1");
    for (const gate of ["prd_signoff", "approve_design", "accept_evidence", "approve_pull_request"])
      await approveGate(
        deps.db,
        1,
        gate as "prd_signoff",
        ANA,
        "",
        gate === "prd_signoff" ? { requirements: [] } : {},
      );
    const version = (await call("GET", "/api/issues/GR-1")).body.version as number;
    const done = await call("POST", "/api/issues/GR-1/stage", { version, to: "done" });
    expect(done).toMatchObject({ status: 200, body: { stage: "done" } });
    expect(closed).toEqual([[1, ANA]]);
  });

  it("closes the issue even when cleaning up fails", async () => {
    deps.onClosed = async () => {
      throw new Error("runner down");
    };
    await call("POST", "/api/issues", { title: "Mart", kind: "model" });
    await deps.db.query("update grain.issue set stage = 'review', risk_tier = 'low' where id = 1");
    for (const gate of ["prd_signoff", "approve_design", "accept_evidence", "approve_pull_request"])
      await approveGate(
        deps.db,
        1,
        gate as "prd_signoff",
        ANA,
        "",
        gate === "prd_signoff" ? { requirements: [] } : {},
      );
    const version = (await call("GET", "/api/issues/GR-1")).body.version as number;
    expect((await call("POST", "/api/issues/GR-1/stage", { version, to: "done" })).status).toBe(200);
  });

  it("moves an issue and lists its moves", async () => {
    await call("POST", "/api/issues", { title: "Mart", kind: "model" });
    const moved = await call("POST", "/api/issues/GR-1/stage", { version: 1, to: "requirements" });
    expect(moved).toMatchObject({ status: 200, body: { stage: "requirements", version: 2 } });
    const moves = await call("GET", "/api/issues/GR-1/moves");
    expect(moves.body).toMatchObject({
      stage: "requirements",
      moves: [
        { to: "tech_design", direction: "forward", check: { allowed: false } },
        { to: "inbox", direction: "back", check: { allowed: true } },
      ],
    });
  });

  it("returns 422 with the reasons when a rule blocks the move", async () => {
    await call("POST", "/api/issues", { title: "Mart", kind: "model" });
    await call("POST", "/api/issues/GR-1/stage", { version: 1, to: "requirements" });
    const blocked = await call("POST", "/api/issues/GR-1/stage", { version: 2, to: "tech_design" });
    expect(blocked).toMatchObject({
      status: 422,
      body: { reasons: ["The PRD must be signed off before tech design starts."] },
    });
  });

  it("rejects unknown stages and stale versions", async () => {
    await call("POST", "/api/issues", { title: "Mart", kind: "model" });
    expect((await call("POST", "/api/issues/GR-1/stage", { version: 1, to: "shipping" })).body).toMatchObject(
      {
        field: "to",
      },
    );
    await call("POST", "/api/issues/GR-1/stage", { version: 1, to: "requirements" });
    expect((await call("POST", "/api/issues/GR-1/stage", { version: 1, to: "inbox" })).status).toBe(409);
  });

  it("refuses stage changes through the edit endpoint", async () => {
    await call("POST", "/api/issues", { title: "Mart", kind: "model" });
    expect((await call("PATCH", "/api/issues/GR-1", { version: 1, stage: "build" })).status).toBe(400);
  });
});

describe("board activity", () => {
  it("shows the agent at work on an issue with an active run", async () => {
    await call("POST", "/api/issues", { title: "Mart", kind: "model" });
    await call("POST", "/api/issues", { title: "Other", kind: "model" });
    const run = await requestRun(deps.db, { issueId: 1, agent: "build", requestedBy: ANA });
    let list = (await call("GET", "/api/issues")).body.issues as {
      key: string;
      agentActivity: string | null;
    }[];
    expect(list.map((i) => [i.key, i.agentActivity])).toEqual([
      ["GR-1", "build agent: starting"],
      ["GR-2", null],
    ]);
    await runStarted(deps.db, run.id, "build");
    await runProgress(deps.db, run.id, "build", "Building task 2 of 5");
    list = (await call("GET", "/api/issues")).body.issues as { key: string; agentActivity: string | null }[];
    expect(list[0]!.agentActivity).toBe("build agent: Building task 2 of 5");
    await runFinished(deps.db, run.id, "build", { ok: true, summary: "done" });
    list = (await call("GET", "/api/issues")).body.issues as { key: string; agentActivity: string | null }[];
    expect(list[0]!.agentActivity).toBeNull();
  });

  it("names the policy version each issue's latest risk score used (M5 task 9)", async () => {
    await call("POST", "/api/issues", { title: "Mart", kind: "model" });
    await call("POST", "/api/issues", { title: "Other", kind: "model" });
    const score = (sha: string | null) =>
      recordRiskScore(deps.db, {
        issueId: 1,
        tier: "low",
        gates: [],
        reasons: [],
        facts: {},
        policy: { path: ".grain/policy.yml", sha, state: sha ? "valid" : "not_found" },
        trigger: "asked",
        actorType: "user",
        scoredBy: ANA,
      });
    await score("aaaaaaa1");
    await score("bbbbbbb2");
    const list = (await call("GET", "/api/issues")).body.issues as {
      key: string;
      riskPolicy: { sha: string | null; state: string; at: string } | null;
    }[];
    expect(list.map((i) => [i.key, i.riskPolicy?.sha ?? null])).toEqual([
      ["GR-1", "bbbbbbb2"],
      ["GR-2", null],
    ]);
    expect(list[0]!.riskPolicy).toMatchObject({
      path: ".grain/policy.yml",
      state: "valid",
      at: expect.any(String),
    });
    expect(list[1]!.riskPolicy).toBeNull();
  });
});
