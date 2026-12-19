import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { checkLayouts, metricViewBlock, metricViewBlocks } from "../documents/layouts.ts";
import { emptyTrd } from "../documents/trd.ts";
import {
  createMetricViewStatement,
  metricViewTestStatement,
  readMetricViewTest,
  layoutFromMetricView,
  measuredRequirements,
  metricViewPath,
  metricViewYaml,
  parseMetricViewLayout,
  type MetricViewLayoutInput,
} from "./metric-view.ts";

const LAYOUT: MetricViewLayoutInput = {
  name: "claims_trend_metrics",
  description: "Claims trend metrics.",
  source: "workspace.dental_claims.fact_claim",
  joins: [
    {
      name: "payer",
      source: "workspace.dental_claims.dim_organization",
      on: "source.payer_organization_id = payer.organization_id",
    },
  ],
  dimensions: [
    {
      name: "service_month",
      expr: "DATE_TRUNC('MONTH', source.service_date)",
      description: "Month of service.",
    },
    { name: "payer_name", expr: "payer.organization_name" },
  ],
  measures: [
    {
      name: "denial_rate",
      expr: "SUM(CASE WHEN source.claim_status = 'denied' THEN 1 ELSE 0 END) / NULLIF(COUNT(1), 0)",
      description: "Denied claims over adjudicated claims.",
      requirements: ["R1", "R2"],
    },
    { name: "total_paid_amount", expr: "SUM(source.paid_amount)", description: "Total paid." },
  ],
  compare_by: ["service_month"],
};

// A file shaped like the sample repo's metric_views/claims_trend_metrics.yml, which Grain did not write.
const EXISTING = `# claims_trend_metrics: a Unity Catalog metric view.
version: 1.1
comment: Claims trend metrics with separate rejection and denial definitions.
source: workspace.dental_claims.fact_claim
joins:
  - name: payer
    source: workspace.dental_claims.dim_organization
    on: source.payer_organization_id = payer.organization_id
fields:
  - name: service_date
    expr: source.service_date
    comment: Date of service.
measures:
  - name: claim_count
    expr: COUNT(1)
    comment: Claims.
`;

describe("metric view layouts", () => {
  it("accepts a layout and fills the defaults", () => {
    const { layout, problems } = parseMetricViewLayout(LAYOUT);
    expect(problems).toEqual([]);
    expect(layout!.dimensions[1]!.description).toBe("");
    expect(layout!.measures[1]!.requirements).toEqual([]);
    expect([...measuredRequirements(layout!)]).toEqual(["R1", "R2"]);
    expect(metricViewPath("metric_views", layout!.name)).toBe("metric_views/claims_trend_metrics.yml");
  });

  it("says what is wrong, and where", () => {
    const { layout, problems } = parseMetricViewLayout({
      ...LAYOUT,
      source: "fact_claim",
      joins: [{ name: "source", source: "a.b.c", on: "x" }],
      dimensions: [
        { name: "Service Month", expr: "x" },
        { name: "denial_rate", expr: "y" },
      ],
      measures: [{ name: "denial_rate", expr: "1 $$ DROP", description: "d", requirements: ["X1"] }],
      compare_by: ["nope"],
    });
    expect(layout).toBeNull();
    const at = problems.map((p) => p.at);
    expect(at).toEqual(
      expect.arrayContaining(["source", "dimensions.0.name", "measures.0.expr", "measures.0.requirements.0"]),
    );
    expect(problems.find((p) => p.at === "measures.0.expr")!.message).toBe("must not contain $$");
  });

  it("checks names across joins, dimensions and measures, and what the comparison groups by", () => {
    const { problems } = parseMetricViewLayout({
      ...LAYOUT,
      joins: [{ name: "source", source: "a.b.c", on: "x" }],
      dimensions: [{ name: "payer", expr: "x" }],
      measures: [{ name: "payer", expr: "COUNT(1)", description: "d" }],
      compare_by: ["service_month"],
    });
    expect(problems.map((p) => p.message)).toEqual(
      expect.arrayContaining([
        '"source" names the fact table; use another name',
        '"payer" is already a dimension',
        '"service_month" is not a dimension',
      ]),
    );
  });

  it("writes Databricks' YAML, spec 1.1, with each measure's requirements in its comment", () => {
    const yaml = metricViewYaml(parseMetricViewLayout(LAYOUT).layout!);
    expect(yaml.split("\n")[0]).toBe(
      "# claims_trend_metrics: a Unity Catalog metric view, kept by Grain (docs/findings/m3-metric-view-docs.md).",
    );
    const doc = parse(yaml) as Record<string, any>;
    expect(Object.keys(doc)).toEqual(["version", "comment", "source", "joins", "fields", "measures"]);
    expect(doc.version).toBe("1.1");
    expect(doc.joins[0].on).toBe("source.payer_organization_id = payer.organization_id");
    expect(doc.fields[1]).toEqual({ name: "payer_name", expr: "payer.organization_name" });
    expect(doc.measures[0].comment).toBe("[R1, R2] Denied claims over adjudicated claims.");
    expect(doc.measures[1].comment).toBe("Total paid.");
    // Grain's own keys stay in the TRD.
    expect(yaml).not.toContain("compare_by");
    expect(yaml).not.toContain("requirements");
  });

  it("reads back what it writes", () => {
    const layout = parseMetricViewLayout(LAYOUT).layout!;
    const back = layoutFromMetricView(layout.name, metricViewYaml(layout));
    expect(back.problems).toEqual([]);
    expect(back.layout).toEqual({ ...layout, compare_by: [] });
  });

  it("reads a metric view Grain did not write, so it can change it", () => {
    const { layout, problems } = layoutFromMetricView("claims_trend_metrics", EXISTING);
    expect(problems).toEqual([]);
    expect(layout).toMatchObject({
      description: "Claims trend metrics with separate rejection and denial definitions.",
      joins: [{ name: "payer", on: "source.payer_organization_id = payer.organization_id" }],
      dimensions: [{ name: "service_date", expr: "source.service_date", description: "Date of service." }],
      measures: [{ name: "claim_count", description: "Claims.", requirements: [] }],
    });
  });

  it("will not edit what it cannot keep, and never throws", () => {
    expect(
      layoutFromMetricView("v", `${EXISTING}materialization:\n  schedule: every 1 hour\n`).problems[0]!
        .message,
    ).toBe("uses materialization, which Grain does not edit yet");
    expect(layoutFromMetricView("v", "a: [").problems[0]!.message).toMatch(/^is not valid YAML/);
    expect(layoutFromMetricView("v", "- 1").layout).toBeNull();
  });
});

const trd = (changes: string) => ({ ...emptyTrd(), changes });

describe("metric view layouts in a TRD", () => {
  const prd = [
    { id: "R1", text: "Denial rate", acceptance: "" },
    { id: "R2", text: "By month", acceptance: "" },
    { id: "R3", text: "By payer", acceptance: "" },
  ];

  it("finds each block, and counts its measures' requirements as covered", () => {
    const layout = parseMetricViewLayout(LAYOUT).layout!;
    const changes = `Change the view.\n\n${metricViewBlock(layout)}\n`;
    expect(metricViewBlocks(changes).map((b) => b.layout?.name)).toEqual(["claims_trend_metrics"]);
    expect(checkLayouts(trd(changes), prd).map((p) => p.message)).toEqual([
      "R3 has no test in any model layout or measure in any metric view layout.",
    ]);
  });

  it("reports a block that does not validate", () => {
    const changes = "```yaml grain-metric-view\nname: v\n```\n";
    expect(checkLayouts(trd(changes))[0]!.message).toMatch(/^Metric view layout 1 /);
  });
});

describe("creating a metric view", () => {
  const layout = parseMetricViewLayout(LAYOUT).layout!;
  it("wraps the repo's YAML in CREATE OR REPLACE VIEW ... WITH METRICS, in the target schema", () => {
    const sql = createMetricViewStatement({ catalog: "workspace", schema: "grain_dev_gr_1" }, layout);
    expect(
      sql.startsWith(
        "CREATE OR REPLACE VIEW `workspace`.`grain_dev_gr_1`.`claims_trend_metrics`\nWITH METRICS\nLANGUAGE YAML\nAS $$\n",
      ),
    ).toBe(true);
    expect(sql).toContain(metricViewYaml(layout).trimEnd());
    expect(sql.endsWith("\n$$")).toBe(true);
  });

  it("refuses a schema name it cannot write, and $$ in a description", () => {
    expect(() => createMetricViewStatement({ catalog: "workspace", schema: "x`; DROP" }, layout)).toThrow(
      /is not a catalog or schema name/,
    );
    expect(() =>
      createMetricViewStatement({ catalog: "w", schema: "s" }, { ...layout, description: "costs $$ money" }),
    ).toThrow("The metric view claims_trend_metrics has $$ in its YAML; remove it from its descriptions.");
  });
});

describe("testing a measure", () => {
  const layout = parseMetricViewLayout(LAYOUT).layout!;
  const target = { catalog: "workspace", schema: "grain_dev_gr_1" };
  const first = layout.measures[0]!;

  it("compares the view with the same expressions in plain SQL over the source, by compare_by", () => {
    const sql = metricViewTestStatement(target, layout, first.name);
    const view = "`workspace`.`grain_dev_gr_1`.`claims_trend_metrics`";
    expect(sql).toContain(`(SELECT MEASURE(\`${first.name}\`) FROM ${view}) AS grain_total`);
    expect(sql).toContain(`FROM ${layout.source} AS source`);
    expect(sql).toContain(`LEFT JOIN ${layout.joins[0]!.source} AS \`payer\` ON (${layout.joins[0]!.on})`);
    expect(sql).toContain(`(${first.expr}) AS grain_value`);
    for (const c of layout.compare_by) expect(sql).toContain(`v.\`${c}\` <=> p.\`${c}\``);
    expect(sql).toContain("GROUP BY ALL");
  });

  it("compares totals when there is no compare_by, and only checks a composed measure for a value", () => {
    const ungrouped = metricViewTestStatement(target, { ...layout, compare_by: [] }, first.name);
    expect(ungrouped).toContain("FULL OUTER JOIN p ON TRUE");
    expect(ungrouped).not.toContain("GROUP BY");
    const composed = {
      ...layout,
      measures: [
        ...layout.measures,
        { name: "ratio", expr: "MEASURE(a) / MEASURE(b)", description: "R.", requirements: [] },
      ],
    };
    expect(metricViewTestStatement(target, composed, "ratio")).toMatch(/^SELECT \(SELECT MEASURE\(`ratio`\)/);
    expect(() => metricViewTestStatement(target, layout, "nope")).toThrow(
      "claims_trend_metrics has no measure nope.",
    );
  });

  it("passes a measure that returns a value and matches, and says why one fails", () => {
    expect(readMetricViewTest(layout, "m", ["10", "4", "0"])).toEqual({
      passed: true,
      detail: `m returns 10 and matches plain SQL over the source by ${layout.compare_by.join(", ")} (4 groups).`,
    });
    expect(readMetricViewTest(layout, "m", [null, "4", "0"]).passed).toBe(false);
    expect(readMetricViewTest(layout, "m", ["10", "4", "2"]).detail).toMatch(/in 2 of 4 groups\.$/);
    expect(readMetricViewTest(layout, "m", ["10", null, null]).passed).toBe(true);
  });
});
