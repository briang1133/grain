import { createEngineRegistry } from "@grain/core";
import { lakeflowEngine } from "@grain/engine-lakeflow";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { CompletionRequest, ModelProvider } from "@grain/core";
import {
  answerQuestion,
  approveGate,
  createIssue,
  listQuestions,
  getDraft,
  MIGRATIONS,
  requestRun,
  runMigrations,
  saveDraft,
  type SqlClient,
} from "@grain/db";
import { parse } from "yaml";
import { beforeEach, describe, expect, it } from "vitest";
import { designAgent } from "./agents/design.ts";
import { runAgent, type RunnerDeps } from "./runner.ts";

const ANA = "ana@example.com";
const examples = join(import.meta.dirname, "../../examples/sample-issue");
const PRD = readFileSync(join(examples, "prd.md"), "utf8");
const LAYOUT = parse(readFileSync(join(examples, "layout.yml"), "utf8")) as Record<string, unknown>;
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
  "# Design agent\n\n## Trigger\nAsked.\n\n## Input\nThe PRD.\n\n## Action\nDesigns.\n\n## Output\nA TRD draft.\n\n## Handoff\nThe engineer.\n";

let client: SqlClient;
let issueId: number;
let prompts: CompletionRequest[];
let replies: string[];
let repoFiles: Record<string, string>;

const model: ModelProvider = {
  id: "fake",
  async complete(req) {
    prompts.push(req);
    return { text: replies.shift() ?? "nothing", model: "fake-model" };
  },
};

const reply = (models: unknown[] = [LAYOUT], extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    ...extra,
    summary: "One mart. [R1, R2, R3, R4, R5]",
    changes: "Add the mart. [R1]",
    models,
    verification: "Tests. [R2]",
    maintenance: "Data team.",
    openDecisions: "None.",
    tasks: "- Write it.",
  });

// Tables the PRD names are looked up in Unity Catalog; this fake knows the two the sample uses.
const workspace = {
  call: async <T>(_m: string, path: string): Promise<T> => {
    if (path.startsWith("/api/2.1/unity-catalog/tables?"))
      return { tables: [{ name: "fact_claim" }, { name: "dim_organization" }] } as T;
    const t = /tables\/(workspace\.dental_claims\.\w+)$/.exec(path);
    if (t) return { full_name: t[1], columns: [{ name: "claim_status", type_text: "string" }] } as T;
    throw new Error("not found");
  },
};

const deps = (over: Partial<RunnerDeps> = {}): RunnerDeps => ({
  db: client,
  repo: {
    label: "acme/analytics@main",
    readFile: async (p: string) =>
      ({ ".grain/grain.yml": GRAIN_YML, ".grain/agents/design.md": DEFINITION })[p] ?? null,
  },
  workspace,
  model,
  specs: {
    ensureBranch: async () => ({ created: false as const }),
    writeFile: async () => ({ state: "conflict" as const }),
    readFile: async (p) => (repoFiles[p] === undefined ? null : { content: repoFiles[p]!, sha: `sha-${p}` }),
    listFiles: async (dir) => Object.keys(repoFiles).filter((p) => p.startsWith(`${dir}/`)),
  },
  agents: new Map([["design", designAgent]]),
  engines: createEngineRegistry([lakeflowEngine]),
  ...over,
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
  issueId = (
    await createIssue(client, ANA, "acme/analytics", {
      title: "Payer adjudication timeliness mart",
      kind: "model",
    })
  ).id;
  prompts = [];
  replies = [];
  repoFiles = {
    "specs/GR-1/prd.md": PRD,
    "pipelines/stg_claims.sql":
      "CREATE OR REFRESH MATERIALIZED VIEW stg_claims AS SELECT * FROM workspace.dental_claims.fact_claim",
  };
});

const start = async () => (await requestRun(client, { issueId, agent: "design", requestedBy: ANA })).id;
const signOff = () => approveGate(client, issueId, "prd_signoff", ANA, "", { requirements: [] });

describe("the design agent", () => {
  it("compiles each test on the warehouse and asks again when one does not compile", async () => {
    await signOff();
    const statements: string[] = [];
    const withWarehouse = {
      call: async <T>(m: string, path: string, body?: unknown): Promise<T> => {
        if (path === "/api/2.0/sql/warehouses")
          return { warehouses: [{ id: "1807b65354242948", name: "serverless-starter" }] } as T;
        if (path === "/api/2.0/sql/statements") {
          const sql = String((body as { statement: string }).statement);
          if (!sql.startsWith("WITH mart_payer_adjudication_monthly AS"))
            return { statement_id: "v", status: { state: "SUCCEEDED" }, result: { data_array: [] } } as T;
          statements.push(sql);
          return (
            sql.includes("no_such_column")
              ? {
                  statement_id: "s",
                  status: {
                    state: "FAILED",
                    error: { message: "[UNRESOLVED_COLUMN] no_such_column cannot be resolved.\nmore" },
                  },
                }
              : { statement_id: "s", status: { state: "SUCCEEDED" }, result: { data_array: [] } }
          ) as T;
        }
        return workspace.call<T>(m, path);
      },
    };
    const broken = structuredClone(LAYOUT) as Record<string, unknown>;
    (broken.tests as Record<string, unknown>[])[0]!.sql =
      "SELECT * FROM mart_payer_adjudication_monthly WHERE no_such_column > 0";
    replies = [reply([broken]), reply()];
    expect((await runAgent(deps({ workspace: withWarehouse }), await start())).ok).toBe(true);
    expect(prompts[1]!.user).toContain(
      "- mart_payer_adjudication_monthly test row_count_matches_fact_claim does not compile: [UNRESOLVED_COLUMN] no_such_column cannot be resolved.",
    );
    // Every model test of both drafts was compiled; none was run for rows.
    expect(statements.every((s) => s.endsWith(") AS grain_check LIMIT 0"))).toBe(true);
    expect(statements.length).toBe(8);
  });

  it("asks a decision it could not make alone with its recommendation, then applies the answer (M5 task 6)", async () => {
    await signOff();
    const decision = {
      question: "Should voided claims count toward the payer's timeliness?",
      recommendation: "Leave them out: a void never reaches adjudication.",
    };
    replies = [reply([LAYOUT], { questions: [decision, decision] })];
    const first = await runAgent(deps(), await start());
    expect(first).toMatchObject({
      ok: true,
      message: expect.stringContaining("1 decision waits for a person"),
    });
    const [asked] = await listQuestions(client, issueId);
    expect(asked).toMatchObject({ agent: "design", ...decision, answer: null });

    // Asked again while open, the same decision is not asked twice.
    replies = [reply([LAYOUT], { questions: [decision] })];
    await runAgent(deps(), await start());
    expect(prompts[1]!.user).toContain("Questions you asked that are still open");
    expect(await listQuestions(client, issueId)).toHaveLength(1);

    await answerQuestion(client, ANA, issueId, asked!.id, "Leave them out.");
    replies = [reply()];
    const third = await runAgent(deps(), await start());
    expect(third).toMatchObject({
      ok: true,
      message: expect.stringContaining("Applied 1 decision people made."),
    });
    expect(prompts[2]!.user).toContain("Decided: Leave them out.");
    expect((await listQuestions(client, issueId))[0]!.settledByRunId).not.toBeNull();
  });

  it("drafts the TRD from the signed-off PRD with a model layout, reading the repo's models and the tables", async () => {
    await signOff();
    replies = [reply()];
    const result = await runAgent(deps(), await start());
    expect(result).toEqual({
      ok: true,
      message:
        "Drafted the TRD with 1 model (mart_payer_adjudication_monthly); every requirement has a test, a measure or a widget. Review it, then commit and approve the design.",
    });
    expect(prompts[0]!.user).toContain("stg_claims (pipelines/stg_claims.sql)");
    expect(prompts[0]!.user).toContain("workspace.dental_claims.fact_claim");
    const draft = (await getDraft(client, issueId, "trd"))!;
    expect(draft.updatedBy).toBe("agent:design");
    expect(draft.content).toContain("```yaml grain-model");
    expect(draft.content).toContain("- R5. Each row names its payer");
  });

  it("drafts a metric view layout, reading the repo's metric views and the tables they name (M3)", async () => {
    await signOff();
    repoFiles["metric_views/claims_trend_metrics.yml"] = [
      "version: 1.1",
      "comment: Claims trend metrics.",
      "source: workspace.dental_claims.fact_claim",
      "fields:",
      "  - name: claim_month",
      "    expr: DATE_TRUNC('MONTH', source.submitted_at)",
      "measures:",
      "  - name: claim_count",
      "    expr: COUNT(1)",
    ].join("\n");
    repoFiles["specs/GR-1/prd.md"] = PRD.replace("## ", "Change claims_trend_metrics.\n\n## ");
    const view = {
      name: "claims_trend_metrics",
      description: "Claims trend metrics.",
      source: "workspace.dental_claims.fact_claim",
      dimensions: [{ name: "claim_month", expr: "DATE_TRUNC('MONTH', source.submitted_at)" }],
      measures: [
        {
          name: "claim_count",
          expr: "COUNT(1)",
          description: "Claims.",
          requirements: ["R1", "R2", "R3", "R4", "R5"],
        },
      ],
      compare_by: ["claim_month"],
    };
    replies = [JSON.stringify({ ...JSON.parse(reply([])), metricViews: [view] })];
    const result = await runAgent(deps(), await start());
    expect(result.message).toBe(
      "Drafted the TRD with 1 metric view (claims_trend_metrics); every requirement has a test, a measure or a widget. Review it, then commit and approve the design.",
    );
    expect(prompts[0]!.user).toContain(
      "claims_trend_metrics (metric_views/claims_trend_metrics.yml)\n- dimensions: claim_month\n- measures: claim_count\nYAML:",
    );
    expect((await getDraft(client, issueId, "trd"))!.content).toContain(
      "### Metric view `claims_trend_metrics`\n\n```yaml grain-metric-view",
    );
  });

  it("asks again with the problems, and keeps the better draft", async () => {
    await signOff();
    const untested = {
      ...LAYOUT,
      tests: [],
      columns: (LAYOUT.columns as Record<string, unknown>[]).map((c) => ({ ...c, tests: [] })),
    };
    replies = [reply([untested]), reply()];
    expect((await runAgent(deps(), await start())).ok).toBe(true);
    expect(prompts[1]!.user).toContain("- No test, measure or widget proves R2.");

    replies = [reply([untested]), reply([untested])];
    expect((await runAgent(deps(), await start())).message).toMatch(
      /^Drafted the TRD with 4 problems to fix before approval: No test, measure or widget proves R2\./,
    );
  });

  it("needs a signed-off PRD, will not redraft an approved design, and never overwrites a person's change", async () => {
    expect((await runAgent(deps(), await start())).message).toBe(
      "The PRD is not signed off. The design agent starts from a signed-off PRD.",
    );
    await signOff();

    const racing: ModelProvider = {
      id: "slow",
      async complete() {
        await saveDraft(client, ANA, issueId, "trd", 0, "# My TRD");
        return { text: reply(), model: "slow" };
      },
    };
    expect((await runAgent(deps({ model: racing }), await start())).message).toBe(
      "Someone changed the TRD while the agent was drafting. Nothing was overwritten; run the agent again.",
    );
    expect((await getDraft(client, issueId, "trd"))!.content).toBe("# My TRD");

    await approveGate(client, issueId, "approve_design", ANA, "", {});
    expect((await runAgent(deps(), await start())).message).toBe(
      "The design is approved, so the agent will not redraft it. Clear the design approval first.",
    );
  });
});
