import { PGlite } from "@electric-sql/pglite";
import type { AssetRef, TestResult } from "@grain/core";
import { beforeEach, describe, expect, it } from "vitest";
import { latestRun, requestRun } from "./agent-runs.ts";
import { createIssue } from "./issues.ts";
import { MIGRATIONS } from "./migrations/index.ts";
import { runMigrations, type SqlClient } from "./runner.ts";
import { latestTestRun, recordTestResults } from "./test-results.ts";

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

const asset: AssetRef = { kind: "model", name: "mart_x", path: "pipelines/mart_x.sql" };
const RESULTS: TestResult[] = [
  { name: "mart_x__pk", asset, requirementId: "R1", passed: true, failingRows: 0, detail: "keys" },
  {
    name: "mart_x__paid",
    asset,
    requirementId: "R2",
    passed: false,
    failingRows: 4,
    detail: "4 rows break it",
  },
  { name: "mart_x__tests_file", asset, requirementId: "", passed: false, detail: "line 3: no requirement" },
];

const record = async (results = RESULTS) => {
  const run = await requestRun(client, { issueId, agent: "test", requestedBy: ANA });
  await recordTestResults(client, {
    agentRunId: run.id,
    issueId,
    agent: "test",
    target: "workspace.grain_dev_gr_1",
    results,
    outcome: { passed: 1, failed: ["mart_x__paid"] },
  });
  return run.id;
};

describe("test results", () => {
  it("records a run's results with one audit event, and reads back the newest run's", async () => {
    expect(await latestTestRun(client, issueId)).toBeNull();
    await record([RESULTS[0]!]);
    const second = await record();
    const latest = await latestTestRun(client, issueId);
    expect(latest?.agentRunId).toBe(second);
    expect(latest?.target).toBe("workspace.grain_dev_gr_1");
    expect(latest?.results).toEqual([
      {
        assetKind: "model",
        assetName: "mart_x",
        name: "mart_x__pk",
        requirementId: "R1",
        passed: true,
        failingRows: 0,
        detail: "keys",
      },
      {
        assetKind: "model",
        assetName: "mart_x",
        name: "mart_x__paid",
        requirementId: "R2",
        passed: false,
        failingRows: 4,
        detail: "4 rows break it",
      },
      {
        assetKind: "model",
        assetName: "mart_x",
        name: "mart_x__tests_file",
        requirementId: "",
        passed: false,
        failingRows: null,
        detail: "line 3: no requirement",
      },
    ]);
    const { rows } = await db.query<{
      actor: string;
      agent_run_id: number;
      payload: Record<string, unknown>;
    }>("select actor, agent_run_id, payload from grain.event where type = 'tests.recorded' order by id");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      actor: "test",
      payload: { target: "workspace.grain_dev_gr_1", tests: 3, passed: 1, failed: ["mart_x__paid"] },
    });
  });

  it("records a run's results only once", async () => {
    const runId = await record();
    await expect(
      recordTestResults(client, {
        agentRunId: runId,
        issueId,
        agent: "test",
        target: "workspace.grain_dev_gr_1",
        results: RESULTS,
        outcome: {},
      }),
    ).rejects.toThrow("has already recorded its test results");
    expect((await latestTestRun(client, issueId))?.results).toHaveLength(3);
  });

  it("refuses a requirement that is not an ID", async () => {
    await expect(record([{ ...RESULTS[0]!, requirementId: "R1; drop" }])).rejects.toThrow();
  });

  it("finds an agent's newest run on an issue", async () => {
    expect(await latestRun(client, issueId, "build")).toBeNull();
    await requestRun(client, { issueId, agent: "build", requestedBy: ANA });
    const second = await requestRun(client, { issueId, agent: "build", requestedBy: ANA });
    await requestRun(client, { issueId, agent: "test", requestedBy: ANA });
    expect((await latestRun(client, issueId, "build"))?.id).toBe(second.id);
  });
});
