import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { createIssue } from "./issues.ts";
import { MIGRATIONS } from "./migrations/index.ts";
import { runMigrations, type SqlClient } from "./runner.ts";
import { approvedGates, moveIssue, stageMoves } from "./stages.ts";

const ANA = "ana@example.com";
let db: PGlite;
let client: SqlClient;

beforeEach(async () => {
  db = new PGlite();
  client = {
    query: async <T>(text: string, params?: unknown[]) => {
      if (params === undefined && text.includes(";")) {
        await db.exec(text);
        return { rows: [] as T[] };
      }
      return { rows: (await db.query<T>(text, params)).rows };
    },
  };
  await runMigrations(client, MIGRATIONS);
});

// Gate decisions are recorded through the API in issue #21; tests write them directly.
const decide = (issueId: number, gate: string, decision: "approved" | "cleared") =>
  db.query(
    "insert into grain.gate (issue_id, gate_type, decision, actor_type, decided_by) values ($1, $2, $3, 'user', $4)",
    [issueId, gate, decision, ANA],
  );

const newIssue = () => createIssue(client, ANA, "acme/analytics", { title: "Mart", kind: "model" });

describe("moving issues", () => {
  it("moves forward, bumps the version and logs the move", async () => {
    const { id } = await newIssue();
    const result = await moveIssue(client, ANA, id, 1, "requirements");
    expect(result).toMatchObject({ state: "moved", issue: { stage: "requirements", version: 2 } });
    const { rows } = await db.query(
      "select actor, type, payload from grain.event where type = 'issue.stage_changed'",
    );
    expect(rows).toEqual([
      {
        actor: ANA,
        type: "issue.stage_changed",
        payload: { from: "inbox", to: "requirements", cleared_gates: [] },
      },
    ]);
  });

  it("blocks tech design until the PRD is signed off, and writes nothing", async () => {
    const { id } = await newIssue();
    await moveIssue(client, ANA, id, 1, "requirements");
    expect(await moveIssue(client, ANA, id, 2, "tech_design")).toMatchObject({
      state: "blocked",
      reasons: ["The PRD must be signed off before tech design starts."],
    });
    await decide(id, "prd_signoff", "approved");
    expect(await moveIssue(client, ANA, id, 2, "tech_design")).toMatchObject({ state: "moved" });
  });

  it("blocks build for a high-risk issue until the design is approved", async () => {
    const { id } = await newIssue();
    await decide(id, "prd_signoff", "approved");
    await moveIssue(client, ANA, id, 1, "requirements");
    await moveIssue(client, ANA, id, 2, "tech_design");
    expect((await moveIssue(client, ANA, id, 3, "build")).state).toBe("blocked");
    await decide(id, "approve_design", "approved");
    expect((await moveIssue(client, ANA, id, 3, "build")).state).toBe("moved");
  });

  it("uses each gate's newest decision", async () => {
    const { id } = await newIssue();
    await decide(id, "prd_signoff", "approved");
    await decide(id, "prd_signoff", "cleared");
    expect(await approvedGates(client, id)).toEqual(new Set());
    await decide(id, "prd_signoff", "approved");
    expect(await approvedGates(client, id)).toEqual(new Set(["prd_signoff"]));
  });

  it("clears sign-offs and approvals when work is sent back, with history kept", async () => {
    const { id } = await newIssue();
    await decide(id, "prd_signoff", "approved");
    await moveIssue(client, ANA, id, 1, "requirements");
    await moveIssue(client, ANA, id, 2, "tech_design");
    await decide(id, "approve_design", "approved");
    await moveIssue(client, ANA, id, 3, "build");

    await moveIssue(client, ANA, id, 4, "tech_design");
    expect(await approvedGates(client, id)).toEqual(new Set(["prd_signoff"]));
    await moveIssue(client, ANA, id, 5, "requirements");
    expect(await approvedGates(client, id)).toEqual(new Set());

    const gates = await db.query("select gate_type, decision, reason from grain.gate order by id");
    expect(gates.rows.slice(2)).toEqual([
      { gate_type: "approve_design", decision: "cleared", reason: "Sent back to tech_design" },
      { gate_type: "prd_signoff", decision: "cleared", reason: "Sent back to requirements" },
    ]);
    const { rows } = await db.query<{ payload: { cleared_gates: string[] } }>(
      "select payload from grain.event where type = 'issue.stage_changed' order by id",
    );
    expect(rows.map((r) => r.payload.cleared_gates)).toEqual([
      [],
      [],
      [],
      ["approve_design"],
      ["prd_signoff"],
    ]);
  });

  it("refuses a move made against an old version", async () => {
    const { id } = await newIssue();
    await moveIssue(client, ANA, id, 1, "requirements");
    expect((await moveIssue(client, ANA, id, 1, "inbox")).state).toBe("conflict");
  });

  it("lists the moves a person can make", async () => {
    const { id } = await newIssue();
    await moveIssue(client, ANA, id, 1, "requirements");
    const issue = (await moveIssue(client, ANA, id, 2, "inbox")) as {
      issue: Parameters<typeof stageMoves>[1];
    };
    const moves = await stageMoves(client, issue.issue);
    expect(moves.map((m) => m.to)).toEqual(["requirements"]);
  });

  it("keeps gate decisions append-only", async () => {
    const { id } = await newIssue();
    await decide(id, "prd_signoff", "approved");
    await expect(db.query("update grain.gate set decision = 'cleared'")).rejects.toThrow("append-only");
    await expect(db.query("delete from grain.gate")).rejects.toThrow("append-only");
  });
});
