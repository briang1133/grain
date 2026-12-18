import { PGlite } from "@electric-sql/pglite";
import { createEngineRegistry, type DevTarget, type Engine } from "@grain/core";
import { createIssue, MIGRATIONS, requestRun, runMigrations, type SqlClient } from "@grain/db";
import { lakeflowEngine } from "@grain/engine-lakeflow";
import type { SpecRepo } from "@grain/github";
import { beforeEach, describe, expect, it } from "vitest";
import { cleanupAgent } from "./agents/cleanup.ts";
import { runAgent, type RunnerDeps } from "./runner.ts";

const ANA = "ana@example.com";
const GRAIN_YML = (prefix = "") => `platform: databricks
analytical:
  warehouse: serverless-starter
  environments:
    dev: { catalog: workspace${prefix} }
    prod: { catalog: workspace, schema: dental_claims }
engine: lakeflow
git:
  provider: github
  repo: acme/analytics
secrets:
  scope: grain
  github_app_key: github-app-private-key
`;
const DEFINITION =
  "# Cleanup agent\n\n## Trigger\nClosed.\n\n## Input\nThe issue.\n\n## Action\nRemoves.\n\n## Output\nNothing left.\n\n## Handoff\nNone.\n";

let client: SqlClient;
let issueId: number;
let torn: DevTarget[];

const engine: Engine = {
  ...lakeflowEngine,
  teardown: async (_ctx, target) => {
    torn.push(target);
    return [`schema ${target.catalog}.${target.schema}`];
  },
};
const specs: SpecRepo = {
  readFile: async () => null,
  listFiles: async () => [],
  ensureBranch: async () => ({ created: false }),
  writeFile: async () => {
    throw new Error("The cleanup agent never writes to the repo.");
  },
};
const deps = (): RunnerDeps => ({
  db: client,
  repo: {
    label: "acme/analytics@main",
    readFile: async (p: string) =>
      ({ ".grain/grain.yml": GRAIN_YML(), ".grain/agents/cleanup.md": DEFINITION })[p] ?? null,
  },
  workspace: {
    call: async () => {
      throw new Error("Only the engine reaches the workspace.");
    },
  },
  model: null,
  specs,
  agents: new Map([["cleanup", cleanupAgent]]),
  engines: createEngineRegistry([engine]),
});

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
  issueId = (await createIssue(client, ANA, "acme/analytics", { title: "Mart", kind: "model" })).id;
  torn = [];
});

const start = async () => (await requestRun(client, { issueId, agent: "cleanup", requestedBy: ANA })).id;

describe("the cleanup agent", () => {
  it("removes the issue's dev build and the data diff's baseline once the issue is done", async () => {
    await client.query("update grain.issue set stage = 'done' where id = $1", [issueId]);
    const result = await runAgent(deps(), await start());
    expect(torn).toEqual([
      { issueKey: "GR-1", catalog: "workspace", schema: "grain_dev_gr_1" },
      { issueKey: "GR-1-base", catalog: "workspace", schema: "grain_dev_gr_1_base" },
    ]);
    expect(result).toEqual({
      ok: true,
      message:
        "Removed GR-1's dev build: schema workspace.grain_dev_gr_1, schema workspace.grain_dev_gr_1_base.",
    });
  });

  it("leaves an open issue's build alone", async () => {
    const result = await runAgent(deps(), await start());
    expect(result).toEqual({ ok: false, message: expect.stringMatching(/^GR-1 is not done\./) });
    expect(torn).toEqual([]);
  });
});
