import { describe, expect, it } from "vitest";
import {
  cleanDashboardFile,
  dashboardChanges,
  dashboardProblems,
  datasetReads,
  expressionColumns,
  missingColumns,
  parseDashboard,
  qualifiedNames,
  type Dashboard,
} from "./dashboard.ts";

// Made-up files in the shape of the two sample dashboards: SQL datasets pinned to a schema, a
// metric view read through `config`, filters, and a global filters page.
const widget = (
  name: string,
  type: string,
  title: string,
  dataset: string,
  expressions: string[],
  x = 0,
) => ({
  position: { x, y: 0, width: 2, height: 3 },
  widget: {
    name,
    queries: [
      {
        name: "main_query",
        query: {
          datasetName: dataset,
          disaggregated: false,
          fields: expressions.map((expression, i) => ({ name: `f${i}`, expression })),
        },
      },
    ],
    spec: { version: 2, widgetType: type, frame: { showTitle: true, title } },
  },
});

function sample() {
  return {
    datasets: [
      {
        name: "claims",
        displayName: "Claims",
        catalog: "workspace",
        schema: "dental_claims",
        queryLines: ["SELECT claim_id, payer_name, service_month\n", "FROM fact_claim"],
      },
      {
        name: "metrics",
        displayName: "Claim metrics",
        config: {
          version: "1.1",
          source: "claims_trend_metrics",
          dimensions: [
            { name: "payer_name", expr: "payer_name" },
            { name: "service_month", expr: "service_month" },
          ],
          measures: [
            { name: "claim_count", expr: "MEASURE(claim_count)" },
            { name: "denial_rate", expr: "MEASURE(denial_rate)" },
          ],
          filter: "service_month < DATE_TRUNC('MONTH', CURRENT_DATE())",
        },
      },
    ],
    pages: [
      {
        name: "overview",
        displayName: "Overview",
        pageType: "PAGE_TYPE_CANVAS",
        layout: [
          {
            position: { x: 0, y: 0, width: 6, height: 1 },
            widget: { name: "title", multilineTextboxSpec: { lines: ["# Claims"] } },
          },
          widget("total", "counter", "Total Claims", "metrics", ["MEASURE(`claim_count`)"]),
          widget(
            "trend",
            "line",
            "Denial Rate Trend",
            "metrics",
            ["`service_month`", "MEASURE(`denial_rate`)"],
            2,
          ),
          widget(
            "volume",
            "bar",
            "Claims by Month",
            "claims",
            ["`service_month`", "COUNT(DISTINCT `claim_id`)"],
            4,
          ),
        ],
      },
      {
        name: "filters",
        displayName: "Global Filters",
        pageType: "PAGE_TYPE_GLOBAL_FILTERS",
        layout: [
          widget("month", "filter-date-range-picker", "Service Month", "claims", [
            "`service_month`",
            "COUNT_IF(`associative_filter_predicate_group`)",
          ]),
        ],
      },
    ],
    uiSettings: { theme: { canvasBackgroundColor: { light: "#FFFFFF" } } },
  };
}

const read = (doc: unknown): Dashboard => {
  const { dashboard, problems } = parseDashboard(JSON.stringify(doc));
  expect(problems).toEqual([]);
  return dashboard!;
};

describe("parseDashboard", () => {
  it("reads datasets, pages, widgets and the columns each widget uses", () => {
    const d = read(sample());
    expect(d.datasets.map((ds) => [ds.name, ds.kind, ds.pinned])).toEqual([
      ["claims", "sql", ["catalog", "schema"]],
      ["metrics", "metric_view", []],
    ]);
    expect(d.datasets[0]!.sql).toBe("SELECT claim_id, payer_name, service_month\nFROM fact_claim");
    expect(d.datasets[1]!.fields).toEqual(["payer_name", "service_month", "claim_count", "denial_rate"]);
    const [overview, filters] = d.pages;
    expect(overview!.widgets.map((w) => [w.name, w.type, w.label])).toEqual([
      ["title", "text", "title"],
      ["total", "counter", "Total Claims"],
      ["trend", "line", "Denial Rate Trend"],
      ["volume", "bar", "Claims by Month"],
    ]);
    expect(overview!.widgets[3]!.queries[0]!.columns).toEqual(["service_month", "claim_id"]);
    expect(filters!.global).toBe(true);
    expect(filters!.widgets[0]).toMatchObject({ filter: true, global: true });
    expect(filters!.widgets[0]!.queries[0]!.columns).toEqual(["service_month"]);
  });

  it("says why a file cannot be read, without throwing", () => {
    expect(parseDashboard("{").problems[0]!.message).toMatch(/^is not valid JSON/);
    expect(parseDashboard("{}").problems).toEqual([{ at: "file", message: "has no datasets or pages" }]);
  });
});

describe("expressionColumns and qualifiedNames", () => {
  it("reads quoted names from field expressions, not the filters' linking field", () => {
    expect(expressionColumns("COUNT(DISTINCT CASE WHEN `segment` = 'DSO' THEN `claim_id` END)")).toEqual([
      "segment",
      "claim_id",
    ]);
    expect(expressionColumns("COUNT_IF(`associative_filter_predicate_group`)")).toEqual([]);
  });

  it("finds tables named with a schema or catalog, outside comments and strings", () => {
    const sql = [
      "-- FROM prod.fact_claim in a comment",
      "SELECT 'FROM a.b' AS s FROM workspace.dental_claims.fact_claim f",
      "JOIN `dental_claims`.`dim_payer` p ON f.payer_id = p.payer_id",
      "JOIN dim_organization o ON o.id = f.organization_id",
    ].join("\n");
    expect(qualifiedNames(sql)).toEqual([
      "workspace.dental_claims.fact_claim",
      "`dental_claims`.`dim_payer`",
    ]);
    expect(qualifiedNames("SELECT * FROM (SELECT * FROM fact_claim) t")).toEqual([]);
  });
});

describe("dashboardProblems", () => {
  it("passes a file that runs unchanged in dev and prod", () => {
    const doc = sample();
    delete (doc.datasets[0] as Record<string, unknown>).catalog;
    delete (doc.datasets[0] as Record<string, unknown>).schema;
    expect(dashboardProblems(read(doc))).toEqual([]);
  });

  it("reports pinned schemas, qualified names, unknown datasets and metric view fields", () => {
    const doc = sample();
    doc.datasets[0]!.queryLines = ["SELECT * FROM dental_claims.fact_claim"];
    (doc.datasets[1]!.config as { source: string }).source = "workspace.dental_claims.claims_trend_metrics";
    doc.pages[0]!.layout.push(widget("gone", "counter", "Gone", "nowhere", ["COUNT(*)"]));
    doc.pages[0]!.layout.push(widget("rate", "counter", "Rate", "metrics", ["MEASURE(`approval_rate`)"]));
    expect(dashboardProblems(read(doc))).toEqual([
      {
        at: "dataset Claims",
        message: "sets its own catalog and schema, so it reads the same place in dev and prod; remove them",
      },
      {
        at: "dataset Claims",
        message: "reads dental_claims.fact_claim; name the table without catalog or schema",
      },
      {
        at: "dataset Claim metrics",
        message:
          "reads workspace.dental_claims.claims_trend_metrics; name the metric view without catalog or schema",
      },
      { at: "widget Gone on Overview", message: "reads the dataset nowhere, which the file does not have" },
      { at: "widget Rate on Overview", message: "uses approval_rate, which Claim metrics does not have" },
    ]);
  });
});

describe("encodings", () => {
  it("reports a widget that draws a field or query its queries do not have", () => {
    const doc = sample();
    const w = doc.pages[0]!.layout[1]!.widget as { spec: Record<string, unknown> };
    w.spec.encodings = {
      value: { fieldName: "f0" },
      extra: [{ fieldName: "total", queryName: "main_query" }],
    };
    const v = doc.pages[0]!.layout[2]!.widget as { spec: Record<string, unknown> };
    v.spec.encodings = { fields: [{ fieldName: "f0", queryName: "other_query" }] };
    delete (doc.datasets[0] as Record<string, unknown>).catalog;
    delete (doc.datasets[0] as Record<string, unknown>).schema;
    expect(dashboardProblems(read(doc))).toEqual([
      { at: "widget Total Claims on Overview", message: "draws total, which none of its queries returns" },
      {
        at: "widget Denial Rate Trend on Overview",
        message: "draws from the query other_query, which the widget does not have",
      },
    ]);
  });
});

describe("missingColumns", () => {
  it("checks SQL widgets against the columns their query returned, ignoring case", () => {
    const d = read(sample());
    expect(missingColumns(d, { claims: ["CLAIM_ID", "payer_name", "service_month"] })).toEqual([]);
    expect(missingColumns(d, { claims: ["claim_id", "payer_name"] })).toEqual([
      {
        at: "widget Claims by Month on Overview",
        message: "uses service_month, which Claims does not return",
      },
      {
        at: "widget Service Month on Global Filters",
        message: "uses service_month, which Claims does not return",
      },
    ]);
  });
});

describe("cleanDashboardFile", () => {
  it("removes per-dataset catalog and schema and keeps every other key", () => {
    const cleaned = JSON.parse(cleanDashboardFile(JSON.stringify(sample()))) as ReturnType<typeof sample>;
    expect(Object.keys(cleaned.datasets[0]!)).toEqual(["name", "displayName", "queryLines"]);
    expect(cleaned.uiSettings).toEqual(sample().uiSettings);
    expect(cleaned.pages).toEqual(sample().pages);
    expect(cleanDashboardFile("{}")).toBe("{}\n");
  });
});

describe("dashboardChanges", () => {
  it("names a new filter by its title, its field and where it applies", () => {
    const after = sample();
    after.pages[0]!.layout.push(
      widget("payer", "filter-multi-select", "Payer", "metrics", [
        "`payer_name`",
        "COUNT_IF(`associative_filter_predicate_group`)",
      ]),
    );
    expect(dashboardChanges(read(sample()), read(after))).toEqual([
      {
        change: "added",
        what: "filter",
        key: "payer",
        name: "Payer",
        text: "Added multi-select filter “Payer” on payer_name on page “Overview”",
      },
    ]);
  });

  it("lists pages, widgets and datasets added, removed and changed", () => {
    const after = sample();
    after.pages[0]!.layout = after.pages[0]!.layout.filter((l) => l.widget.name !== "volume");
    const trend = after.pages[0]!.layout.find((l) => l.widget.name === "trend")!.widget as {
      queries: { query: { fields: { expression: string }[] } }[];
      spec: { frame: { title: string } };
    };
    trend.queries[0]!.query.fields.push({ expression: "MEASURE(`claim_count`)" });
    trend.spec.frame.title = "Denials and Volume";
    const config = after.datasets[1]!.config as { measures: { name: string }[]; filter?: string };
    config.measures.push({ name: "paid_rate", expr: "MEASURE(paid_rate)" } as { name: string });
    delete config.filter;
    after.datasets[0]!.queryLines = ["SELECT claim_id, payer_name,   service_month FROM fact_claim"];
    after.pages.push({ name: "payers", displayName: "Payers", pageType: "PAGE_TYPE_CANVAS", layout: [] });
    after.datasets.push({ name: "extra", displayName: "Extra", queryLines: ["SELECT 1 AS n"] } as never);

    expect(dashboardChanges(read(sample()), read(after)).map((c) => c.text)).toEqual([
      "Added page “Payers”",
      "Changed line chart “Denials and Volume” on page “Overview”: renamed from “Denial Rate Trend”; adds claim_count",
      "Removed bar chart “Claims by Month” showing service_month and claim_id on page “Overview”",
      "Changed dataset “Claim metrics”: adds paid_rate; drops its filter",
      "Added dataset “Extra” (a SQL query)",
    ]);
  });

  it("treats every part of a new dashboard as added, and reads a move alone as a move", () => {
    const all = dashboardChanges(null, read(sample()));
    expect(all.filter((c) => c.change !== "added")).toEqual([]);
    expect(all.find((c) => c.what === "filter")!.text).toBe(
      "Added date range filter “Service Month” on service_month on every page (global filters)",
    );
    const moved = sample();
    moved.pages[0]!.layout[1]!.position.x = 5;
    expect(dashboardChanges(read(sample()), read(moved)).map((c) => c.text)).toEqual([
      "Changed counter “Total Claims” on page “Overview”: moved or resized",
    ]);
  });
});

describe("datasetReads", () => {
  it("lists bare names a dashboard reads, without CTEs, subqueries or qualified names", () => {
    const d = read({
      datasets: [
        { name: "m", config: { source: "claims_trend_metrics" } },
        { name: "q", config: { source: "workspace.x.other_metrics" } },
        {
          name: "s",
          queryLines: [
            "WITH monthly AS (SELECT * FROM fact_claim), `totals` AS (SELECT 1 FROM monthly)\n",
            "SELECT * FROM monthly JOIN `dim_payer` p ON 1 = 1 JOIN totals t ON 1 = 1\n",
            "JOIN dental_claims.dim_organization o ON 1 = 1 JOIN (SELECT * FROM dim_date) d ON 1 = 1",
          ],
        },
      ],
      pages: [],
    });
    expect(datasetReads(d)).toEqual({
      metricViews: ["claims_trend_metrics"],
      tables: ["fact_claim", "dim_payer", "dim_date"],
    });
  });
});
