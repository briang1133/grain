import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { checkLayouts, metricViewBlock, metricViewBlocks } from "../documents/layouts.ts";
import { emptyTrd } from "../documents/trd.ts";
import {
  createMetricViewStatement,
  describeMetricViewDiff,
  measureDiffStatement,
  readMeasureDiff,
  type MetricViewDiff,
  metricViewTestStatement,
  readMetricViewTest,
  layoutFromMetricView,
  measuredRequirements,
  metricViewPath,
  metricViewYaml,
  parseMetricViewLayout,
  type MetricViewLayoutInput,
  formatDimension,
  formatMeasure,
  measureChange,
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
      "R3 has no test in any model layout, measure in any metric view layout, or widget in any dashboard spec.",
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

const measureDiff = (measure: string, status: "compared" | "new" | "removed" | "failed", changed = 0) => ({
  measure,
  status,
  groups: 3,
  changed,
  baseTotal: null,
  issueTotal: null,
  rows: [],
});

describe("comparing a measure with main's version", () => {
  const base = { catalog: "workspace", schema: "grain_dev_gr_1_base" };
  const issue = { catalog: "workspace", schema: "grain_dev_gr_1" };

  it("groups both views by compare_by, joins the groups and puts changed ones first", () => {
    const sql = measureDiffStatement(base, issue, "v", "paid", ["claim_month"]);
    expect(sql).toContain(
      "b AS (SELECT `claim_month`, MEASURE(`paid`) AS grain_value FROM `workspace`.`grain_dev_gr_1_base`.`v` GROUP BY ALL)",
    );
    expect(sql).toContain(
      "i AS (SELECT `claim_month`, MEASURE(`paid`) AS grain_value FROM `workspace`.`grain_dev_gr_1`.`v` GROUP BY ALL)",
    );
    expect(sql).toContain("FROM b FULL OUTER JOIN i ON b.`claim_month` <=> i.`claim_month`");
    expect(sql).toContain("ORDER BY grain_changed DESC, `claim_month`\nLIMIT 50");
    expect(measureDiffStatement(base, issue, "v", "paid", [])).toContain("ON TRUE");
    expect(() => measureDiffStatement(base, issue, "v", "paid", ["x; drop"])).toThrow(/is not a name/);
  });

  it("reads the rows by column name", () => {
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
    const d = readMeasureDiff("paid", ["claim_month"], {
      columns,
      rows: [
        ["2026-01-01", "10", "12", "true", "3", "1", "30", "32"],
        ["2026-02-01", "10", "10", "false", "3", "1", "30", "32"],
      ],
    });
    expect(d).toMatchObject({
      measure: "paid",
      status: "compared",
      groups: 3,
      changed: 1,
      baseTotal: "30",
      issueTotal: "32",
    });
    expect(d.rows[0]).toEqual({
      dims: { claim_month: "2026-01-01" },
      base: "10",
      issue: "12",
      changed: true,
    });
    expect(readMeasureDiff("paid", [], { columns, rows: [] })).toMatchObject({
      groups: 0,
      changed: 0,
      rows: [],
    });
  });

  it("sums a view's comparison up in one line", () => {
    const asset = { kind: "metric_view" as const, name: "v", path: "metric_views/v.yml" };
    const d: MetricViewDiff = {
      asset,
      status: "compared",
      compareBy: ["claim_month"],
      measures: [
        measureDiff("paid", "compared", 1),
        measureDiff("count", "compared"),
        measureDiff("ratio", "new"),
        measureDiff("old", "removed"),
      ],
    };
    expect(describeMetricViewDiff(d)).toBe(
      "v: paid changed in 1 of 3 groups (by claim_month); new: ratio; removed: old.",
    );
    expect(describeMetricViewDiff({ ...d, measures: [measureDiff("count", "compared")] })).toBe(
      "v: no measure changed by claim_month.",
    );
    expect(describeMetricViewDiff({ ...d, status: "new", measures: [] })).toBe(
      "v is new: main has no such metric view.",
    );
  });
});

describe("measure values for people", () => {
  it("shows a small rate to four significant figures, so a move in its third decimal shows", () => {
    expect(formatMeasure("0.06280193236714976")).toBe("0.0628");
    expect(formatMeasure("0.0625")).toBe("0.0625");
    expect(measureChange("0.06280193236714976", "0.0625")).toBe("−0.0003019");
  });

  it("keeps whole and large numbers as they read, and calls equal values no change", () => {
    expect(formatMeasure("85827")).toBe("85,827");
    expect(formatMeasure("3.891735976999945E7")).toBe("38,917,359.77");
    expect(formatMeasure("25.95911606189007")).toBe("25.96");
    expect(measureChange("208", "208")).toBe("none");
    expect(measureChange("2.653251113000021E7", "2.6532511130000208E7")).toBe("none");
    expect(measureChange("100", "112.5")).toBe("+12.5");
  });

  it("passes text through and marks a changed one, and shows nulls", () => {
    expect(formatMeasure(null)).toBe("—");
    expect(formatMeasure("n/a")).toBe("n/a");
    expect(measureChange("a", "b")).toBe("changed");
    expect(measureChange(null, null)).toBe("none");
  });

  it("shows a month as its date, and leaves other dimension values alone", () => {
    expect(formatDimension("2023-11-01T00:00:00.000Z")).toBe("2023-11-01");
    expect(formatDimension("2023-11-01T10:30:00.000Z")).toBe("2023-11-01T10:30:00.000Z");
    expect(formatDimension("Aetna Dental")).toBe("Aetna Dental");
    expect(formatDimension(null)).toBe("NULL");
  });
});
