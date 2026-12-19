import type { AddressInfo } from "node:net";
import { createIssue, listEvents, recordPublishedEvidence, type SqlClient } from "@grain/db";
import type { CheckRun, Merge, PullRequests } from "@grain/github";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEPLOY_CHECK, deployStatus, registerDeploymentRoutes, SYNC_EVERY_MS } from "./deployment-api.ts";
import { memoryDatabase } from "./testing.ts";

const ANA = "ana@example.com";
const SHA = "d".repeat(40);
let base: string;
let close: () => void;
let client: SqlClient;
let merge: Merge;
let run: CheckRun | null;
let asked: string[];
let clock: number;

const askMerge = async (n: number) => {
  asked.push(`merge ${n}`);
  return merge;
};
const pulls: PullRequests = {
  merge: askMerge,
  checkRun: async (commit, name) => {
    asked.push(`check ${commit.slice(0, 3)} ${name}`);
    return run;
  },
  findOpen: async () => null,
  open: async () => {
    throw new Error("never");
  },
  update: async () => {
    throw new Error("never");
  },
  files: async () => [],
  comment: async () => {
    throw new Error("never");
  },
};

const running = (conclusion: string | null): CheckRun => ({
  name: DEPLOY_CHECK,
  status: conclusion ? "completed" : "in_progress",
  conclusion,
  url: "https://github.com/acme/analytics/actions/runs/9/job/1",
  startedAt: "2026-12-19T10:01:00Z",
  completedAt: conclusion ? "2026-12-19T10:04:00Z" : null,
});

beforeEach(async () => {
  client = (await memoryDatabase()).client;
  merge = { merged: false, commit: null, by: null, at: null };
  run = null;
  asked = [];
  clock = 1_000_000;
  pulls.merge = askMerge;
  const app = express();
  registerDeploymentRoutes(app, {
    db: client,
    databaseReady: () => true,
    pullRequests: () => pulls,
    now: () => clock,
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
  await createIssue(client, ANA, "acme/analytics", { title: "Payer mart", kind: "model" });
});
afterEach(() => close());

const get = async (key = "GR-1", user: string | null = ANA) => {
  const res = await fetch(`${base}/api/issues/${key}/deployment`, {
    headers: user ? { "x-forwarded-email": user } : {},
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const publish = () =>
  recordPublishedEvidence(client, {
    issueId: 1,
    by: ANA,
    pullRequest: {
      number: 7,
      url: "https://github.com/acme/analytics/pull/7",
      head: "grain/gr-1",
      base: "main",
    },
    opened: true,
    evidenceCommit: "e".repeat(40),
    runs: { build: 1, test: 2, diff: 3 },
  });
const later = () => (clock += SYNC_EVERY_MS + 1);

describe("the prod deployment", () => {
  it("says what a check run means for the deploy", () => {
    expect(deployStatus(null)).toEqual({ status: "waiting", conclusion: null });
    expect(deployStatus(running(null))).toEqual({ status: "running", conclusion: null });
    expect(deployStatus(running("success"))).toEqual({ status: "succeeded", conclusion: "success" });
    expect(deployStatus(running("cancelled"))).toEqual({ status: "failed", conclusion: "cancelled" });
  });

  it("asks GitHub nothing before there is a pull request", async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).toMatchObject({
      pullRequest: null,
      merged: null,
      deployment: null,
      check: "Deploy to prod",
    });
    expect(asked).toEqual([]);
  });

  it("follows the merge and the deploy workflow to the end, and records each on the issue", async () => {
    await publish();
    expect((await get()).body).toMatchObject({ merged: false, deployment: null });
    // Within the sync interval GitHub is not asked again.
    await get();
    expect(asked).toEqual(["merge 7"]);

    merge = { merged: true, commit: SHA, by: "octocat", at: "2026-12-19T10:00:00Z" };
    later();
    expect((await get()).body.deployment).toMatchObject({
      status: "waiting",
      mergedBy: "octocat",
      url: null,
    });
    run = running(null);
    later();
    expect((await get()).body.deployment).toMatchObject({ status: "running" });
    run = running("success");
    later();
    const done = (await get()).body;
    expect(done).toMatchObject({
      merged: true,
      deployment: { status: "succeeded", conclusion: "success", mergeCommit: SHA, url: running(null).url },
    });
    // A finished deployment is read from Lakebase only.
    const before = asked.length;
    later();
    await get();
    expect(asked.length).toBe(before);
    const types = (await listEvents(client, 1)).events.map((e) => e.type);
    expect(types.slice(0, 3)).toEqual(["deploy.succeeded", "deploy.running", "pull_request.merged"]);
  });

  it("records a failed deploy with GitHub's conclusion", async () => {
    await publish();
    merge = { merged: true, commit: SHA, by: "octocat", at: "2026-12-19T10:00:00Z" };
    run = running("failure");
    expect((await get()).body.deployment).toMatchObject({ status: "failed", conclusion: "failure" });
  });

  it("says why when GitHub cannot be asked", async () => {
    await publish();
    pulls.merge = async () => {
      throw new Error("Could not read pull request #7 (HTTP 403).");
    };
    const { body } = await get();
    expect(body.warning).toContain("HTTP 403");
    expect(body.merged).toBeNull();
  });

  it("needs a signed-in person and a real issue", async () => {
    expect((await get("GR-1", null)).status).toBe(401);
    expect((await get("GR-99")).status).toBe(404);
  });
});
