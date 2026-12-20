import { describe, expect, it } from "vitest";
import { parseDashboard } from "./dashboard.ts";
import { datasetTestStatement, queryParameters, widgetTestStatement } from "./dashboard-test.ts";

const FILE = JSON.stringify({
  datasets: [
    {
      name: "claims",
      displayName: "Claims",
      queryLines: ["SELECT payer_name, paid\n", "FROM fact_claim;\n"],
    },
    {
      name: "mv",
      displayName: "Metrics",
      config: {
        source: "claims_trend_metrics",
        filter: "service_year >= 2024",
        dimensions: [{ name: "payer_name", expr: "payer_name" }],
        measures: [{ name: "claim_count", expr: "claim_count" }],
      },
    },
  ],
  pages: [
    {
      name: "p1",
      displayName: "Overview",
      layout: [
        {
          widget: {
            name: "payer",
            queries: [
              {
                name: "q",
                query: {
                  datasetName: "claims",
                  fields: [
                    { name: "payer_name", expression: "`payer_name`" },
                    {
                      name: "payer_name_associativity",
                      expression: "COUNT_IF(`associative_filter_predicate_group`)",
                    },
                  ],
                },
              },
            ],
            spec: { widgetType: "filter-multi-select", frame: { title: "Payer" } },
          },
          position: {},
        },
        {
          widget: {
            name: "count",
            queries: [
              {
                name: "main_query",
                query: {
                  datasetName: "mv",
                  fields: [{ name: "measure(claim_count)", expression: "MEASURE(`claim_count`)" }],
                },
              },
            ],
            spec: { widgetType: "counter", frame: { title: "Claims" } },
          },
          position: {},
        },
      ],
    },
  ],
});
const d = parseDashboard(FILE).dashboard!;
const [payer, count] = d.pages[0]!.widgets;

describe("dashboard test statements", () => {
  it("runs a SQL dataset as a subquery, without its final semicolon, for one row", () => {
    expect(datasetTestStatement(d.datasets[0]!)).toBe(
      "SELECT * FROM (\nSELECT payer_name, paid\nFROM fact_claim\n) AS grain_dataset LIMIT 1",
    );
    expect(() => datasetTestStatement(d.datasets[1]!)).toThrow(/metric view dataset/);
  });

  it("runs a widget's fields over its dataset, leaving out the filter-linking field", () => {
    expect(widgetTestStatement(d, payer!.queries[0]!)).toBe(
      "SELECT `payer_name` AS `payer_name` FROM (\nSELECT payer_name, paid\nFROM fact_claim\n) AS grain_dataset GROUP BY ALL LIMIT 1",
    );
  });

  it("reads a metric view by its bare name, with the dataset's filter", () => {
    expect(widgetTestStatement(d, count!.queries[0]!)).toBe(
      "SELECT MEASURE(`claim_count`) AS `measure(claim_count)` FROM `claims_trend_metrics` WHERE service_year >= 2024 GROUP BY ALL LIMIT 1",
    );
  });

  it("has nothing to run for an unknown dataset or a query with only the filter-linking field", () => {
    expect(widgetTestStatement(d, { ...payer!.queries[0]!, dataset: "nope" })).toBeNull();
    const q = payer!.queries[0]!;
    expect(
      widgetTestStatement(d, { ...q, expressions: q.expressions.slice(1), fields: q.fields.slice(1) }),
    ).toBeNull();
  });

  it("finds dashboard parameters, not casts or text", () => {
    expect(queryParameters("SELECT x::int FROM t WHERE p = :payer AND d > :since AND s = ':no'")).toEqual([
      "payer",
      "since",
    ]);
    expect(queryParameters("SELECT CAST(x AS INT) FROM t")).toEqual([]);
  });
});
