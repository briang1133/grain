import { createEngineRegistry } from "@grain/core";
import { lakeflowEngine } from "@grain/engine-lakeflow";
import { PGlite } from "@electric-sql/pglite";
import { createIssue, getRun, MIGRATIONS, requestRun, runMigrations, type SqlClient } from "@grain/db";
import { beforeEach, describe, expect, it } from "vitest";
import { parseWorkerArgs } from "./args.ts";
import { smokeAgent } from "./agents/smoke.ts";
import { runAgent, type RunnerDeps } from "./runner.ts";
import { WorkspaceError, type Workspace } from "./workspace.ts";

const ANA = "ana@example.com";
const SP = "6f1e0c2a-app-service-principal";
const GRAIN_YML = `platform: databricks
analytical:
  warehouse: serverless-starter
  environments:
    dev: { catalog: workspace }
    prod: { catalog: workspace, schema: dental_claims }
engine: lakeflow
git:
  provider: github
  repo: acme/analytics
secrets:
  scope: grain
  github_app_key: github-app-private-key
`;
const SMOKE_MD =
  "# Smoke agent\n\n## Trigger\nAsked.\n\n## Input\nNothing.\n\n## Action\nChecks.\n\n## Output\nA summary.\n\n## Handoff\nNone.\n";

let db: PGlite;
let client: SqlClient;
let issueId: number;
let calls: string[];
let prodPrivileges: string[];
let schemaExists: boolean;

const repo = {
  label: "acme/analytics@main",
  readFile: async (p: string) =>
    ({ ".grain/grain.yml": GRAIN_YML, ".grain/agents/smoke.md": SMOKE_MD })[p] ?? null,
};

let prodOwner: string;

const workspace: Workspace = {
  async call<T>(method: string, path: string) {
    calls.push(`${method} ${path}`);
    if (path === "/api/2.0/preview/scim/v2/Me")
      return { userName: SP, displayName: "grain app", groups: [{ display: "grain-agents" }] } as T;
    if (method === "POST" && path === "/api/2.1/unity-catalog/schemas") {
      if (schemaExists) throw new WorkspaceError(409, "SCHEMA_ALREADY_EXISTS", "exists");
      return {} as T;
    }
    if (path === "/api/2.1/unity-catalog/schemas/workspace.grain_dev_gr_1") return { owner: SP } as T;
    if (path === "/api/2.1/unity-catalog/schemas/workspace.dental_claims") return { owner: prodOwner } as T;
    if (path === "/api/2.1/unity-catalog/catalogs/workspace") return { owner: "_workspace_admins_1" } as T;
    if (path === "/api/2.1/unity-catalog/effective-permissions/schema/workspace.grain_dev_gr_1")
      return {} as T;
    if (path === "/api/2.1/unity-catalog/effective-permissions/schema/workspace.dental_claims") {
      return {
        privilege_assignments: [
          { principal: "_workspace_users_1", privileges: [{ privilege: "USE_SCHEMA" }] },
          { principal: "grain-agents", privileges: prodPrivileges.map((privilege) => ({ privilege })) },
          { principal: "someone@example.com", privileges: [{ privilege: "MODIFY" }] },
        ],
      } as T;
    }
    throw new Error(`unexpected ${method} ${path}`);
  },
};

const deps = (): RunnerDeps => ({
  db: client,
  repo,
  workspace,
  model: null,
  specs: {
    readFile: async () => null,
    listFiles: async () => [],
    ensureBranch: async () => ({ created: false as const }),
    writeFile: async () => ({ state: "conflict" as const }),
  },
  agents: new Map([["smoke", smokeAgent]]),
  engines: createEngineRegistry([lakeflowEngine]),
});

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
  issueId = (await createIssue(client, ANA, "acme/analytics", { title: "Mart", kind: "model" })).id;
  calls = [];
  prodPrivileges = ["SELECT"];
  schemaExists = false;
  prodOwner = "ana@example.com";
});

const progress = async (runId: number) =>
  (
    await db.query<{ type: string; payload: { message?: string } }>(
      "select type, payload from grain.event where agent_run_id = $1 order by id",
      [runId],
    )
  ).rows;

describe("the agent runner and the smoke agent", () => {
  it("runs the smoke agent: creates the dev schema, reports privileges, and succeeds when prod is read-only", async () => {
    const run = await requestRun(client, { issueId, agent: "smoke", requestedBy: ANA });
    expect(await runAgent(deps(), run.id)).toMatchObject({ ok: true });
    const done = (await getRun(client, run.id))!;
    expect(done.status).toBe("succeeded");
    expect(done.summary).toBe(
      `Runner works: ran as ${SP}, dev schema workspace.grain_dev_gr_1 ready, prod workspace.dental_claims read-only`,
    );
    expect((await progress(run.id)).map((e) => e.payload.message ?? e.type)).toEqual([
      "agent.run_requested",
      "agent.run_started",
      "Loaded the smoke agent's definition from the analytics repo",
      `Running as grain app`,
      "Created the dev schema workspace.grain_dev_gr_1",
      "Privileges in dev workspace.grain_dev_gr_1: OWNER",
      "Privileges in prod workspace.dental_claims: SELECT, USE_SCHEMA",
      "agent.run_succeeded",
    ]);
  });

  it("accepts a dev schema that already exists", async () => {
    schemaExists = true;
    const run = await requestRun(client, { issueId, agent: "smoke", requestedBy: ANA });
    expect((await runAgent(deps(), run.id)).ok).toBe(true);
  });

  it("fails loudly when the app's identity can write to prod", async () => {
    prodPrivileges = ["SELECT", "MODIFY"];
    const run = await requestRun(client, { issueId, agent: "smoke", requestedBy: ANA });
    const result = await runAgent(deps(), run.id);
    expect(result).toMatchObject({
      ok: false,
      message: expect.stringContaining("can write to prod workspace.dental_claims (MODIFY"),
    });
    expect((await getRun(client, run.id))!.status).toBe("failed");
  });

  it("counts owning prod as being able to write to it", async () => {
    prodOwner = SP;
    const run = await requestRun(client, { issueId, agent: "smoke", requestedBy: ANA });
    expect((await runAgent(deps(), run.id)).message).toContain("workspace.dental_claims (OWNER)");
  });

  it("fails with a reason when the agent has no definition or no code", async () => {
    const noDef = await requestRun(client, { issueId, agent: "build", requestedBy: ANA });
    expect((await runAgent(deps(), noDef.id)).message).toMatch(
      /definition cannot be used: .grain\/agents\/build.md is not in the analytics repo/,
    );
    const noCode = await requestRun(client, { issueId, agent: "smoke", requestedBy: ANA });
    expect((await runAgent({ ...deps(), agents: new Map() }, noCode.id)).message).toBe(
      "Grain has no code for the smoke agent yet.",
    );
  });

  it("will not run the same run twice", async () => {
    const run = await requestRun(client, { issueId, agent: "smoke", requestedBy: ANA });
    await runAgent(deps(), run.id);
    expect(await runAgent(deps(), run.id)).toMatchObject({
      ok: false,
      message: expect.stringContaining("cannot start again"),
    });
  });

  it("names the privilege when the dev schema cannot be created", async () => {
    const denied: Workspace = {
      call: async <T>(method: string, path: string) => {
        if (method === "POST")
          throw new WorkspaceError(
            403,
            "PERMISSION_DENIED",
            "POST /api/2.1/unity-catalog/schemas: HTTP 403 PERMISSION_DENIED: User does not have CREATE SCHEMA on Catalog 'workspace'.",
          );
        return workspace.call<T>(method, path);
      },
    };
    const run = await requestRun(client, { issueId, agent: "smoke", requestedBy: ANA });
    expect((await runAgent({ ...deps(), workspace: denied }, run.id)).message).toContain(
      "CREATE SCHEMA on Catalog 'workspace'",
    );
  });
});

describe("worker arguments", () => {
  it("takes only a run id", () => {
    expect(parseWorkerArgs(["--run-id=12"])).toEqual({ runId: 12 });
    expect(() => parseWorkerArgs(["--run-id=x"])).toThrow(/run-id/);
    expect(() => parseWorkerArgs(["12"])).toThrow(/Unexpected/);
  });
});
