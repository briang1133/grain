import type { AddressInfo } from "node:net";
import type { DiffResult } from "@grain/core";
import {
  approveGate,
  createIssue,
  recordDiffResults,
  recordFindings,
  recordTestResults,
  requestRun,
  runFinished,
  runStarted,
  type SqlClient,
} from "@grain/db";
import type { PullRequest, PullRequests } from "@grain/github";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerEvidenceRoutes } from "./evidence-api.ts";
import { memoryDatabase, memoryRepo } from "./testing.ts";

const ANA = "ana@example.com";
let base: string;
let close: () => void;
let client: SqlClient;
let git: ReturnType<typeof memoryRepo>;
let prs: PullRequest[];
let updates: { number: number; body?: string }[];
let reviewsStarted: [number, string][];

const pulls: PullRequests = {
  merge: async () => ({ merged: false, commit: null, by: null, at: null }),
  checkRun: async () => null,
  findOpen: async (head) => prs.find((p) => p.head === head && p.state === "open") ?? null,
  open: async (r) => {
    const pr: PullRequest = {
      number: prs.length + 7,
      url: `https://github.com/acme/analytics/pull/${prs.length + 7}`,
      state: "open",
      merged: false,
      head: r.head,
      base: r.base,
      title: r.title,
    };
    prs.push({ ...pr, body: r.body } as PullRequest);
    return pr;
  },
  update: async (number, changes) => {
    updates.push({ number, ...changes });
    return prs.find((p) => p.number === number)!;
  },
  files: async () => [],
  comment: async () => ({ id: 1, url: "u", inline: true }),
};

beforeEach(async () => {
  const mem = await memoryDatabase();
  client = mem.client;
  git = memoryRepo();
  prs = [];
  updates = [];
  reviewsStarted = [];
  const app = express();
  registerEvidenceRoutes(app, {
    db: client,
    databaseReady: () => true,
    specsDir: async () => "specs",
    specRepo: () => git.repo,
    pullRequests: () => pulls,
    defaultBranch: async () => "main",
    onPublished: async (id, user) => {
      reviewsStarted.push([id, user]);
      return null;
    },
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
  await createIssue(client, ANA, "acme/analytics", { title: "Payer mart", kind: "model" });
  await approveGate(client, 1, "prd_signoff", ANA, "", {
    requirements: [{ id: "R1", text: "One row per payer and month", acceptance: "" }],
  });
});

afterEach(() => close());

const call = async (method: string, path: string) => {
  const res = await fetch(base + path, { method, headers: { "x-forwarded-email": ANA } });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

const asset = { kind: "model" as const, name: "mart_x", path: "pipelines/mart_x.sql" };
const finished = async (agent: string) => {
  const run = await requestRun(client, { issueId: 1, agent, requestedBy: ANA });
  await runStarted(client, run.id, agent);
  if (agent === "test")
    await recordTestResults(client, {
      agentRunId: run.id,
      issueId: 1,
      agent,
      target: "workspace.grain_dev_gr_1",
      results: [
        { name: "mart_x__pk", asset, requirementId: "R1", passed: true, failingRows: 0, detail: "keys" },
      ],
      outcome: {},
    });
  if (agent === "data-diff")
    await recordDiffResults(client, {
      agentRunId: run.id,
      issueId: 1,
      agent,
      baseTarget: "workspace.grain_dev_gr_1_base",
      target: "workspace.grain_dev_gr_1",
      results: [
        {
          asset,
          status: "new",
          keys: ["k"],
          baseRows: null,
          issueRows: 12,
          added: 12,
          removed: 0,
          changed: 0,
          unchanged: 0,
          duplicateKeys: { base: 0, issue: 0 },
          columns: [],
          periodColumn: null,
          periods: [],
          examples: { added: [], removed: [], changed: [], duplicate: [] },
        } satisfies DiffResult,
      ],
      outcome: {},
    });
  if (agent === "sensitive-data")
    await recordFindings(client, {
      agentRunId: run.id,
      issueId: 1,
      agent,
      gate: "sensitive_data",
      findings: [],
      outcome: {},
    });
  await runFinished(client, run.id, agent, { ok: true, summary: `${agent} done` });
  return run.id;
};
/** The data diff, then a clean sensitive data scan (M5 task 7). */
const diffed = async () => {
  const id = await finished("data-diff");
  await finished("sensitive-data");
  return id;
};
const accept = async (runs: { build: number; test: number; diff: number }) =>
  approveGate(client, 1, "accept_evidence", ANA, "", { runs, required: true }, true);

describe("the evidence pack", () => {
  it("waits for the build, tests and data diff, then for acceptance on a high-risk issue", async () => {
    expect((await call("GET", "/api/issues/GR-1/evidence")).body).toMatchObject({
      blocked: "Build with the agent first: the evidence is written once a build succeeds.",
      markdown: null,
      pullRequest: null,
    });
    expect((await call("POST", "/api/issues/GR-1/evidence/publish")).status).toBe(409);
    const runs = {
      build: await finished("build"),
      test: await finished("test"),
      diff: await diffed(),
    };
    const view = (await call("GET", "/api/issues/GR-1/evidence")).body;
    expect(view).toMatchObject({ blocked: null, runs, acceptance: { required: true, accepted: false } });
    expect(view.markdown).toContain("| **R1** One row per payer and month | `mart_x__pk` | 1 of 1 passed |");
    expect((await call("POST", "/api/issues/GR-1/evidence/publish")).body.error).toMatch(
      /^Accept the evidence first/,
    );
    expect(git.commits).toEqual([]);
    expect(prs).toEqual([]);
  });

  it("commits the evidence to the issue's branch and opens the pull request with it as the description", async () => {
    const runs = {
      build: await finished("build"),
      test: await finished("test"),
      diff: await diffed(),
    };
    await accept(runs);
    const published = await call("POST", "/api/issues/GR-1/evidence/publish");
    expect(published.status).toBe(201);
    expect(published.body).toMatchObject({
      opened: true,
      path: "specs/GR-1/evidence.md",
      pullRequest: {
        number: 7,
        url: "https://github.com/acme/analytics/pull/7",
        head: "grain/gr-1",
        base: "main",
      },
    });
    expect(git.commits.map((c) => [c.path, c.branch, c.author.email])).toEqual([
      ["specs/GR-1/evidence.md", "grain/gr-1", "ana@people.grain.invalid"],
    ]);
    const file = git.files.get("grain/gr-1:specs/GR-1/evidence.md")!.content;
    // Names, never email addresses (decision 59).
    expect(file).not.toContain("@example.com");
    expect(file).toContain("| ana |");
    expect(file).toContain("# Evidence for GR-1: Payer mart");
    expect(prs[0]).toMatchObject({ title: "GR-1: Payer mart", base: "main", body: file });

    // Published again with nothing new: no new commit, the same pull request.
    const again = await call("POST", "/api/issues/GR-1/evidence/publish");
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ opened: false, pullRequest: { number: 7 } });
    expect(git.commits).toHaveLength(1);
    expect(prs).toHaveLength(1);
    // The reviewer starts once, when the pull request opens (decision 66).
    expect(reviewsStarted).toEqual([[1, ANA]]);

    // New runs need a new acceptance, then update the file and the description.
    const later = { ...runs, test: await finished("test"), diff: await diffed() };
    expect((await call("POST", "/api/issues/GR-1/evidence/publish")).status).toBe(409);
    await accept(later);
    expect((await call("POST", "/api/issues/GR-1/evidence/publish")).status).toBe(200);
    expect(git.commits).toHaveLength(2);
    expect(updates.at(-1)).toMatchObject({ number: 7 });
    expect(updates.at(-1)!.body).toContain(`| test | ${later.test} |`);
    expect((await call("GET", "/api/issues/GR-1/evidence")).body.pullRequest).toMatchObject({ number: 7 });
  });
});
