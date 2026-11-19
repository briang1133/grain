import { PGlite } from "@electric-sql/pglite";
import type { DiffResult } from "@grain/core";
import { beforeEach, describe, expect, it } from "vitest";
import { requestRun } from "./agent-runs.ts";
import { latestDiffRun, recordDiffResults } from "./data-diffs.ts";
import { createIssue } from "./issues.ts";
import { MIGRATIONS } from "./migrations/index.ts";
import { runMigrations, type SqlClient } from "./runner.ts";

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
  issueId = (await createIssue(client, ANA, "acme/a", { title: "Mart", kind: "model" })).id;
});

const RESULT: DiffResult = {
  asset: { kind: "model", name: "mart_x", path: "pipelines/mart_x.sql" },
  status: "compared",
  keys: ["payer_id", "month"],
  baseRows: 1793,
  issueRows: 1793,
  added: 0,
  removed: 0,
  changed: 1105,
  unchanged: 688,
  duplicateKeys: { base: 0, issue: 0 },
  columns: [{ name: "paid_claim_count", changed: 1105, baseTotal: 64298, issueTotal: 74179, on: "both" }],
  periodColumn: "month",
  periods: [{ period: "2025-01-01", totals: [{ column: "paid_claim_count", base: 10, issue: 12 }] }],
  examples: { added: [], removed: [], changed: ["payer_id=P1, month=2025-01-01"], duplicate: [] },
};

const record = async (results: DiffResult[]) => {
  const run = await requestRun(client, { issueId, agent: "data-diff", requestedBy: ANA });
  await recordDiffResults(client, {
    agentRunId: run.id,
    issueId,
    agent: "data-diff",
    baseTarget: "workspace.grain_dev_gr_1_base",
    target: "workspace.grain_dev_gr_1",
    results,
    outcome: { summary: ["mart_x changed"] },
  });
  return run.id;
};

describe("data diffs", () => {
  it("records a run's comparisons with one audit event, and reads back the newest run's whole results", async () => {
    expect(await latestDiffRun(client, issueId)).toBeNull();
    await record([{ ...RESULT, status: "new" }]);
    const second = await record([RESULT]);
    const latest = await latestDiffRun(client, issueId);
    expect(latest).toMatchObject({
      agentRunId: second,
      baseTarget: "workspace.grain_dev_gr_1_base",
      target: "workspace.grain_dev_gr_1",
      results: [RESULT],
    });
    const { rows } = await db.query<{ actor: string; payload: Record<string, unknown> }>(
      "select actor, payload from grain.event where type = 'diff.recorded' order by id",
    );
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      actor: "data-diff",
      payload: { models: 1, summary: ["mart_x changed"] },
    });
  });

  it("records a run's comparisons only once", async () => {
    const runId = await record([RESULT]);
    await expect(
      recordDiffResults(client, {
        agentRunId: runId,
        issueId,
        agent: "data-diff",
        baseTarget: "b.s",
        target: "t.s",
        results: [RESULT],
        outcome: {},
      }),
    ).rejects.toThrow("has already recorded its data diff");
  });
});
