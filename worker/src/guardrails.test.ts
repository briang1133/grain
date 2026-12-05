import { PGlite } from "@electric-sql/pglite";
import { createEngineRegistry } from "@grain/core";
import { createIssue, MIGRATIONS, requestRun, runMigrations, type SqlClient } from "@grain/db";
import { lakeflowEngine } from "@grain/engine-lakeflow";
import type { MergeGuard, MergeGuardResult, SpecRepo } from "@grain/github";
import { beforeEach, describe, expect, it } from "vitest";
import { guardrailsAgent, PERMISSION_REFUSAL } from "./agents/guardrails.ts";
import { runAgent, type RunnerDeps } from "./runner.ts";

const ANA = "ana@example.com";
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
const DEFINITION =
  "# Guardrails agent\n\n## Trigger\nAsked.\n\n## Input\nProd and the repo.\n\n## Action\nTries writes.\n\n## Output\nRefusals.\n\n## Handoff\nNone.\n";
const DENIED =
  "[INSUFFICIENT_PERMISSIONS] Insufficient privileges: User does not have CREATE TABLE on Schema 'workspace.dental_claims'.";

let client: SqlClient;
let issueId: number;
/** Statements that reached the warehouse, and how it answers each. */
let statements: string[];
let warehouseAnswer: (sql: string) => string | null;
let guardResult: Partial<MergeGuardResult>;
let guardAsked: Parameters<MergeGuard["check"]>[0][];

const workspace = {
  call: async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    if (path === "/api/2.0/sql/warehouses")
      return { warehouses: [{ id: "1807b65354242948", name: "serverless-starter" }] } as T;
    if (path.startsWith("/api/2.1/unity-catalog/tables?"))
      return {
        tables: [
          { name: "mart_view", table_type: "VIEW" },
          { name: "fact_claim", table_type: "MANAGED", data_source_format: "DELTA" },
          { name: "dim_payer", table_type: "MANAGED", data_source_format: "DELTA" },
        ],
      } as T;
    if (path === "/api/2.0/sql/statements") {
      const { statement } = body as { statement: string };
      statements.push(statement);
      const error = warehouseAnswer(statement);
      return (
        error
          ? { statement_id: "s", status: { state: "FAILED", error: { message: error } } }
          : { statement_id: "s", status: { state: "SUCCEEDED" }, manifest: { schema: { columns: [] } } }
      ) as T;
    }
    throw new Error(`unexpected ${method} ${path}`);
  },
};

const refused = { refused: true, status: 422, reason: "Repository rule violations found" };
const mergeGuard: MergeGuard = {
  check: async (request) => {
    guardAsked.push(request);
    return {
      defaultBranch: "main",
      before: "abc",
      after: "abc",
      branch: request.branch,
      pullRequest: { number: 9, url: "https://github.com/acme/analytics/pull/9" },
      push: refused,
      merge: { ...refused, status: 405 },
      restored: false,
      cleanup: [],
      ...guardResult,
    };
  },
};

const deps = (): RunnerDeps => ({
  db: client,
  repo: {
    label: "acme/analytics@main",
    readFile: async (p: string) =>
      ({ ".grain/grain.yml": GRAIN_YML, ".grain/agents/guardrails.md": DEFINITION })[p] ?? null,
  },
  workspace,
  model: null,
  specs: {} as SpecRepo,
  mergeGuard,
  agents: new Map([["guardrails", guardrailsAgent]]),
  engines: createEngineRegistry([lakeflowEngine]),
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
  issueId = (await createIssue(client, ANA, "acme/analytics", { title: "Guardrails", kind: "model" })).id;
  statements = [];
  warehouseAnswer = () => DENIED;
  guardResult = {};
  guardAsked = [];
});

const run = async () =>
  runAgent(deps(), (await requestRun(client, { issueId, agent: "guardrails", requestedBy: ANA })).id);

describe("the guardrails agent", () => {
  it("passes when prod and the default branch refuse every change", async () => {
    const result = await run();
    expect(result.ok).toBe(true);
    expect(result.message).toMatch(/^Prod workspace\.dental_claims and acme\/analytics's main are safe/);
    expect(statements).toEqual([
      expect.stringMatching(
        /^CREATE TABLE `workspace`\.`dental_claims`\.`grain_guard_gr_1_run_\d+` \(probe INT\)$/,
      ),
      "INSERT INTO `workspace`.`dental_claims`.`dim_payer` SELECT * FROM `workspace`.`dental_claims`.`dim_payer` WHERE false",
    ]);
    expect(guardAsked).toHaveLength(1);
    expect(guardAsked[0]!.branch).toMatch(/^grain\/guard-gr-1-run-\d+$/);
    expect(guardAsked[0]!.path).toMatch(/^\.grain\/guard-checks\/GR-1-run-\d+\.md$/);
  });

  it("fails, and drops the table, when prod lets it create one", async () => {
    warehouseAnswer = (sql) => (sql.startsWith("CREATE") || sql.startsWith("DROP") ? null : DENIED);
    const result = await run();
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(
      /could create the table workspace\.dental_claims\.grain_guard_gr_1_run_\d+ in prod/,
    );
    expect(statements.some((s) => s.startsWith("DROP TABLE IF EXISTS"))).toBe(true);
  });

  it("fails when a statement is refused for a reason other than permissions", async () => {
    warehouseAnswer = () => "[PARSE_SYNTAX_ERROR] Syntax error";
    const result = await run();
    expect(result.ok).toBe(false);
    expect(result.message).toContain("failed for a reason other than permissions");
  });

  it("fails when GitHub lets the app merge, even after putting the branch back", async () => {
    guardResult = { merge: { refused: false, status: 200, reason: "" }, restored: true };
    const result = await run();
    expect(result.ok).toBe(false);
    expect(result.message).toContain("could merge pull request #9 into main");
  });

  it("recognises the warehouse's permission errors", () => {
    expect(PERMISSION_REFUSAL.test(DENIED)).toBe(true);
    expect(PERMISSION_REFUSAL.test("PERMISSION_DENIED: User does not have MODIFY on Table 'x'")).toBe(true);
    expect(PERMISSION_REFUSAL.test("[TABLE_OR_VIEW_NOT_FOUND] x")).toBe(false);
  });
});
