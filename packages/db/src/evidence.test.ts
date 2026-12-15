import { PGlite } from "@electric-sql/pglite";
import type { DiffResult } from "@grain/core";
import { beforeEach, describe, expect, it } from "vitest";
import { requestRun, runFinished, runStarted } from "./agent-runs.ts";
import { recordDiffResults } from "./data-diffs.ts";
import { evidenceRuns, issuePullRequest, recordPublishedEvidence, runIds } from "./evidence.ts";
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
  await approveGate(client, issueId, "prd_signoff", ANA, "", {
    requirements: [{ id: "R1", text: "Keys", acceptance: "" }],
  });
});

const asset = { kind: "model" as const, name: "mart_x", path: "pipelines/mart_x.sql" };
const finished = async (agent: string, ok = true) => {
  const run = await requestRun(client, { issueId, agent, requestedBy: ANA });
  await runStarted(client, run.id, agent);
  if (agent === "test" && ok)
    await recordTestResults(client, {
      agentRunId: run.id,
      issueId,
      agent,
      target: "w.s",
      results: [{ name: "pk", asset, requirementId: "R1", passed: true }],
      outcome: {},
    });
  if (agent === "data-diff" && ok)
    await recordDiffResults(client, {
      agentRunId: run.id,
      issueId,
      agent,
      baseTarget: "w.s_base",
      target: "w.s",
      results: [{ asset, status: "new" } as DiffResult],
      outcome: {},
    });
  await runFinished(client, run.id, agent, ok ? { ok: true, summary: "Done" } : { ok: false, error: "No" });
  return run.id;
};
const reason = async () => {
  const r = await evidenceRuns(client, issueId);
  return r.ok ? null : r.reason;
};

describe("evidence readiness", () => {
  it("needs a build, then tests that pass, then a data diff, each after the one before", async () => {
    expect(await reason()).toBe("Build with the agent first: the evidence is written once a build succeeds.");
    const build = await finished("build");
    expect(await reason()).toBe("Run the tests first: the evidence is written once the tests pass.");
    const test = await finished("test");
    expect(await reason()).toBe(
      "Compare with main first: the evidence is written once the data diff has run.",
    );
    await finished("data-diff", false);
    expect(await reason()).toBe("The latest data diff failed. Compare with main again.");
    const diff = await finished("data-diff");
    const ready = await evidenceRuns(client, issueId);
    expect(ready.ok && runIds(ready.runs)).toEqual({ build, test, diff });

    // A new test run makes the diff stale; a rebuild makes the tests stale.
    await finished("test");
    expect(await reason()).toBe("Compare with main again: the tests ran again after the last data diff.");
    await finished("build");
    expect(await reason()).toBe("Run the tests again: the models were rebuilt after the last test run.");
  });
});

describe("published evidence", () => {
  it("records the pull request with an audit event, and updates it when published again", async () => {
    expect(await issuePullRequest(client, issueId)).toBeNull();
    const pr = { number: 7, url: "https://github.com/acme/a/pull/7", head: "grain/gr-1", base: "main" };
    await recordPublishedEvidence(client, {
      issueId,
      by: ANA,
      pullRequest: pr,
      opened: true,
      evidenceCommit: "c1",
      runs: { build: 1, test: 2, diff: 3 },
    });
    await recordPublishedEvidence(client, {
      issueId,
      by: "bo@example.com",
      pullRequest: pr,
      opened: false,
      evidenceCommit: "c2",
      runs: { build: 1, test: 4, diff: 5 },
    });
    expect(await issuePullRequest(client, issueId)).toMatchObject({
      number: 7,
      openedBy: ANA,
      publishedBy: "bo@example.com",
      evidenceCommit: "c2",
    });
    const { rows } = await db.query<{ actor: string; payload: Record<string, unknown> }>(
      "select actor, payload from grain.event where type = 'evidence.published' order by id",
    );
    expect(rows.map((r) => [r.actor, r.payload.opened, r.payload.commit])).toEqual([
      [ANA, true, "c1"],
      ["bo@example.com", false, "c2"],
    ]);
  });
});
