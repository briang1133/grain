import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createEngineRegistry,
  parseModelLayout,
  testedRequirements,
  type EngineContext,
  type ModelLayout,
} from "@grain/core";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { lakeflowEngine, parseModel, parseTests } from "./index.ts";
import { listedFiles, relativePath } from "./resources.ts";
import { literal } from "./sql.ts";

const SAMPLE = join(import.meta.dirname, "../../../examples/sample-issue/layout.yml");
const sampleLayout = (): ModelLayout => {
  const { layout, problems } = parseModelLayout(parse(readFileSync(SAMPLE, "utf8")));
  expect(problems).toEqual([]);
  return layout!;
};

const PATHS = { pipelines: "pipelines", modelTests: "tests/models", resources: "resources" };
function repo(files: Record<string, string> = {}): EngineContext {
  const all = new Map(Object.entries(files));
  return {
    paths: PATHS,
    files: {
      readFile: async (p) => all.get(p) ?? null,
      listFiles: async (dir) =>
        [...all.keys()].filter((p) => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes("/")),
    },
  };
}

describe("the Lakeflow engine", () => {
  it("registers under the id lakeflow", () => {
    expect(createEngineRegistry([lakeflowEngine]).get("lakeflow")).toBe(lakeflowEngine);
  });

  it("says when build or test is given no workspace", async () => {
    const target = { issueKey: "GR-1", catalog: "workspace", schema: "grain_dev_gr_1" };
    await expect(lakeflowEngine.build(repo(), target, [])).rejects.toThrow("needs workspace access");
    await expect(lakeflowEngine.test(repo(), target, [])).rejects.toThrow("needs workspace access");
  });
});

describe("scaffold", () => {
  it("writes the sample mart's pipeline SQL: typed, commented columns, properties, and a marked placeholder query", async () => {
    const [model, tests] = await lakeflowEngine.scaffold(repo(), sampleLayout());
    expect(model!.path).toBe("pipelines/mart_payer_adjudication_monthly.sql");
    expect(tests!.path).toBe("tests/models/mart_payer_adjudication_monthly.sql");
    const sql = model!.content;
    expect(sql).toContain("CREATE OR REFRESH MATERIALIZED VIEW mart_payer_adjudication_monthly (");
    expect(sql).toContain(
      "  paid_amount DECIMAL(18,2) COMMENT 'Total paid amount of the month\\'s adjudicated claims.'",
    );
    expect(sql).toContain("-- grain:keys payer_organization_id, adjudication_month");
    expect(sql).toContain("'grain.layer' = 'mart'");
    expect(sql).toMatch(
      /-- grain:query:start\nSELECT CAST\(NULL AS STRING\) AS payer_organization_id, .*\nWHERE false\n-- grain:query:end/,
    );
  });

  it("writes a test for the key, each column test and each model test, every one naming its requirement", async () => {
    const layout = sampleLayout();
    const [, file] = await lakeflowEngine.scaffold(repo(), layout);
    const { tests, problems } = parseTests(file!.content);
    expect(problems).toEqual([]);
    expect(tests.map((t) => [t.name, t.requirement])).toEqual([
      ["mart_payer_adjudication_monthly__primary_key", "R1"],
      ["mart_payer_adjudication_monthly__payer_organization_id__relationship", "R5"],
      ["mart_payer_adjudication_monthly__payer_name__not_null", "R5"],
      ["mart_payer_adjudication_monthly__adjudicated_claim_count__range", "R2"],
      ["mart_payer_adjudication_monthly__median_days_to_adjudication__not_null", "R3"],
      ["mart_payer_adjudication_monthly__median_days_to_adjudication__range", "R3"],
      ["mart_payer_adjudication_monthly__p90_days_to_adjudication__not_null", "R3"],
      ["mart_payer_adjudication_monthly__row_count_matches_fact_claim", "R1"],
      ["mart_payer_adjudication_monthly__only_adjudicated_claims", "R2"],
      ["mart_payer_adjudication_monthly__p90_not_below_median", "R3"],
      ["mart_payer_adjudication_monthly__paid_amount_reconciles", "R4"],
    ]);
    // Every requirement R1 to R5 has at least one test (M2 criterion 3).
    expect([...testedRequirements(layout)].toSorted()).toEqual(["R1", "R2", "R3", "R4", "R5"]);
    const byName = Object.fromEntries(tests.map((t) => [t.name.split("__").slice(1).join("__"), t.sql]));
    expect(byName.primary_key).toBe(
      "SELECT payer_organization_id, adjudication_month, COUNT(*) AS rows FROM mart_payer_adjudication_monthly GROUP BY payer_organization_id, adjudication_month HAVING COUNT(*) > 1 OR payer_organization_id IS NULL OR adjudication_month IS NULL",
    );
    expect(byName.payer_organization_id__relationship).toBe(
      "SELECT m.payer_organization_id FROM mart_payer_adjudication_monthly AS m LEFT ANTI JOIN workspace.dental_claims.dim_organization AS r ON m.payer_organization_id = r.organization_id WHERE m.payer_organization_id IS NOT NULL",
    );
    expect(byName.only_adjudicated_claims).toContain("SUM(adjudicated_claim_count)");
    layout.tests[0]!.sql = "";
    const [, todo] = await lakeflowEngine.scaffold(repo(), layout);
    expect(todo!.content).toContain("-- grain:todo The build agent writes this query.");
  });

  it("round-trips a tests file and reports tests without a requirement or with a duplicate name", () => {
    const { problems } = parseTests(
      "-- test: a\n-- requirement: none\nSELECT 1;\n\n-- test: a\n-- requirement: R2\nSELECT 2;\n",
    );
    expect(problems).toEqual([
      { line: 1, message: "test a names no requirement ID" },
      { line: 5, message: "test a appears twice" },
    ]);
  });

  it("escapes text in SQL literals and keeps comments on one line", async () => {
    expect(literal("it's a \\ path\nnext")).toBe("'it\\'s a \\\\ path next'");
    const layout = sampleLayout();
    layout.description = "Line one\n-- DROP TABLE x";
    const [model] = await lakeflowEngine.scaffold(repo(), layout);
    expect(model!.content.split("\n").filter((l) => l.includes("DROP TABLE"))).toEqual([
      "-- mart_payer_adjudication_monthly: Line one -- DROP TABLE x",
      "COMMENT 'Line one -- DROP TABLE x'",
    ]);
  });
});

describe("model layouts", () => {
  it("rejects names that are not SQL names, unknown fields, bad types and keys that are not columns", () => {
    const layout = parse(readFileSync(SAMPLE, "utf8"));
    const bad = {
      ...layout,
      name: "mart; DROP TABLE x",
      owner_email: "x",
      keys: { primary: ["nope"], requirement: "R1" },
      columns: [{ ...layout.columns[0], type: "STRING) AS x --" }],
    };
    const { layout: parsed, problems } = parseModelLayout(bad);
    expect(parsed).toBeNull();
    expect(problems.map((p) => p.at).toSorted()).toEqual(
      ["columns.0.type", "keys.primary.0", "layout", "name"].toSorted(),
    );
  });

  it("requires every test to name a requirement", () => {
    const layout = parse(readFileSync(SAMPLE, "utf8"));
    layout.columns[1].tests = [{ type: "not_null" }];
    expect(parseModelLayout(layout).problems).toEqual([
      { at: "columns.1.tests.0.requirement", message: expect.stringContaining("") },
    ]);
  });
});

describe("describe", () => {
  it("reads columns, keys and what the query reads, telling repo models from outside tables", async () => {
    const [model] = await lakeflowEngine.scaffold(repo(), sampleLayout());
    const written = model!.content.replace(
      /-- grain:query:start[\s\S]*-- grain:query:end/,
      `-- grain:query:start
WITH adjudicated AS (
  SELECT * FROM workspace.dental_claims.fact_claim WHERE final_adjudication_date IS NOT NULL -- FROM not_a_table
)
SELECT a.payer_organization_id, o.organization_name AS payer_name, 'FROM fake' AS note
FROM adjudicated a JOIN workspace.dental_claims.dim_organization o ON o.organization_id = a.payer_organization_id
JOIN stg_payers p ON p.id = a.payer_organization_id
-- grain:query:end`,
    );
    const ctx = repo({
      "pipelines/mart_payer_adjudication_monthly.sql": written,
      "pipelines/stg_payers.sql":
        "CREATE OR REFRESH MATERIALIZED VIEW stg_payers AS SELECT * FROM workspace.dental_claims.dim_organization",
      "pipelines/rpt_slow_payers.sql":
        "CREATE OR REFRESH MATERIALIZED VIEW rpt_slow_payers AS SELECT * FROM mart_payer_adjudication_monthly",
    });
    const d = await lakeflowEngine.describe(ctx, {
      kind: "model",
      name: "mart_payer_adjudication_monthly",
      path: "pipelines/mart_payer_adjudication_monthly.sql",
    });
    expect(d.keys).toEqual(["payer_organization_id", "adjudication_month"]);
    expect(d.columns).toHaveLength(8);
    expect(d.columns.find((c) => c.name === "paid_amount")).toEqual({
      name: "paid_amount",
      type: "DECIMAL(18,2)",
      description: "Total paid amount of the month's adjudicated claims.",
    });
    expect(d.upstream).toEqual([
      { kind: "model", name: "stg_payers", path: "pipelines/stg_payers.sql" },
      "workspace.dental_claims.dim_organization",
      "workspace.dental_claims.fact_claim",
    ]);
    expect(d.downstream).toEqual([
      { kind: "model", name: "rpt_slow_payers", path: "pipelines/rpt_slow_payers.sql" },
    ]);
  });

  it("says when the file is missing or creates no model", async () => {
    const asset = { kind: "model" as const, name: "x", path: "pipelines/x.sql" };
    await expect(lakeflowEngine.describe(repo(), asset)).rejects.toThrow(
      "pipelines/x.sql is not in the analytics repo.",
    );
    await expect(lakeflowEngine.describe(repo({ "pipelines/x.sql": "SELECT 1" }), asset)).rejects.toThrow(
      "does not create",
    );
    expect(parseModel("SELECT 1")).toBeNull();
  });
});

const asset = (name: string) => ({ kind: "model" as const, name, path: `pipelines/${name}.sql` });

describe("deployResources", () => {
  const prod = { catalog: "workspace", schema: "dental_claims" };

  it("writes one serverless prod pipeline listing each model's file", async () => {
    const [file] = await lakeflowEngine.deployResources(repo(), prod, [asset("mart_b"), asset("mart_a")]);
    expect(file).toEqual({
      path: "resources/grain_models.pipeline.yml",
      content: [
        "# Generated by Grain: the pipeline that deploys the models Grain builds to prod.",
        "# Grain adds a line for each new model; it keeps the lines that are here.",
        "# Only the prod target has it: Grain builds each issue in its own dev pipeline and schema.",
        "targets:",
        "  prod:",
        "    resources:",
        "      pipelines:",
        "        grain_models:",
        '          name: "[${bundle.target}] Grain models"',
        "          serverless: true",
        "          catalog: workspace",
        "          schema: dental_claims",
        "          channel: CURRENT",
        "          libraries:",
        "            - file:",
        "                path: ../pipelines/mart_a.sql",
        "            - file:",
        "                path: ../pipelines/mart_b.sql",
        "",
      ].join("\n"),
    });
    expect(
      (
        parse(file!.content) as {
          targets: { prod: { resources: { pipelines: { grain_models: { schema: string } } } } };
        }
      ).targets.prod.resources.pipelines.grain_models.schema,
    ).toBe("dental_claims");
  });

  it("keeps the models already listed, and changes nothing when nothing is new", async () => {
    const [first] = await lakeflowEngine.deployResources(repo(), prod, [asset("mart_a")]);
    const ctx = repo({ [first!.path]: first!.content });
    const [second] = await lakeflowEngine.deployResources(ctx, prod, [asset("mart_b")]);
    expect(listedFiles(second!.content, "resources")).toEqual([
      "pipelines/mart_a.sql",
      "pipelines/mart_b.sql",
    ]);
    expect(await lakeflowEngine.deployResources(ctx, prod, [asset("mart_a")])).toEqual([]);
  });

  it("refuses files outside the pipelines folder", async () => {
    await expect(
      lakeflowEngine.deployResources(repo(), prod, [{ kind: "model", name: "x", path: "elsewhere/x.sql" }]),
    ).rejects.toThrow("is not a pipeline SQL file in pipelines/");
  });

  it("computes paths relative to the resources folder", () => {
    expect(relativePath("resources", "pipelines/a.sql")).toBe("../pipelines/a.sql");
    expect(relativePath("bundle/resources", "pipelines/a.sql")).toBe("../../pipelines/a.sql");
    expect(relativePath("models", "models/a.sql")).toBe("a.sql");
  });
});

describe("lineage", () => {
  it("lists every model in the pipelines folder with what it reads", async () => {
    const ctx = repo({
      "pipelines/a.sql": "CREATE OR REFRESH MATERIALIZED VIEW stg_a AS SELECT * FROM raw_a",
      "pipelines/b.sql":
        "CREATE OR REFRESH MATERIALIZED VIEW mart_b AS WITH x AS (SELECT * FROM stg_a) SELECT * FROM x JOIN dim_c USING (id)",
      "pipelines/notes.md": "not a model",
    });
    expect(await lakeflowEngine.lineage(ctx)).toEqual([
      { asset: { kind: "model", name: "stg_a", path: "pipelines/a.sql" }, reads: ["raw_a"] },
      { asset: { kind: "model", name: "mart_b", path: "pipelines/b.sql" }, reads: ["dim_c", "stg_a"] },
    ]);
  });
});
