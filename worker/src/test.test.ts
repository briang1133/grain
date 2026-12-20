import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { createEngineRegistry, parseModelLayout, type Engine } from "@grain/core";
import {
  carryCriteria,
  dashboardBlock,
  emptyTrd,
  layoutBlock,
  metricViewBlock,
  parsePrd,
  renderTrd,
} from "@grain/core/documents";
import { parseDashboardSpec } from "@grain/core/dashboards";
import { parseMetricViewLayout } from "@grain/core/metric-views";
import {
  approveGate,
  createIssue,
  latestTestRun,
  MIGRATIONS,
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
import { testAgent } from "./agents/test.ts";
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
  "# Test agent\n\n## Trigger\nAsked.\n\n## Input\nThe tests.\n\n## Action\nRuns them.\n\n## Output\nResults.\n\n## Handoff\nData diff.\n";
const TESTS_PATH = `tests/models/${LAYOUT.name}.sql`;

let client: SqlClient;
let issueId: number;
let files: Map<string, { content: string; sha: string }>;
let statements: { sql: string; schema: string }[];
/** What reached the platform, in order: "build <schema>" for a refresh, "sql" for each statement. */
let calls: string[];
let refreshFails: boolean;

// The warehouse: a test whose SQL mentions `broken_rows` finds two rows that break it; any other passes.
const workspace = {
  call: async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    if (path === "/api/2.0/sql/warehouses")
      return { warehouses: [{ id: "1807b65354242948", name: "serverless-starter" }] } as T;
    if (path === "/api/2.0/sql/statements") {
      const { statement, catalog, schema } = body as { statement: string; catalog: string; schema: string };
      statements.push({ sql: statement, schema: `${catalog}.${schema}` });
      calls.push("sql");
      if (statement.includes("AS grain_total")) {
        const value = statement.includes("MEASURE(`null_measure`)") ? null : "120";
        return {
          statement_id: "s",
          status: { state: "SUCCEEDED" },
          manifest: {
            schema: {
              columns: [{ name: "grain_total" }, { name: "grain_groups" }, { name: "grain_mismatches" }],
            },
          },
          result: { data_array: [[value, "12", statement.includes("MEASURE(`drifts`)") ? "3" : "0"]] },
        } as T;
      }
      // Dashboard tests: a dataset returns its columns and a row; a widget query returns a row,
      // unless it measures `empty`.
      if (statement.endsWith("AS grain_dataset LIMIT 1"))
        return {
          statement_id: "s",
          status: { state: "SUCCEEDED" },
          manifest: { schema: { columns: [{ name: "payer_name" }, { name: "paid" }] } },
          result: { data_array: [["Acme", "10"]] },
        } as T;
      if (statement.endsWith("GROUP BY ALL LIMIT 1"))
        return {
          statement_id: "s",
          status: { state: "SUCCEEDED" },
          manifest: { schema: { columns: [{ name: "v" }] } },
          result: { data_array: statement.includes("MEASURE(`empty`)") ? [] : [["1"]] },
        } as T;
      const broken = statement.includes("broken_rows");
      const counting = statement.startsWith("SELECT COUNT(*)");
      return {
        statement_id: "s",
        status: { state: "SUCCEEDED" },
        manifest: { schema: { columns: [{ name: counting ? "failing_rows" : "payer_organization_id" }] } },
        result: { data_array: counting ? [[broken ? "2" : "0"]] : [["P1"], ["P2"]] },
      } as T;
    }
    throw new Error(`unexpected ${method} ${path}`);
  },
};

const repo: SpecRepo = {
  readFile: async (p, branch) => files.get(`${branch}:${p}`) ?? null,
  listFiles: async (dir, branch) =>
    [...files.keys()].filter((k) => k.startsWith(`${branch}:${dir}/`)).map((k) => k.slice(branch.length + 1)),
  ensureBranch: async () => ({ created: false }),
  writeFile: async () => {
    throw new Error("The test agent never writes to the repo.");
  },
};

// The real engine's tests; its build (a pipeline update) is faked and recorded.
const engine: Engine = {
  ...lakeflowEngine,
  build: async (_ctx, target, assets) => {
    calls.push(`build ${target.catalog}.${target.schema}`);
    return assets.map((asset) =>
      refreshFails
        ? { asset, ok: false, detail: "[TABLE_OR_VIEW_NOT_FOUND] fact_claim" }
        : { asset, ok: true },
    );
  },
};

const deps = (): RunnerDeps => ({
  db: client,
  repo: {
    label: "acme/analytics@main",
    readFile: async (p: string) =>
      ({ ".grain/grain.yml": GRAIN_YML, ".grain/agents/test.md": DEFINITION })[p] ?? null,
  },
  workspace,
  model: null,
  specs: repo,
  agents: new Map([["test", testAgent]]),
  engines: createEngineRegistry([engine]),
});

/** The tests file the build agent would have committed for the sample layout. */
async function committedTests(): Promise<string> {
  const paths = { pipelines: "pipelines", modelTests: "tests/models", resources: "resources" };
  const scaffolded = await lakeflowEngine.scaffold(
    { paths, files: { readFile: async () => null, listFiles: async () => [] } },
    LAYOUT,
  );
  return scaffolded.find((f) => f.path === TESTS_PATH)!.content;
}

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
  issueId = (await createIssue(client, ANA, "acme/analytics", { title: "Payer mart", kind: "model" })).id;
  const trd = {
    ...emptyTrd(),
    criteria: carryCriteria(PRD.requirements),
    changes: `Add the mart.\n\n${layoutBlock(LAYOUT)}`,
  };
  await saveDraft(client, ANA, issueId, "trd", 0, renderTrd(trd, "GR-1", "Payer mart"));
  files = new Map([[`grain/gr-1:${TESTS_PATH}`, { content: await committedTests(), sha: "t1" }]]);
  statements = [];
  calls = [];
  refreshFails = false;
});

const signOff = (ids = PRD.requirements.map((r) => r.id)) =>
  approveGate(client, issueId, "prd_signoff", ANA, "", {
    requirements: carryCriteria(PRD.requirements.filter((r) => ids.includes(r.id))),
  });
const approveDesign = () => approveGate(client, issueId, "approve_design", ANA, "", {});
const built = async (ok = true) => {
  const run = await requestRun(client, { issueId, agent: "build", requestedBy: ANA });
  await runStarted(client, run.id, "build");
  await runFinished(
    client,
    run.id,
    "build",
    ok ? { ok: true, summary: "Built" } : { ok: false, error: "No" },
  );
};
const start = async () => (await requestRun(client, { issueId, agent: "test", requestedBy: ANA })).id;
const ready = async () => {
  await signOff();
  await approveDesign();
  await built();
};

/** A dashboard widget with one query, for the dashboard tests. */
const widget = (name: string, title: string, type: string, dataset: string, fields: [string, string][]) => ({
  widget: {
    name,
    queries: [
      {
        name: "main_query",
        query: {
          datasetName: dataset,
          fields: fields.map(([n, expression]) => ({ name: n, expression })),
        },
      },
    ],
    spec: { widgetType: type, frame: { title } },
  },
  position: { x: 0, y: 0, width: 2, height: 2 },
});
/** A dashboard file: two datasets, two widgets, and any extra widgets. */
const file = (extra: unknown[]) =>
  JSON.stringify({
    datasets: [
      { name: "claims", displayName: "Claims", queryLines: ["SELECT payer_name, paid FROM fact_claim"] },
      {
        name: "mv",
        displayName: "Metrics",
        config: {
          source: "claims_trend_metrics",
          dimensions: [{ name: "payer_name", expr: "payer_name" }],
          measures: [
            { name: "claim_count", expr: "claim_count" },
            { name: "empty", expr: "empty" },
          ],
        },
      },
    ],
    pages: [
      {
        name: "p1",
        displayName: "Overview",
        layout: [
          widget("count", "Claims", "counter", "mv", [["c", "MEASURE(`claim_count`)"]]),
          widget("paid", "Paid by payer", "table", "claims", [
            ["payer_name", "`payer_name`"],
            ["paid", "SUM(`paid`)"],
          ]),
          ...extra,
        ],
      },
    ],
  });

describe("the test agent", () => {
  it("runs every test in the issue's dev schema and records each with its requirement", async () => {
    await ready();
    const runId = await start();
    const result = await runAgent(deps(), runId);
    const ids = PRD.requirements.map((r) => r.id);
    expect(result).toEqual({
      ok: true,
      message: expect.stringMatching(
        new RegExp(
          `^All \\d+ tests passed in workspace\\.grain_dev_gr_1, and every requirement \\(${ids.join(", ")}\\) has at least one\\.$`,
        ),
      ),
    });
    expect(statements.length).toBeGreaterThan(0);
    expect(new Set(statements.map((s) => s.schema))).toEqual(new Set(["workspace.grain_dev_gr_1"]));
    const stored = await latestTestRun(client, issueId);
    expect(stored?.agentRunId).toBe(runId);
    expect(stored?.target).toBe("workspace.grain_dev_gr_1");
    expect(stored?.results.every((r) => r.passed && ids.includes(r.requirementId))).toBe(true);
    expect(new Set(stored?.results.map((r) => r.requirementId))).toEqual(new Set(ids));
  });

  it("refreshes the issue's dev pipeline from the branch before it runs any test", async () => {
    await ready();
    expect((await runAgent(deps(), await start())).ok).toBe(true);
    expect(calls[0]).toBe("build workspace.grain_dev_gr_1");
    expect(calls.filter((c) => c.startsWith("build"))).toHaveLength(1);
    expect(calls.slice(1).every((c) => c === "sql")).toBe(true);
  });

  it("tests nothing when the refresh fails, and says why", async () => {
    await ready();
    refreshFails = true;
    const result = await runAgent(deps(), await start());
    expect(result).toEqual({
      ok: false,
      message:
        "Refreshing the models before testing failed, so nothing was tested: mart_payer_adjudication_monthly: [TABLE_OR_VIEW_NOT_FOUND] fact_claim Build with the agent again.",
    });
    expect(statements).toEqual([]);
    expect(await latestTestRun(client, issueId)).toBeNull();
  });

  it("succeeds with the failures in its summary: a test that finds rows, a requirement without a test, and a test naming a requirement the PRD lacks", async () => {
    await ready();
    const text = await committedTests();
    // Break one test, and take away every test of R4 by pointing it at a requirement the PRD lacks.
    const broken = text.replace(
      /(-- test: [^\n]+\n-- requirement: R1\n-- checks: [^\n]*\n)/,
      "$1/* broken_rows */ ",
    );
    const moved = broken.replaceAll("-- requirement: R4", "-- requirement: R9");
    files.set(`grain/gr-1:${TESTS_PATH}`, { content: moved, sha: "t2" });
    const result = await runAgent(deps(), await start());
    expect(result.ok).toBe(true);
    expect(result.message).toMatch(
      /^1 of \d+ tests failed in workspace\.grain_dev_gr_1: \S+\. R4 has no test\. /,
    );
    expect(result.message).toMatch(/names R9, which the signed-off PRD does not have\.$/);
    const stored = await latestTestRun(client, issueId);
    const failed = stored!.results.filter((r) => !r.passed);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ requirementId: "R1", failingRows: 2 });
    expect(failed[0]!.detail).toContain("payer_organization_id=P1");
  });

  it("checks coverage against the requirements as signed off, not the draft", async () => {
    await signOff(["R1", "R2"]);
    await approveDesign();
    await built();
    const result = await runAgent(deps(), await start());
    expect(result.ok).toBe(true);
    expect(result.message).toContain("which the signed-off PRD does not have");
  });

  it("needs an approved design and a successful build", async () => {
    await signOff();
    expect((await runAgent(deps(), await start())).message).toBe(
      "The design is not approved. The test agent tests what was built from an approved design.",
    );
    await approveDesign();
    expect((await runAgent(deps(), await start())).message).toBe(
      "Nothing has been built for this issue yet. Build with the agent first.",
    );
    await built(false);
    expect((await runAgent(deps(), await start())).message).toBe(
      "The latest build failed. Build with the agent first; the test agent tests a successful build.",
    );
    expect(statements).toEqual([]);
    expect(await latestTestRun(client, issueId)).toBeNull();
  });

  it("reports a missing tests file as a failed test, not a crash", async () => {
    await ready();
    files.clear();
    const result = await runAgent(deps(), await start());
    expect(result.ok).toBe(true);
    expect(result.message).toContain(
      `1 of 1 tests failed in workspace.grain_dev_gr_1: ${LAYOUT.name}__tests_file.`,
    );
  });

  it("tests each measure of a metric view against plain SQL, with no model to refresh (M3)", async () => {
    await ready();
    const view = parseMetricViewLayout({
      name: "claims_trend_metrics",
      description: "Claims trend metrics.",
      source: "workspace.dental_claims.fact_claim",
      dimensions: [{ name: "claim_month", expr: "DATE_TRUNC('MONTH', source.submitted_at)" }],
      measures: [
        { name: "claim_count", expr: "COUNT(1)", description: "Claims.", requirements: ["R1", "R2", "R3"] },
        { name: "drifts", expr: "SUM(source.paid_amount)", description: "Paid.", requirements: ["R4"] },
        { name: "null_measure", expr: "MAX(source.x)", description: "X.", requirements: ["R5"] },
      ],
      compare_by: ["claim_month"],
    }).layout!;
    await saveDraft(
      client,
      ANA,
      issueId,
      "trd",
      1,
      renderTrd({ ...emptyTrd(), changes: `Change the view.\n\n${metricViewBlock(view)}` }, "GR-1", "x"),
    );
    const result = await runAgent(deps(), await start());
    expect(result.ok).toBe(true);
    expect(result.message).toBe(
      "2 of 5 tests failed in workspace.grain_dev_gr_1: claims_trend_metrics.drifts, claims_trend_metrics.null_measure.",
    );
    expect(calls.filter((c) => c.startsWith("build"))).toEqual([]);
    expect(
      statements.every((s) => s.sql.includes("FROM `workspace`.`grain_dev_gr_1`.`claims_trend_metrics`")),
    ).toBe(true);
    const stored = (await latestTestRun(client, issueId))!.results;
    expect(stored.map((r) => [r.name, r.requirementId, r.passed])).toEqual([
      ["claims_trend_metrics.claim_count", "R1", true],
      ["claims_trend_metrics.claim_count", "R2", true],
      ["claims_trend_metrics.claim_count", "R3", true],
      ["claims_trend_metrics.drifts", "R4", false],
      ["claims_trend_metrics.null_measure", "R5", false],
    ]);
    expect(stored[3]!.detail).toBe(
      "drifts differs from plain SQL over the source by claim_month in 3 of 12 groups.",
    );
  });
  it("tests every dataset and widget query of a dashboard in the dev schema, and the change the spec asks for (M4)", async () => {
    await ready();
    const R = PRD.requirements[0]!.id;
    const path = "dashboards/claims.lvdash.json";
    files.set(`main:${path}`, { content: file([]), sha: "m" });
    files.set(`grain/gr-1:${path}`, {
      content: file([
        widget("payer", "Payer", "filter-multi-select", "claims", [
          ["payer_name", "`payer_name`"],
          ["assoc", "COUNT_IF(`associative_filter_predicate_group`)"],
        ]),
        widget("gone", "Nothing here", "counter", "mv", [["e", "MEASURE(`empty`)"]]),
        widget("typo", "Typo", "table", "claims", [["x", "`payer_nam`"]]),
      ]),
      sha: "b",
    });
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
          requirements: [R],
        },
      ],
    }).spec!;
    await saveDraft(
      client,
      ANA,
      issueId,
      "trd",
      1,
      renderTrd({ ...emptyTrd(), changes: `Add a payer filter.\n\n${dashboardBlock(spec)}` }, "GR-1", "x"),
    );
    const result = await runAgent(deps(), await start());
    expect(result.ok).toBe(true);
    expect(calls.filter((c) => c.startsWith("build"))).toEqual([]);
    expect(statements.every((s) => s.schema === "workspace.grain_dev_gr_1")).toBe(true);
    expect(statements.some((s) => s.sql.includes("FROM `claims_trend_metrics`"))).toBe(true);
    const stored = (await latestTestRun(client, issueId))!.results;
    expect(stored.map((r) => [r.name, r.requirementId, r.passed])).toEqual([
      ["claims.file", R, true],
      ["claims.dataset.claims", R, true],
      ["claims.Payer", R, true],
      ["claims.other_widgets", R, false],
    ]);
    expect(stored[3]!.detail).toBe(
      "2 of the 4 widgets the spec does not change fail. Nothing here on Overview: its query main_query returns no rows; Typo on Overview: uses payer_nam, which Claims does not return",
    );
  });
});
