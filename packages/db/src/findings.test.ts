import { PGlite } from "@electric-sql/pglite";
import type { DiffResult } from "@grain/core";
import { beforeEach, describe, expect, it } from "vitest";
import { requestRun, runFinished, runStarted } from "./agent-runs.ts";
import { recordDiffResults } from "./data-diffs.ts";
import { latestFindings, recordFindings, standardsGateRefusal, type NewFinding } from "./findings.ts";
import { approveGate } from "./gates.ts";
import { createIssue } from "./issues.ts";
import { MIGRATIONS } from "./migrations/index.ts";
import { runMigrations, type SqlClient } from "./runner.ts";
import { recordTestResults } from "./test-results.ts";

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

const FINDING: NewFinding = {
  assetKind: "model",
  assetName: "mart_x",
  path: "pipelines/mart_x.sql",
  line: 12,
  rule: "sql-style/keywords-upper",
  quote: "select a,",
  message: "select is lower case.",
  fix: "Write SELECT.",
};

const standardsRun = async (findings: NewFinding[] | null, ok = true) => {
  const run = await requestRun(client, { issueId, agent: "standards", requestedBy: ANA });
  await runStarted(client, run.id, "standards");
  if (findings)
    await recordFindings(client, {
      agentRunId: run.id,
      issueId,
      agent: "standards",
      gate: "standards",
      findings,
      outcome: { skills: ["sql-style"] },
    });
  await runFinished(
    client,
    run.id,
    "standards",
    ok ? { ok: true, summary: "Done" } : { ok: false, error: "No" },
  );
  return run.id;
};

describe("findings", () => {
  it("records a run's findings with one audit event, in file and line order", async () => {
    const id = await standardsRun([
      FINDING,
      { ...FINDING, line: 3, rule: "sql-style/no-select-star", fix: "" },
      { ...FINDING, path: "tests/models/mart_x.sql", line: null },
    ]);
    const latest = await latestFindings(client, issueId, "standards", "standards");
    expect(latest!.agentRunId).toBe(id);
    expect(latest!.findings.map((f) => `${f.path}:${f.line}`)).toEqual([
      "pipelines/mart_x.sql:3",
      "pipelines/mart_x.sql:12",
      "tests/models/mart_x.sql:null",
    ]);
    expect(latest!.findings[1]).toMatchObject(FINDING);
    const { rows } = await client.query<{ type: string; payload: Record<string, unknown> }>(
      "select type, payload from grain.event where agent_run_id = $1 and type = 'findings.recorded'",
      [id],
    );
    expect(rows).toEqual([
      { type: "findings.recorded", payload: { gate: "standards", findings: 3, skills: ["sql-style"] } },
    ]);
  });

  it("refuses to record a run twice, even when it found nothing", async () => {
    const run = await requestRun(client, { issueId, agent: "standards", requestedBy: ANA });
    const input = {
      agentRunId: run.id,
      issueId,
      agent: "standards",
      gate: "standards" as const,
      findings: [],
      outcome: {},
    };
    expect(await recordFindings(client, input)).toBe(0);
    await expect(recordFindings(client, { ...input, findings: [FINDING] })).rejects.toThrow(
      `Agent run ${run.id} has already recorded its findings.`,
    );
  });

  it("reads the newest successful run, which may have found nothing", async () => {
    expect(await latestFindings(client, issueId, "standards", "standards")).toBeNull();
    await standardsRun([FINDING]);
    const clean = await standardsRun([]);
    await standardsRun(null, false);
    expect(await latestFindings(client, issueId, "standards", "standards")).toMatchObject({
      agentRunId: clean,
      findings: [],
    });
  });

  it("keeps the gate to the known ones", async () => {
    const run = await requestRun(client, { issueId, agent: "standards", requestedBy: ANA });
    await expect(
      recordFindings(client, {
        agentRunId: run.id,
        issueId,
        agent: "standards",
        gate: "style" as "standards",
        findings: [FINDING],
        outcome: {},
      }),
    ).rejects.toThrow();
  });
});

describe("standards gate", () => {
  const asset = { kind: "model" as const, name: "mart_x", path: "pipelines/mart_x.sql" };
  const finished = async (agent: string) => {
    const run = await requestRun(client, { issueId, agent, requestedBy: ANA });
    await runStarted(client, run.id, agent);
    if (agent === "test")
      await recordTestResults(client, {
        agentRunId: run.id,
        issueId,
        agent,
        target: "w.s",
        results: [{ name: "pk", asset, requirementId: "R1", passed: true }],
        outcome: {},
      });
    if (agent === "data-diff")
      await recordDiffResults(client, {
        agentRunId: run.id,
        issueId,
        agent,
        baseTarget: "w.s_base",
        target: "w.s",
        results: [{ asset, status: "new" } as DiffResult],
        outcome: {},
      });
    await runFinished(client, run.id, agent, { ok: true, summary: "Done" });
  };

  it("waits for the data diff, as Verify's gates run in order", async () => {
    await approveGate(client, issueId, "prd_signoff", ANA, "", {
      requirements: [{ id: "R1", text: "Keys", acceptance: "" }],
    });
    expect(await standardsGateRefusal(client, issueId)).toBe(
      "Build with the agent first: the standards are checked once a build succeeds.",
    );
    await finished("build");
    await finished("test");
    expect(await standardsGateRefusal(client, issueId)).toBe(
      "Compare with main first: the standards are checked once the data diff has run.",
    );
    await finished("data-diff");
    expect(await standardsGateRefusal(client, issueId)).toBeNull();
  });
});
