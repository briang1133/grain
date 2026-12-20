import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { createEngineRegistry, parseModelLayout, type DiffResult, type Engine } from "@grain/core";
import { parseDashboardSpec } from "@grain/core/dashboards";
import {
  carryCriteria,
  dashboardBlock,
  emptyTrd,
  layoutBlock,
  metricViewBlock,
  parsePrd,
  renderTrd,
} from "@grain/core/documents";
import { metricViewYaml, parseMetricViewLayout } from "@grain/core/metric-views";
import {
  approveGate,
  createIssue,
  latestDiffRun,
  MIGRATIONS,
  recordTestResults,
  requestRun,
  runFinished,
  runMigrations,
  runStarted,
  saveDraft,
  type SqlClient,
} from "@grain/db";
import { lakeflowEngine } from "@grain/engine-lakeflow";
import type { SpecRepo } from "@grain/github";
import { parse } from "yaml";
import { beforeEach, describe, expect, it } from "vitest";
import { dataDiffAgent } from "./agents/data-diff.ts";
import { runAgent, type RunnerDeps } from "./runner.ts";

const ANA = "ana@example.com";
const examples = join(import.meta.dirname, "../../examples/sample-issue");
const LAYOUT = parseModelLayout(parse(readFileSync(join(examples, "layout.yml"), "utf8"))).layout!;
const PRD = parsePrd(readFileSync(join(examples, "prd.md"), "utf8")).prd;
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
  "# Data diff agent\n\n## Trigger\nAsked.\n\n## Input\nBuilds.\n\n## Action\nCompares.\n\n## Output\nA diff.\n\n## Handoff\nStandards.\n";
const MODEL_PATH = `pipelines/${LAYOUT.name}.sql`;

let client: SqlClient;
let issueId: number;
let files: Map<string, { content: string; sha: string }>;
/** What reached the engine, in order. */
let calls: string[];
let diffs: { base: string; issue: string; keys: string[] }[];
let baseFails: boolean;

const COMPARED = (asset: DiffResult["asset"]): DiffResult => ({
  asset,
  status: "compared",
  keys: LAYOUT.keys.primary,
  baseRows: 1793,
  issueRows: 1793,
  added: 0,
  removed: 0,
  changed: 1105,
  unchanged: 688,
  duplicateKeys: { base: 0, issue: 0 },
  columns: [{ name: "paid_claim_count", changed: 1105, baseTotal: 64298, issueTotal: 74179, on: "both" }],
  periodColumn: "adjudication_month",
  periods: [],
  examples: { added: [], removed: [], changed: [], duplicate: [] },
});

const engine: Engine = {
  ...lakeflowEngine,
  build: async (ctx, target, assets) => {
    const onBranch = (await ctx.files.readFile(MODEL_PATH)) ?? "";
    calls.push(`build ${target.issueKey} into ${target.catalog}.${target.schema} from ${onBranch}`);
    return assets.map((asset) =>
      baseFails && target.issueKey.endsWith("-base")
        ? { asset, ok: false, detail: "[PARSE_SYNTAX_ERROR]" }
        : { asset, ok: true },
    );
  },
  diff: async (_ctx, base, issue, models) => {
    calls.push("diff");
    diffs.push(
      ...models.map((m) => ({
        base: `${base.catalog}.${base.schema}`,
        issue: `${issue.catalog}.${issue.schema}`,
        keys: m.keys,
      })),
    );
    return models.map((m) =>
      files.has(`main:${MODEL_PATH}`)
        ? COMPARED(m.asset)
        : { ...COMPARED(m.asset), status: "new", baseRows: null, added: 1793, changed: 0, columns: [] },
    );
  },
};

const workspace = { call: async <T>(): Promise<T> => ({}) as T };
const repo: SpecRepo = {
  readFile: async (p, branch) => files.get(`${branch}:${p}`) ?? null,
  listFiles: async () => [],
  ensureBranch: async () => ({ created: false }),
  writeFile: async () => {
    throw new Error("The data diff agent never writes to the repo.");
  },
};
const deps = (): RunnerDeps => ({
  db: client,
  repo: {
    label: "acme/analytics@main",
    readFile: async (p: string) =>
      ({ ".grain/grain.yml": GRAIN_YML, ".grain/agents/data-diff.md": DEFINITION })[p] ?? null,
  },
  workspace,
  model: null,
  specs: repo,
  agents: new Map([["data-diff", dataDiffAgent]]),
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
  issueId = (await createIssue(client, ANA, "acme/analytics", { title: "Paid fix", kind: "model" })).id;
  await saveDraft(
    client,
    ANA,
    issueId,
    "trd",
    0,
    renderTrd(
      {
        ...emptyTrd(),
        criteria: carryCriteria(PRD.requirements),
        changes: `Fix it.\n\n${layoutBlock(LAYOUT)}`,
      },
      "GR-1",
      "Paid fix",
    ),
  );
  files = new Map([
    [`grain/gr-1:${MODEL_PATH}`, { content: "issue sql", sha: "a" }],
    [`main:${MODEL_PATH}`, { content: "main sql", sha: "b" }],
  ]);
  calls = [];
  diffs = [];
  baseFails = false;
});

const finished = async (agent: string, ok = true) => {
  const run = await requestRun(client, { issueId, agent, requestedBy: ANA });
  await runStarted(client, run.id, agent);
  if (agent === "test")
    await recordTestResults(client, {
      agentRunId: run.id,
      issueId,
      agent,
      target: "workspace.grain_dev_gr_1",
      results: PRD.requirements.map((r) => ({
        name: `t_${r.id}`,
        asset: { kind: "model", name: LAYOUT.name, path: MODEL_PATH },
        requirementId: r.id,
        passed: ok,
      })),
      outcome: {},
    });
  await runFinished(client, run.id, agent, { ok: true, summary: "Done" });
};
const ready = async (testsPass = true) => {
  await approveGate(client, issueId, "prd_signoff", ANA, "", {
    requirements: carryCriteria(PRD.requirements),
  });
  await approveGate(client, issueId, "approve_design", ANA, "", {});
  await finished("build");
  await finished("test", testsPass);
};
const start = async () => (await requestRun(client, { issueId, agent: "data-diff", requestedBy: ANA })).id;

const page = (extra: unknown[]) =>
  JSON.stringify({
    datasets: [{ name: "claims", displayName: "Claims", queryLines: ["SELECT payer_name FROM fact_claim"] }],
    pages: [
      {
        name: "p1",
        displayName: "Overview",
        layout: [
          ...extra,
          {
            widget: {
              name: "t",
              queries: [
                {
                  name: "main_query",
                  query: {
                    datasetName: "claims",
                    fields: [{ name: "payer_name", expression: "`payer_name`" }],
                  },
                },
              ],
              spec: { widgetType: "table", frame: { title: "Payers" } },
            },
            position: { x: 0, y: 0, width: 2, height: 2 },
          },
        ],
      },
    ],
  });

describe("the data diff agent", () => {
  it("refreshes the issue's build, builds main's version straight after, compares them by key and records the result", async () => {
    await ready();
    const runId = await start();
    const result = await runAgent(deps(), runId);
    expect(result).toEqual({
      ok: true,
      message: `${LAYOUT.name}: 1,793 rows on both sides; 1,105 changed, all in paid_claim_count, total 64,298 → 74,179 (+9,881).`,
    });
    expect(calls).toEqual([
      "build GR-1 into workspace.grain_dev_gr_1 from issue sql",
      "build GR-1-base into workspace.grain_dev_gr_1_base from main sql",
      "diff",
    ]);
    expect(diffs).toEqual([
      { base: "workspace.grain_dev_gr_1_base", issue: "workspace.grain_dev_gr_1", keys: LAYOUT.keys.primary },
    ]);
    const stored = await latestDiffRun(client, issueId);
    expect(stored).toMatchObject({
      agentRunId: runId,
      baseTarget: "workspace.grain_dev_gr_1_base",
      target: "workspace.grain_dev_gr_1",
      results: [{ status: "compared", changed: 1105 }],
    });
  });

  it("builds no baseline for a model main does not have, and reports it as new", async () => {
    await ready();
    files.delete(`main:${MODEL_PATH}`);
    const result = await runAgent(deps(), await start());
    expect(result).toEqual({
      ok: true,
      message: `${LAYOUT.name} is new: 1,793 rows, nothing on main to compare with.`,
    });
    expect(calls).toEqual(["build GR-1 into workspace.grain_dev_gr_1 from issue sql", "diff"]);
  });

  it("compares nothing when main's version does not build, and says why", async () => {
    await ready();
    baseFails = true;
    const result = await runAgent(deps(), await start());
    expect(result).toEqual({
      ok: false,
      message: `Building main's version failed, so nothing was compared: ${LAYOUT.name}: [PARSE_SYNTAX_ERROR]`,
    });
    expect(calls).not.toContain("diff");
    expect(await latestDiffRun(client, issueId)).toBeNull();
  });

  it("waits for tests that pass and cover every signed-off requirement", async () => {
    await ready(false);
    const result = await runAgent(deps(), await start());
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/^The latest test run did not pass: 0 of \d+ tests passed/);
    expect(calls).toEqual([]);
  });

  it("creates main's version of a metric view in the baseline schema and compares each measure by compare_by (M3)", async () => {
    await ready();
    const view = parseMetricViewLayout({
      name: "claims_trend_metrics",
      description: "Claims trend metrics.",
      source: "workspace.dental_claims.fact_claim",
      dimensions: [{ name: "claim_month", expr: "DATE_TRUNC('MONTH', source.submitted_at)" }],
      measures: [
        { name: "paid", expr: "SUM(source.paid_amount)", description: "Paid.", requirements: ["R1"] },
        { name: "added", expr: "COUNT(1)", description: "New.", requirements: ["R2"] },
      ],
      compare_by: ["claim_month"],
    }).layout!;
    const before = {
      ...view,
      measures: [
        { ...view.measures[0]!, expr: "SUM(source.billed)" },
        { ...view.measures[1]!, name: "gone" },
      ],
    };
    files.set("main:metric_views/claims_trend_metrics.yml", { content: metricViewYaml(before), sha: "m" });
    await saveDraft(
      client,
      ANA,
      issueId,
      "trd",
      1,
      renderTrd({ ...emptyTrd(), changes: `Change it.\n\n${metricViewBlock(view)}` }, "GR-1", "Paid fix"),
    );
    const statements: string[] = [];
    const ws = {
      call: async <T>(_m: string, path: string, body?: unknown): Promise<T> => {
        if (path === "/api/2.0/sql/warehouses")
          return { warehouses: [{ id: "1807b65354242948", name: "serverless-starter" }] } as T;
        if (path !== "/api/2.0/sql/statements") return {} as T;
        const sql = String((body as { statement: string }).statement);
        statements.push(sql);
        const columns = [
          "claim_month",
          "grain_base",
          "grain_issue",
          "grain_changed",
          "grain_groups",
          "grain_changed_groups",
          "grain_base_total",
          "grain_issue_total",
        ];
        return {
          statement_id: "s",
          status: { state: "SUCCEEDED" },
          manifest: { schema: { columns: columns.map((name) => ({ name })) } },
          result: {
            data_array: sql.startsWith("WITH")
              ? [["2026-01-01", "10", "12", "true", "36", "4", "300", "320"]]
              : [],
          },
        } as T;
      },
    };
    const result = await runAgent({ ...deps(), workspace: ws }, await start());
    expect(result).toEqual({
      ok: true,
      message:
        "claims_trend_metrics: paid changed in 4 of 36 groups (by claim_month); new: added; removed: gone.",
    });
    expect(calls).toEqual([]);
    expect(statements[0]).toContain(
      "CREATE OR REPLACE VIEW `workspace`.`grain_dev_gr_1_base`.`claims_trend_metrics`",
    );
    expect(statements[0]).toContain("SUM(source.billed)");
    expect(statements).toHaveLength(2);
    expect(statements[1]).toContain("FROM `workspace`.`grain_dev_gr_1`.`claims_trend_metrics`");
    const stored = (await latestDiffRun(client, issueId))!;
    expect(stored.results).toEqual([]);
    expect(stored.measures[0]!.measures.map((m) => [m.measure, m.status, m.changed])).toEqual([
      ["paid", "compared", 4],
      ["added", "new", null],
      ["gone", "removed", null],
    ]);
    expect(stored.measures[0]!.measures[0]!.rows[0]).toEqual({
      dims: { claim_month: "2026-01-01" },
      base: "10",
      issue: "12",
      changed: true,
    });
  });

  it("records each dashboard's change list from main, and builds nothing for a dashboard-only TRD (M4)", async () => {
    await ready();
    const filter = {
      widget: {
        name: "f",
        queries: [
          {
            name: "q",
            query: { datasetName: "claims", fields: [{ name: "payer_name", expression: "`payer_name`" }] },
          },
        ],
        spec: { widgetType: "filter-multi-select", frame: { title: "Payer" } },
      },
      position: { x: 0, y: 2, width: 2, height: 1 },
    };
    const path = "dashboards/claims.lvdash.json";
    files.set(`main:${path}`, { content: page([]), sha: "m" });
    files.set(`grain/gr-1:${path}`, { content: page([filter]), sha: "b" });
    const spec = parseDashboardSpec({
      name: "claims",
      title: "Claims",
      widgets: [
        {
          page: "Overview",
          title: "Payer",
          change: "add",
          type: "filter-multi-select",
          dataset: "claims",
          fields: ["payer_name"],
          requirements: ["R1"],
        },
      ],
    }).spec!;
    await saveDraft(
      client,
      ANA,
      issueId,
      "trd",
      1,
      renderTrd(
        { ...emptyTrd(), changes: `Add a filter.\n\n${dashboardBlock(spec)}` },
        "GR-1",
        "Payer filter",
      ),
    );
    const result = await runAgent(deps(), await start());
    expect(result).toEqual({ ok: true, message: "The dashboard claims has 1 change from main." });
    expect(calls).toEqual([]);
    const stored = await latestDiffRun(client, issueId);
    expect(stored).toMatchObject({ results: [], measures: [] });
    expect(stored!.dashboards).toEqual([
      {
        asset: { kind: "dashboard", name: "claims", path },
        status: "compared",
        changes: [expect.objectContaining({ change: "added", what: "filter", name: "Payer" })],
        unmet: [],
      },
    ]);
  });
});
