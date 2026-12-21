import { PGlite } from "@electric-sql/pglite";
import { createEngineRegistry, type CompletionRequest, type ModelProvider } from "@grain/core";
import { dashboardBlock, emptyTrd, renderTrd } from "@grain/core/documents";
import { parseDashboardSpec } from "@grain/core/dashboards";
import {
  approveGate,
  createIssue,
  MIGRATIONS,
  requestRun,
  runMigrations,
  saveDraft,
  type SqlClient,
} from "@grain/db";
import { lakeflowEngine } from "@grain/engine-lakeflow";
import type { SpecRepo, WriteRequest } from "@grain/github";
import { parse } from "yaml";
import { beforeEach, describe, expect, it } from "vitest";
import { buildAgent } from "./agents/build.ts";
import { runAgent, type RunnerDeps } from "./runner.ts";
import { WorkspaceError } from "./workspace.ts";

// The build agent on a dashboard issue (M4 tasks 3 and 4): "add a filter by payer" to an existing
// dashboard over a metric view, with one reader for the dev build.
const ANA = "ana@example.com";
const GRAIN_YML = `platform: databricks
analytical:
  warehouse: Serverless Starter Warehouse
  environments:
    dev: { catalog: workspace, reader_groups: [analytics-reviewers] }
    prod: { catalog: workspace, schema: dental_claims }
engine: lakeflow
git:
  provider: github
  repo: acme/analytics
secrets:
  scope: grain
  github_app_key: github-app-private-key
paths:
  dashboards: databricks
`;
const DEFINITION =
  "# Build agent\n\n## Trigger\nAsked.\n\n## Input\nThe TRD.\n\n## Action\nBuilds.\n\n## Output\nFiles.\n\n## Handoff\nTests.\n";
const VIEW_YML = `version: "1.1"
comment: Claims.
source: workspace.dental_claims.fact_claim
fields:
  - name: payer_name
    expr: source.payer_name
measures:
  - name: claim_count
    expr: COUNT(1)
    comment: "[R1] Claims."
`;
const counter = {
  position: { x: 0, y: 0, width: 2, height: 3 },
  widget: {
    name: "claims",
    queries: [
      {
        name: "main_query",
        query: {
          datasetName: "metrics",
          disaggregated: false,
          fields: [{ name: "measure(claim_count)", expression: "MEASURE(`claim_count`)" }],
        },
      },
    ],
    spec: {
      version: 2,
      widgetType: "counter",
      encodings: { value: { fieldName: "measure(claim_count)" } },
      frame: { showTitle: true, title: "Total Claims" },
    },
  },
};
const DASHBOARD = `${JSON.stringify(
  {
    datasets: [
      {
        name: "metrics",
        displayName: "Claim metrics",
        config: {
          version: "1.1",
          source: "claims_trend_metrics",
          dimensions: [{ name: "payer_name", expr: "payer_name" }],
          measures: [{ name: "claim_count", expr: "MEASURE(claim_count)" }],
        },
      },
    ],
    pages: [
      { name: "payers", displayName: "Payer Performance", pageType: "PAGE_TYPE_CANVAS", layout: [counter] },
    ],
  },
  null,
  2,
)}\n`;
const SPEC = parseDashboardSpec({
  name: "claim_rejection",
  title: "Claim rejection",
  widgets: [
    {
      page: "Global Filters",
      title: "Payer",
      type: "filter-multi-select",
      dataset: "metrics",
      fields: ["payer_name"],
      requirements: ["R1"],
    },
  ],
}).spec!;
const filter = (fieldName = "payer_name") => ({
  name: "payer_filter",
  queries: [
    {
      name: "payer_filter_metrics",
      query: {
        datasetName: "metrics",
        disaggregated: false,
        fields: [
          { name: "payer_name", expression: "`payer_name`" },
          { name: "payer_name_associativity", expression: "COUNT_IF(`associative_filter_predicate_group`)" },
        ],
      },
    },
  ],
  spec: {
    version: 2,
    widgetType: "filter-multi-select",
    encodings: { fields: [{ fieldName, queryName: "payer_filter_metrics" }] },
    frame: { showTitle: true, title: "Payer" },
  },
});
const reply = (widget = filter()) => JSON.stringify({ widgets: [{ page: "Global Filters", widget }] });

let client: SqlClient;
let issueId: number;
let prompts: CompletionRequest[];
let replies: string[];
let files: Map<string, { content: string; sha: string }>;
let commits: WriteRequest[];
let statements: string[];
let calls: { method: string; path: string; body?: unknown }[];
let devObjects: Set<string>;
let created: boolean;

const model: ModelProvider = {
  id: "fake",
  async complete(req) {
    prompts.push(req);
    return { text: replies.shift() ?? "nothing", model: "fake-model" };
  },
};

const workspace = {
  call: async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    calls.push({ method, path, body });
    if (path === "/api/2.1/unity-catalog/schemas") return {} as T;
    if (path === "/api/2.0/sql/warehouses")
      return { warehouses: [{ id: "wh1", name: "Serverless Starter Warehouse" }] } as T;
    if (path === "/api/2.0/sql/statements") {
      const sql = String((body as { statement: string }).statement);
      statements.push(sql);
      const made = /VIEW `workspace`\.`grain_dev_gr_1`\.`(\w+)`/.exec(sql);
      if (made) devObjects.add(made[1]!);
      return {
        statement_id: "s",
        status: { state: "SUCCEEDED" },
        manifest: { schema: { columns: [] } },
        result: { data_array: [] },
      } as T;
    }
    if (path.startsWith("/api/2.1/unity-catalog/tables/")) {
      const full = decodeURIComponent(path.slice("/api/2.1/unity-catalog/tables/".length));
      const [, schema, name] = full.split(".");
      if (schema === "dental_claims" || devObjects.has(name!)) return { full_name: full } as T;
      throw new WorkspaceError(404, "TABLE_DOES_NOT_EXIST", `${full} does not exist`);
    }
    if (method === "GET" && path.startsWith("/api/2.0/lakeview/dashboards?"))
      return {
        dashboards: created
          ? [{ dashboard_id: "dash1", display_name: "[GR-1] Claim rejection", lifecycle_state: "ACTIVE" }]
          : [],
      } as T;
    if (method === "POST" && path.startsWith("/api/2.0/lakeview/dashboards?")) {
      created = true;
      return { dashboard_id: "dash1" } as T;
    }
    if (
      path === "/api/2.0/workspace/mkdirs" ||
      path.endsWith("/published") ||
      path.startsWith("/api/2.0/permissions/")
    )
      return {} as T;
    if (method === "PATCH" && path.startsWith("/api/2.0/lakeview/dashboards/dash1?")) return {} as T;
    throw new Error(`unexpected ${method} ${path}`);
  },
};

const repo: SpecRepo = {
  readFile: async (p, branch) => files.get(`${branch}:${p}`) ?? null,
  listFiles: async (dir, branch) =>
    [...files.keys()].filter((k) => k.startsWith(`${branch}:${dir}/`)).map((k) => k.slice(branch.length + 1)),
  ensureBranch: async () => ({ created: false }),
  writeFile: async (req) => {
    commits.push(req);
    const sha = `b${commits.length}`;
    files.set(`${req.branch}:${req.path}`, { content: req.content, sha });
    return {
      state: "committed",
      commitSha: `c${commits.length}`,
      blobSha: sha,
      commitUrl: "https://example.com",
    };
  },
};

const deps = (): RunnerDeps => ({
  db: client,
  repo: {
    label: "acme/analytics@main",
    readFile: async (p: string) =>
      ({ ".grain/grain.yml": GRAIN_YML, ".grain/agents/build.md": DEFINITION })[p] ?? null,
  },
  workspace,
  model,
  specs: repo,
  agents: new Map([["build", buildAgent]]),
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
  issueId = (await createIssue(client, ANA, "acme/analytics", { title: "Payer filter", kind: "dashboard" }))
    .id;
  await saveDraft(
    client,
    ANA,
    issueId,
    "trd",
    0,
    renderTrd(
      { ...emptyTrd(), changes: `Add a payer filter.\n\n${dashboardBlock(SPEC)}` },
      "GR-1",
      "Payer filter",
    ),
  );
  await approveGate(client, issueId, "approve_design", ANA, "", {});
  prompts = [];
  replies = [];
  commits = [];
  statements = [];
  calls = [];
  devObjects = new Set();
  created = false;
  files = new Map();
  for (const branch of ["main", "grain/gr-1"]) {
    files.set(`${branch}:databricks/claim_rejection.lvdash.json`, { content: DASHBOARD, sha: "d" });
    files.set(`${branch}:metric_views/claims_trend_metrics.yml`, { content: VIEW_YML, sha: "v" });
    files.set(`${branch}:databricks.yml`, {
      content: "variables:\n  warehouse_id:\n    lookup:\n      warehouse: Serverless Starter Warehouse\n",
      sha: "y",
    });
  }
});

const start = async () => (await requestRun(client, { issueId, agent: "build", requestedBy: ANA })).id;

describe("the build agent on a dashboard", () => {
  it("edits the file until it passes, commits it with a prod resource, and publishes a dev dashboard the reader groups can edit", async () => {
    replies = [reply(filter("payer")), reply()];
    const result = await runAgent(deps(), await start());
    expect(result).toEqual({
      ok: true,
      message:
        "Built 1 dashboard (claim_rejection) in workspace.grain_dev_gr_1 from files committed to grain/gr-1. Risk is still high.",
    });
    // The first reply draws a field its query lacks; the second prompt says so.
    expect(prompts[1]!.user).toContain(
      "- widget Payer on Global Filters draws payer, which none of its queries returns.",
    );
    expect(commits.map((c) => c.path)).toEqual([
      "databricks/claim_rejection.lvdash.json",
      "resources/claim_rejection_dashboard.yml",
    ]);
    const file = JSON.parse(commits[0]!.content) as { pages: { displayName: string; pageType: string }[] };
    expect(file.pages.map((p) => [p.displayName, p.pageType])).toEqual([
      ["Payer Performance", "PAGE_TYPE_CANVAS"],
      ["Global Filters", "PAGE_TYPE_GLOBAL_FILTERS"],
    ]);
    const resource = parse(commits[1]!.content) as {
      targets: { prod: { resources: { dashboards: Record<string, Record<string, unknown>> } } };
    };
    expect(resource.targets.prod.resources.dashboards.claim_rejection).toMatchObject({
      file_path: "../databricks/claim_rejection.lvdash.json",
      warehouse_id: "${var.warehouse_id}",
      dataset_schema: "dental_claims",
    });

    // The reader may read the dev schema; main's metric view is made there for the dashboard.
    expect(statements[0]).toBe(
      "GRANT USE SCHEMA, SELECT ON SCHEMA `workspace`.`grain_dev_gr_1` TO `analytics-reviewers`",
    );
    expect(statements[1]).toMatch(
      /^CREATE OR REPLACE VIEW `workspace`\.`grain_dev_gr_1`\.`claims_trend_metrics`\nWITH METRICS/,
    );

    const create = calls.find(
      (c) => c.method === "POST" && c.path.startsWith("/api/2.0/lakeview/dashboards?"),
    )!;
    expect(create.path).toBe(
      "/api/2.0/lakeview/dashboards?dataset_catalog=workspace&dataset_schema=grain_dev_gr_1",
    );
    expect(create.body).toMatchObject({
      display_name: "[GR-1] Claim rejection",
      warehouse_id: "wh1",
      parent_path: "/Shared/grain/dev-dashboards",
      serialized_dashboard: commits[0]!.content,
    });
    expect(calls.find((c) => c.path.endsWith("/published"))!.body).toEqual({
      embed_credentials: false,
      warehouse_id: "wh1",
    });
    expect(calls.find((c) => c.path.startsWith("/api/2.0/permissions/"))).toEqual({
      method: "PATCH",
      path: "/api/2.0/permissions/dashboards/dash1",
      body: { access_control_list: [{ group_name: "analytics-reviewers", permission_level: "CAN_EDIT" }] },
    });

    // A second build updates the same dev dashboard and leaves what exists alone.
    calls = [];
    statements = [];
    replies = [reply()];
    expect((await runAgent(deps(), await start())).ok).toBe(true);
    expect(
      calls.some((c) => c.method === "PATCH" && c.path.startsWith("/api/2.0/lakeview/dashboards/dash1?")),
    ).toBe(true);
    expect(calls.some((c) => c.method === "POST" && c.path.startsWith("/api/2.0/lakeview/dashboards?"))).toBe(
      false,
    );
    expect(statements.filter((s) => s.startsWith("CREATE"))).toEqual([]);
  });

  it("gives up with the problems after three tries and commits nothing", async () => {
    replies = [reply(filter("x")), reply(filter("y")), "not json"];
    const result = await runAgent(deps(), await start());
    expect(result.ok).toBe(false);
    expect(result.message).toBe(
      "claim_rejection: no usable dashboard file after 3 tries: The model's reply was not JSON.",
    );
    expect(commits).toEqual([]);
  });
});
