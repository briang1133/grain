import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { parseModelLayout } from "../models/layout.ts";
import { parseMetricViewLayout } from "../models/metric-view.ts";
import {
  checkLayouts,
  entryFor,
  joinChanges,
  layoutBlock,
  layoutEntry,
  metricViewBlock,
  metricViewEntry,
  metricViewEntryFor,
  splitChanges,
} from "./layouts.ts";
import { emptyTrd } from "./trd.ts";

const examples = join(import.meta.dirname, "../../../../examples/sample-issue");
const layout = parseModelLayout(parse(readFileSync(join(examples, "layout.yml"), "utf8"))).layout!;

const CHANGES = `Add pipelines/mart_payer_adjudication_monthly.sql. [R1]

### Model \`mart_payer_adjudication_monthly\`

${layoutBlock(layout)}

Also update the README.

\`\`\`yaml grain-model
name: [broken
\`\`\``;

describe("Proposed changes as prose and layouts", () => {
  it("takes each layout and its heading out of the prose, and keeps invalid YAML as written", () => {
    const { prose, layouts } = splitChanges(CHANGES);
    expect(prose).toBe("Add pipelines/mart_payer_adjudication_monthly.sql. [R1]\n\nAlso update the README.");
    expect(layouts).toHaveLength(2);
    expect(layouts[0]!.layout).toEqual(layout);
    expect(layouts[1]).toMatchObject({ yaml: "name: [broken", layout: null });
    expect(layouts[1]!.problems[0]).toMatch(/^is not valid YAML/);
  });

  it("puts them back as the design agent writes them, so a second split gives the same", () => {
    const { prose, layouts, metricViews } = splitChanges(CHANGES);
    expect(metricViews).toEqual([]);
    const joined = joinChanges(prose, layouts);
    expect(
      joined.startsWith(
        "Add pipelines/mart_payer_adjudication_monthly.sql. [R1]\n\nAlso update the README.\n\n### Model `mart_payer_adjudication_monthly`\n\n```yaml grain-model\nname: mart_payer_adjudication_monthly",
      ),
    ).toBe(true);
    expect(joined).toContain("### Model `unnamed`\n\n```yaml grain-model\nname: [broken\n```");
    expect(splitChanges(joined)).toEqual({ prose, layouts, metricViews: [] });
  });

  it("reads YAML a person typed, and turns a form's layout into an entry", () => {
    expect(layoutEntry("")).toMatchObject({ layout: null });
    expect(layoutEntry("name: x")).toMatchObject({
      layout: null,
      problems: expect.arrayContaining([expect.stringMatching(/^description/)]),
    });
    const e = entryFor(layout);
    expect(layoutEntry(e.yaml).layout).toEqual(layout);
  });
});

const view = parseMetricViewLayout({
  name: "claims_trend_metrics",
  description: "Claims trend metrics.",
  source: "workspace.dental_claims.fct_claims",
  dimensions: [{ name: "claim_month", expr: "DATE_TRUNC('MONTH', source.submitted_at)" }],
  measures: [{ name: "claim_count", expr: "COUNT(1)", description: "Claims.", requirements: ["R1"] }],
}).layout!;

describe("metric view layouts in Proposed changes", () => {
  const changes = `${CHANGES}\n\n### Metric view \`claims_trend_metrics\`\n\n${metricViewBlock(view)}\n\n\`\`\`yaml grain-metric-view\nname: [broken\n\`\`\``;

  it("takes each metric view and its heading out of the prose, beside the models", () => {
    const { prose, layouts, metricViews } = splitChanges(changes);
    expect(prose).toBe("Add pipelines/mart_payer_adjudication_monthly.sql. [R1]\n\nAlso update the README.");
    expect(layouts).toHaveLength(2);
    expect(metricViews).toHaveLength(2);
    expect(metricViews[0]!.layout).toEqual(view);
    expect(metricViews[1]).toMatchObject({ yaml: "name: [broken", layout: null });
  });

  it("puts them back after the models, so a second split gives the same", () => {
    const split = splitChanges(changes);
    const joined = joinChanges(split.prose, split.layouts, split.metricViews);
    expect(joined).toContain(
      "### Metric view `claims_trend_metrics`\n\n```yaml grain-metric-view\nname: claims_trend_metrics",
    );
    expect(joined).toContain("### Metric view `unnamed`\n\n```yaml grain-metric-view\nname: [broken\n```");
    expect(splitChanges(joined)).toEqual(split);
  });

  it("reads YAML a person typed, and turns a form's layout into an entry", () => {
    expect(metricViewEntry("")).toMatchObject({ layout: null });
    expect(metricViewEntry("name: x").problems).toEqual(
      expect.arrayContaining([expect.stringMatching(/^description/)]),
    );
    expect(metricViewEntry(metricViewEntryFor(view).yaml).layout).toEqual(view);
  });
});

describe("relationship tests in the TRD's layouts", () => {
  const withRelationship = (to: string) => ({
    ...layout,
    columns: layout.columns.map((c) =>
      c.name === "payer_organization_id"
        ? {
            ...c,
            tests: [{ type: "relationship" as const, requirement: "R5", to, column: "organization_id" }],
          }
        : c,
    ),
  });
  const problems = (to: string) =>
    checkLayouts({ ...emptyTrd(), changes: layoutBlock(withRelationship(to)) }).map((p) => p.message);

  it("accepts a table named in full", () => {
    expect(problems("workspace.dental_claims.dim_organization")).toEqual([]);
  });

  it("stops approval for a bare table name, which the dev schema cannot find, and for the model itself", () => {
    expect(problems("dim_organization")).toEqual([
      "mart_payer_adjudication_monthly.payer_organization_id has a relationship test against dim_organization, which is not a model in this TRD; name the table in full, such as workspace.dental_claims.dim_organization.",
    ]);
    expect(problems("mart_payer_adjudication_monthly")).toEqual([
      "mart_payer_adjudication_monthly.payer_organization_id has a relationship test against its own model, which can never pass; test against another table's key, or use a model test.",
    ]);
    expect(
      checkLayouts({ ...emptyTrd(), changes: layoutBlock(withRelationship("dim_organization")) }).every(
        (p) => p.severity === "error",
      ),
    ).toBe(true);
  });
});
