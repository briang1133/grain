import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { issueDeployment, recordDeployment } from "./deployments.ts";
import { listEvents } from "./events.ts";
import { createIssue } from "./issues.ts";
import { MIGRATIONS } from "./migrations/index.ts";
import { runMigrations, type SqlClient } from "./runner.ts";

let client: SqlClient;
let issueId: number;
const SHA = "c".repeat(40);

beforeEach(async () => {
  const db = new PGlite();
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
  issueId = (await createIssue(client, "ana@example.com", "acme/a", { title: "Mart", kind: "model" })).id;
});

const record = (status: "waiting" | "running" | "succeeded" | "failed", conclusion: string | null = null) =>
  recordDeployment(client, {
    issueId,
    pullRequest: 7,
    mergeCommit: SHA,
    mergedBy: "octocat",
    mergedAt: "2026-12-19T10:00:00.000Z",
    status,
    conclusion,
    url: status === "waiting" ? null : "https://github.com/acme/a/runs/1",
  });

const types = async () =>
  (await listEvents(client, issueId)).events
    .map((e) => e.type)
    .filter((t) => t !== "issue.created")
    .toReversed();

describe("deployments", () => {
  it("records the merge once and each change of the deploy's status", async () => {
    expect(await issueDeployment(client, issueId)).toBeNull();
    expect((await record("waiting")).status).toBe("waiting");
    await record("waiting");
    await record("running");
    await record("running");
    const done = await record("succeeded", "success");
    expect(done).toMatchObject({
      pullRequest: 7,
      mergeCommit: SHA,
      mergedBy: "octocat",
      status: "succeeded",
      conclusion: "success",
      url: "https://github.com/acme/a/runs/1",
    });
    expect(await types()).toEqual(["pull_request.merged", "deploy.running", "deploy.succeeded"]);
    const events = (await listEvents(client, issueId)).events;
    expect(events[0]).toMatchObject({ actorType: "system", actor: "deploy workflow" });
    expect(events[2]).toMatchObject({ actor: "github", payload: { merged_by: "octocat", commit: SHA } });
  });

  it("never changes a finished deployment", async () => {
    await record("failed", "failure");
    const again = await record("running");
    expect(again).toMatchObject({ status: "failed", conclusion: "failure" });
    expect(await types()).toEqual(["pull_request.merged", "deploy.failed"]);
    expect(await issueDeployment(client, issueId)).toMatchObject({ status: "failed" });
  });

  it("refuses what is not a commit", async () => {
    await expect(
      recordDeployment(client, {
        issueId,
        pullRequest: 7,
        mergeCommit: "main",
        mergedBy: "octocat",
        mergedAt: "2026-12-19T10:00:00.000Z",
        status: "waiting",
        conclusion: null,
        url: null,
      }),
    ).rejects.toThrow();
  });
});
