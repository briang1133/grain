import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  createEngineRegistry,
  parseModelLayout,
  type CompletionRequest,
  type Engine,
  type ModelProvider,
} from "@grain/core";
import {
  carryCriteria,
  emptyTrd,
  layoutBlock,
  metricViewBlock,
  parsePrd,
  renderTrd,
} from "@grain/core/documents";
import { parseMetricViewLayout } from "@grain/core/metric-views";
import {
  approveGate,
  createIssue,
  MIGRATIONS,
  requestRun,
  runMigrations,
  saveDraft,
  type SqlClient,
} from "@grain/db";
import { lakeflowEngine, parseTests } from "@grain/engine-lakeflow";
import type { SpecRepo, WriteRequest } from "@grain/github";
import { parse } from "yaml";
import { beforeEach, describe, expect, it } from "vitest";
import { BUILD_AUTHOR, buildAgent } from "./agents/build.ts";
import { runAgent, type RunnerDeps } from "./runner.ts";

const ANA = "ana@example.com";
const examples = join(import.meta.dirname, "../../examples/sample-issue");
const QUERY = readFileSync(join(examples, "query.sql"), "utf8")
  .split("\n")
  .filter((l) => !l.startsWith("--"))
  .join("\n")
  .trim();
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
  "# Build agent\n\n## Trigger\nAsked.\n\n## Input\nThe TRD.\n\n## Action\nBuilds.\n\n## Output\nSQL.\n\n## Handoff\nTests.\n";

let client: SqlClient;
let issueId: number;
let prompts: CompletionRequest[];
let replies: string[];
let files: Map<string, { content: string; sha: string }>;
let commits: WriteRequest[];
let statements: string[];
let builds: number;
let buildFails: number;

const model: ModelProvider = {
  id: "fake",
  async complete(req) {
    prompts.push(req);
    return { text: replies.shift() ?? "nothing", model: "fake-model" };
  },
};

const reply = (query = QUERY) => JSON.stringify({ query, tests: [] });

// The warehouse: a query that names a column the layout lacks fails to compile; one that leaves out
// the casts reports the wrong types; anything else returns the layout's columns.
const workspace = {
  call: async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    if (path === "/api/2.1/unity-catalog/schemas") return {} as T;
    if (path === "/api/2.0/sql/warehouses")
      return { warehouses: [{ id: "1807b65354242948", name: "serverless-starter" }] } as T;
    if (path === "/api/2.0/sql/statements") {
      const sql = String((body as { statement: string }).statement);
      statements.push(sql);
      if (sql.includes("no_such_column") || sql.includes("COUNT(broken)"))
        return {
          statement_id: "s",
          status: { state: "FAILED", error: { message: "[UNRESOLVED_COLUMN] no_such_column" } },
        } as T;
      const columns = LAYOUT.columns.map((c) => ({
        name: c.name,
        type_text: sql.includes("uncast") && c.type === "DOUBLE" ? "INT" : c.type,
      }));
      return {
        statement_id: "s",
        status: { state: "SUCCEEDED" },
        manifest: { schema: { columns } },
        result: { data_array: [] },
      } as T;
    }
    if (path.startsWith("/api/2.1/unity-catalog/tables")) return { tables: [] } as T;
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

const engine: Engine = {
  ...lakeflowEngine,
  build: async (_ctx, _target, assets) => {
    builds++;
    return assets.map((asset) =>
      buildFails-- > 0 ? { asset, ok: false, detail: "[DIVIDE_BY_ZERO] at row 7" } : { asset, ok: true },
    );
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
  issueId = (await createIssue(client, ANA, "acme/analytics", { title: "Payer mart", kind: "model" })).id;
  const trd = {
    ...emptyTrd(),
    criteria: carryCriteria(PRD.requirements),
    changes: `Add the mart.\n\n${layoutBlock(LAYOUT)}`,
  };
  await saveDraft(client, ANA, issueId, "trd", 0, renderTrd(trd, "GR-1", "Payer mart"));
  prompts = [];
  replies = [];
  files = new Map();
  commits = [];
  statements = [];
  builds = 0;
  buildFails = 0;
});

const start = async () => (await requestRun(client, { issueId, agent: "build", requestedBy: ANA })).id;
const approve = () => approveGate(client, issueId, "approve_design", ANA, "", {});

describe("the build agent", () => {
  it("writes the query, checks it compiles with the layout's columns, commits the model and its tests, and builds in the dev schema", async () => {
    await approve();
    replies = [reply()];
    const result = await runAgent(deps(), await start());
    expect(result).toEqual({
      ok: true,
      message:
        "Built 1 model (mart_payer_adjudication_monthly) in workspace.grain_dev_gr_1 from files committed to grain/gr-1. Listed them in resources/grain_models.pipeline.yml for the prod deploy. Risk is still high.",
    });
    expect(statements[0]).toBe(`SELECT * FROM (\n${QUERY}\n) AS grain_check LIMIT 0`);
    expect(commits.map((c) => [c.path, c.branch, c.author])).toEqual([
      ["pipelines/mart_payer_adjudication_monthly.sql", "grain/gr-1", BUILD_AUTHOR],
      ["tests/models/mart_payer_adjudication_monthly.sql", "grain/gr-1", BUILD_AUTHOR],
      ["resources/grain_models.pipeline.yml", "grain/gr-1", BUILD_AUTHOR],
    ]);
    // The prod pipeline lists the model, in prod's schema, for the deploy after the merge.
    expect(commits[2]!.content).toContain("path: ../pipelines/mart_payer_adjudication_monthly.sql");
    expect(commits[2]!.content).toContain("schema: dental_claims");
    const sql = commits[0]!.content;
    expect(sql).toContain("CREATE OR REFRESH MATERIALIZED VIEW mart_payer_adjudication_monthly (");
    expect(sql).toContain(`-- grain:query:start\n${QUERY}\n-- grain:query:end`);
    expect(parseTests(commits[1]!.content).tests.map((t) => t.requirement)).toContain("R4");
    expect(builds).toBe(1);
  });

  it("asks again with what is wrong: a query that is not one read-only SELECT, one that does not compile, columns of the wrong type", async () => {
    await approve();
    replies = [
      reply("DROP TABLE x"),
      reply(`${QUERY} -- no_such_column`.replace("COUNT(*)", "COUNT(no_such_column)")),
      reply(
        QUERY.replace("SELECT\n  a.payer_organization_id", "SELECT /* uncast */\n  a.payer_organization_id"),
      ),
    ];
    const result = await runAgent(deps(), await start());
    expect(result.ok).toBe(false);
    expect(result.message).toContain("no usable query after 3 tries");
    expect(prompts[1]!.user).toContain("The query must start with SELECT or WITH.");
    expect(prompts[1]!.user).toContain("The query must only read: it uses DROP.");
    expect(prompts[2]!.user).toContain("The query does not compile: [UNRESOLVED_COLUMN] no_such_column");
    expect(result.message).toContain("median_days_to_adjudication is INT; the layout says DOUBLE. Cast it.");
    expect(commits).toEqual([]);
  });

  it("gives the build's error back to the model once and builds again", async () => {
    await approve();
    buildFails = 1;
    replies = [reply(), reply(`${QUERY}\n`)];
    expect((await runAgent(deps(), await start())).ok).toBe(true);
    expect(prompts[1]!.user).toContain("The pipeline build failed: [DIVIDE_BY_ZERO] at row 7");
    expect(builds).toBe(2);
  });

  it("commits each metric view's YAML and creates it in the dev schema, with no model to ask (M3)", async () => {
    await approve();
    const view = parseMetricViewLayout({
      name: "claims_trend_metrics",
      description: "Claims trend metrics.",
      source: "workspace.dental_claims.fact_claim",
      dimensions: [{ name: "claim_month", expr: "DATE_TRUNC('MONTH', source.submitted_at)" }],
      measures: [{ name: "claim_count", expr: "COUNT(1)", description: "Claims.", requirements: ["R1"] }],
      compare_by: ["claim_month"],
    }).layout!;
    const save = (layout: typeof view, version: number) =>
      saveDraft(
        client,
        ANA,
        issueId,
        "trd",
        version,
        renderTrd({ ...emptyTrd(), changes: `Change the view.\n\n${metricViewBlock(layout)}` }, "GR-1", "x"),
      );
    await save(view, 1);
    const result = await runAgent({ ...deps(), model: null }, await start());
    expect(result).toEqual({
      ok: true,
      message:
        "Built 1 metric view (claims_trend_metrics) in workspace.grain_dev_gr_1 from files committed to grain/gr-1. Risk is still high.",
    });
    expect(commits.map((c) => c.path)).toEqual(["metric_views/claims_trend_metrics.yml"]);
    expect(commits[0]!.content).toContain('comment: "[R1] Claims."');
    expect(statements).toEqual([
      `CREATE OR REPLACE VIEW \`workspace\`.\`grain_dev_gr_1\`.\`claims_trend_metrics\`\nWITH METRICS\nLANGUAGE YAML\nAS $$\n${commits[0]!.content.trimEnd()}\n$$`,
    ]);
    expect(prompts).toEqual([]);
    expect(builds).toBe(0);

    // A view the warehouse refuses goes back to a person with the reason.
    await save({ ...view, measures: [{ ...view.measures[0]!, expr: "COUNT(broken)" }] }, 2);
    const failed = await runAgent({ ...deps(), model: null }, await start());
    expect(failed.message).toBe(
      "The metric view build failed; fix the layout in the TRD and approve the design again: claims_trend_metrics: [UNRESOLVED_COLUMN] no_such_column",
    );
  });

  it("needs an approved design with valid layouts", async () => {
    expect((await runAgent(deps(), await start())).message).toBe(
      "The design is not approved. The build agent builds from an approved design.",
    );
    await approve();
    await saveDraft(
      client,
      ANA,
      issueId,
      "trd",
      1,
      renderTrd({ ...emptyTrd(), changes: "No layouts." }, "GR-1", "x"),
    );
    expect((await runAgent(deps(), await start())).message).toBe(
      "The approved TRD has no model layouts, metric view layouts or dashboard specs to build.",
    );
  });
});
