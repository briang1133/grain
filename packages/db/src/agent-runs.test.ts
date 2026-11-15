import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import {
  activeRuns,
  getRun,
  listRuns,
  requestRun,
  runFinished,
  runLost,
  runProgress,
  runQueued,
  runStarted,
} from "./agent-runs.ts";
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

const events = async () =>
  (
    await db.query<{
      agent_run_id: number;
      actor_type: string;
      actor: string;
      type: string;
      payload: Record<string, unknown>;
    }>(
      "select agent_run_id, actor_type, actor, type, payload from grain.event where agent_run_id is not null order by id",
    )
  ).rows;

describe("agent runs", () => {
  it("goes requested, queued, running, progress, succeeded, with an audit event for each step", async () => {
    const run = await requestRun(client, { issueId, agent: "build", requestedBy: ANA });
    expect(run).toMatchObject({ status: "requested", agent: "build", requestedBy: ANA });
    expect(await runQueued(client, run.id, 4242)).toMatchObject({ status: "queued", jobRunId: 4242 });
    expect(await runStarted(client, run.id, "build")).toMatchObject({ status: "running" });
    expect(await runProgress(client, run.id, "build", "Building task 2 of 5")).toMatchObject({
      summary: "Building task 2 of 5",
    });
    const done = await runFinished(client, run.id, "build", { ok: true, summary: "Built 2 models" });
    expect(done).toMatchObject({ status: "succeeded", summary: "Built 2 models" });
    expect(done!.finishedAt).not.toBeNull();

    expect((await events()).map((e) => [e.actor_type, e.actor, e.type])).toEqual([
      ["user", ANA, "agent.run_requested"],
      ["system", "grain", "agent.run_queued"],
      ["agent", "build", "agent.run_started"],
      ["agent", "build", "agent.progress"],
      ["agent", "build", "agent.run_succeeded"],
    ]);
    expect((await events()).every((e) => e.agent_run_id === run.id && e.payload.agent === "build")).toBe(
      true,
    );
  });

  it("refuses steps out of order and writes nothing for them", async () => {
    const run = await requestRun(client, { issueId, agent: "build", requestedBy: ANA });
    expect(await runProgress(client, run.id, "build", "too early")).toBeNull();
    expect(await runFinished(client, run.id, "build", { ok: true, summary: "x" })).toBeNull();
    await runStarted(client, run.id, "build");
    await runFinished(client, run.id, "build", { ok: true, summary: "done" });
    expect(await runStarted(client, run.id, "build")).toBeNull();
    expect(await runFinished(client, run.id, "build", { ok: false, error: "late" })).toBeNull();
    expect((await events()).map((e) => e.type)).toEqual([
      "agent.run_requested",
      "agent.run_started",
      "agent.run_succeeded",
    ]);
  });

  it("records failures from the worker or from the app, and clips long text", async () => {
    const a = await requestRun(client, { issueId, agent: "build", requestedBy: ANA });
    await runStarted(client, a.id, "build");
    expect(await runFinished(client, a.id, "build", { ok: false, error: "x".repeat(5000) })).toMatchObject({
      status: "failed",
    });
    expect((await getRun(client, a.id))!.error!.length).toBe(4000);
    const b = await requestRun(client, { issueId, agent: "test", requestedBy: ANA });
    expect(await runLost(client, b.id, "The job run was cancelled.")).toMatchObject({
      status: "failed",
      error: "The job run was cancelled.",
    });
  });

  it("shows each issue's newest active run for the board, and lists runs newest first", async () => {
    const other = (await createIssue(client, ANA, "acme/a", { title: "Other", kind: "model" })).id;
    const old = await requestRun(client, { issueId, agent: "design", requestedBy: ANA });
    await runStarted(client, old.id, "design");
    await runFinished(client, old.id, "design", { ok: true, summary: "TRD drafted" });
    const current = await requestRun(client, { issueId, agent: "build", requestedBy: ANA });
    await runStarted(client, current.id, "build");
    await runProgress(client, current.id, "build", "Building task 4 of 6");
    const active = await activeRuns(client);
    expect([...active.keys()]).toEqual([issueId]);
    expect(active.get(issueId)).toMatchObject({ agent: "build", summary: "Building task 4 of 6" });
    expect(active.has(other)).toBe(false);
    expect((await listRuns(client, issueId)).map((r) => r.agent)).toEqual(["build", "design"]);
  });

  it("refuses agent names that are not names", async () => {
    await expect(requestRun(client, { issueId, agent: "../x", requestedBy: ANA })).rejects.toThrow(
      /not an agent name/,
    );
  });
});
