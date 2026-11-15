import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { clearGates, lastPrdSignOff } from "./gates.ts";
import { createIssue } from "./issues.ts";
import { MIGRATIONS } from "./migrations/index.ts";
import { runMigrations, type SqlClient } from "./runner.ts";
import { approvedGates } from "./stages.ts";

const ANA = "ana@example.com";
let db: PGlite;
let client: SqlClient;
let issueId: number;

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
  issueId = (await createIssue(client, ANA, "acme/analytics", { title: "Mart", kind: "model" })).id;
});

const approve = (gate: string, snapshot: unknown = null) =>
  db.query(
    "insert into grain.gate (issue_id, gate_type, decision, actor_type, decided_by, snapshot) values ($1, $2, 'approved', 'user', $3, $4)",
    [issueId, gate, ANA, snapshot === null ? null : JSON.stringify(snapshot)],
  );

describe("PRD sign-off baseline", () => {
  it("is the requirements as last signed off, even after the sign-off was cleared", async () => {
    expect(await lastPrdSignOff(client, issueId)).toBeNull();
    const requirements = [{ id: "R1", text: "t", acceptance: "a" }];
    await approve("prd_signoff", { requirements });
    await clearGates(client, issueId, ["prd_signoff"], ANA, "R1 changed after sign-off");
    expect(await lastPrdSignOff(client, issueId)).toMatchObject({ requirements, decidedBy: ANA });
  });
});

describe("clearing gates", () => {
  it("clears only approved gates, with the reason, and logs one event", async () => {
    await approve("prd_signoff");
    await approve("approve_design");
    const cleared = await clearGates(
      client,
      issueId,
      ["prd_signoff", "approve_design", "accept_evidence"],
      ANA,
      "R2 changed after sign-off",
      { changed: ["R2"] },
    );
    expect(cleared).toEqual(["approve_design", "prd_signoff"]);
    expect(await approvedGates(client, issueId)).toEqual(new Set());
    const { rows } = await db.query(
      "select actor, type, payload from grain.event where type = 'gates.cleared'",
    );
    expect(rows).toEqual([
      {
        actor: ANA,
        type: "gates.cleared",
        payload: {
          gates: ["approve_design", "prd_signoff"],
          reason: "R2 changed after sign-off",
          changed: ["R2"],
        },
      },
    ]);
  });

  it("writes nothing when nothing is approved", async () => {
    expect(await clearGates(client, issueId, ["approve_design"], ANA, "x")).toEqual([]);
    const { rows } = await db.query(
      "select count(*)::int as n from grain.event where type = 'gates.cleared'",
    );
    expect(rows).toEqual([{ n: 0 }]);
  });
});
