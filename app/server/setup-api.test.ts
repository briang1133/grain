import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { SqlClient } from "@grain/db";
import type { PullRequest, PullRequests } from "@grain/github";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConfigStatus } from "./config-status.ts";
import { readStarterFiles, registerSetupRoutes, SETUP_BRANCH } from "./setup-api.ts";
import { memoryDatabase, memoryRepo } from "./testing.ts";

const ANA = "ana@example.com";
const STARTER = join(import.meta.dirname, "../../examples/analytics-repo");
const answers = {
  defaultBranch: "main",
  warehouse: "Serverless Starter Warehouse",
  devCatalog: "workspace",
  prodCatalog: "workspace",
  prodSchema: "dental_claims",
  secretScope: "grain",
  githubAppKey: "github-app-private-key",
};

let base: string;
let close: () => void;
let client: SqlClient;
let git: ReturnType<typeof memoryRepo>;
let status: ConfigStatus;
let prs: (PullRequest & { body?: string })[];

const pulls: PullRequests = {
  merge: async () => ({ merged: false, commit: null, by: null, at: null }),
  checkRun: async () => null,
  findOpen: async (head) => prs.find((p) => p.head === head) ?? null,
  open: async (r) => {
    const pr = {
      number: 3,
      url: "https://github.com/acme/analytics/pull/3",
      state: "open",
      merged: false,
      ...r,
    } as PullRequest;
    prs.push(pr);
    return pr;
  },
  update: async () => {
    throw new Error("not used");
  },
  files: async () => [],
  comment: async () => ({ id: 1, url: "u", inline: true }),
};

beforeEach(async () => {
  client = (await memoryDatabase()).client;
  git = memoryRepo();
  prs = [];
  status = { state: "not_found", repo: "acme/analytics", issues: [] };
  const app = express();
  registerSetupRoutes(app, {
    db: client,
    databaseReady: () => true,
    config: async () => status,
    specRepo: () => git.repo,
    pullRequests: () => pulls,
    starterFiles: () => readStarterFiles(STARTER),
    knownEngines: ["lakeflow"],
  });
  const listener = app.listen(0);
  base = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
  close = () => listener.close();
});
afterEach(() => close());

const post = async (body: unknown) => {
  const res = await fetch(`${base}/api/setup/starter`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-email": ANA },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe("first-run setup", () => {
  it("reads the starter folder without its example grain.yml", () => {
    const paths = readStarterFiles(STARTER).map((f) => f.path);
    expect(paths).toContain(".grain/agents/build.md");
    expect(paths).toContain(".grain/skills/sql-style/SKILL.md");
    expect(paths).toContain(".grain/policy.yml");
    expect(paths).not.toContain(".grain/grain.yml");
  });

  it("proposes the starter folder by pull request, once", async () => {
    const first = await post(answers);
    expect(first.status).toBe(201);
    expect(first.body.pullRequest).toEqual({ number: 3, url: "https://github.com/acme/analytics/pull/3" });
    expect(prs[0]).toMatchObject({ head: SETUP_BRANCH, base: "main", title: "Add Grain's .grain folder" });
    const yml = git.files.get(`${SETUP_BRANCH}:.grain/grain.yml`)!.content;
    expect(yml).toContain("repo: acme/analytics");
    expect(yml).toContain("schema: dental_claims");
    expect(git.files.has(`${SETUP_BRANCH}:.grain/agents/reviewer.md`)).toBe(true);
    const commits = git.commits.length;
    expect(git.commits.every((c) => c.author.email !== ANA)).toBe(true);

    // Again with the same answers: nothing new to commit, the same pull request.
    const again = await post(answers);
    expect(again.status).toBe(201);
    expect(git.commits).toHaveLength(commits);
    expect(prs).toHaveLength(1);
    const events = await client.query<{ type: string }>(
      "select type from grain.event where type = 'setup.starter_proposed'",
    );
    expect(events.rows).toHaveLength(2);
  });

  it("refuses unsafe answers and a repo that already has a config", async () => {
    expect((await post({ ...answers, prodSchema: "" })).body.error).toMatch(/would not be valid/);
    expect((await post({ ...answers, warehouse: " " })).body).toMatchObject({ field: "warehouse" });
    expect(git.commits).toHaveLength(0);
    status = { state: "invalid", repo: "acme/analytics", issues: [] };
    expect((await post(answers)).status).toBe(409);
  });
});
