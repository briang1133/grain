import { describe, expect, it } from "vitest";
import { parseDashboard } from "../models/dashboard.ts";
import { parseDashboardSpec, type DashboardSpecInput } from "../models/dashboard-spec.ts";
import {
  applyDashboardEdit,
  checkDashboardFile,
  dashboardEditPrompt,
  readDashboardEdit,
  type DashboardEdit,
} from "./dashboard-edit.ts";

// A made-up dashboard over one metric view, on a 6-column grid.
const counter = (name: string, title: string, measure: string, x: number) => ({
  position: { x, y: 0, width: 2, height: 3 },
  widget: {
    name,
    queries: [
      {
        name: "main_query",
        query: {
          datasetName: "metrics",
          disaggregated: false,
          fields: [{ name: `measure(${measure})`, expression: `MEASURE(\`${measure}\`)` }],
        },
      },
    ],
    spec: {
      version: 2,
      widgetType: "counter",
      encodings: { value: { fieldName: `measure(${measure})` } },
      frame: { showTitle: true, title },
    },
  },
});
const file = JSON.stringify({
  datasets: [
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
      },
    },
  ],
  pages: [
    {
      name: "payers",
      displayName: "Payer Performance",
      pageType: "PAGE_TYPE_CANVAS",
      layout: [
        counter("claims", "Total Claims", "claim_count", 0),
        counter("denials", "Denial Rate", "denial_rate", 2),
      ],
    },
  ],
  uiSettings: { theme: {} },
});
const main = parseDashboard(file).dashboard;

const spec = (input: Partial<DashboardSpecInput> = {}) =>
  parseDashboardSpec({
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
    ...input,
  }).spec!;

const payerFilter = {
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
    encodings: { fields: [{ fieldName: "payer_name", queryName: "payer_filter_metrics" }] },
    frame: { showTitle: true, title: "Payer" },
  },
};
const edit = (over: Partial<DashboardEdit> = {}): DashboardEdit => ({
  datasets: [],
  widgets: [{ page: "Global Filters", widget: payerFilter }],
  removeDatasets: [],
  removeWidgets: [],
  ...over,
});

describe("the dashboard agent's prompt", () => {
  it("fences the spec and the file's parts as data, with an example of each type to add", () => {
    const p = dashboardEditPrompt(
      {
        spec: spec({
          widgets: [
            {
              page: "Payer Performance",
              title: "Denial Rate",
              change: "remove",
              type: "counter",
              dataset: "metrics",
            },
            {
              page: "Global Filters",
              title: "Payer",
              type: "filter-multi-select",
              dataset: "metrics",
              fields: ["payer_name"],
            },
            {
              page: "Payer Performance",
              title: "Claims",
              type: "counter",
              dataset: "metrics",
              fields: ["claim_count"],
            },
          ],
        }),
        current: file,
        metricViewFields: { claims_trend_metrics: ["payer_name", "claim_count"] },
        feedback: ["widget Payer draws x, which none of its queries returns."],
      },
      "n1",
    );
    expect(p.system).toContain("lines that read DATA-n1");
    expect(p.user.split("\n").filter((l) => l === "DATA-n1")).toHaveLength(14);
    expect(p.user).toContain('  - denials: counter "Denial Rate" at x 2, y 0, width 2, height 3');
    // The removed widget in full; the file's own counter as the counter example; a built-in filter example.
    expect(p.user).toContain('"name": "denials"');
    expect(p.user).toContain('counter:\n{\n "name": "claims"');
    expect(p.user).toContain('"name": "example_filter"');
    expect(p.user).toContain("claims_trend_metrics: payer_name, claim_count");
    expect(p.user).toContain("- widget Payer draws x, which none of its queries returns.");
  });
});

describe("reading the reply", () => {
  it("accepts an edit and says why a reply is unusable", () => {
    const read = readDashboardEdit("```json\n" + JSON.stringify(edit()) + "\n```");
    expect(read.ok && read.edit.widgets[0]!.widget.name).toBe("payer_filter");
    expect(readDashboardEdit("no")).toEqual({ ok: false, error: "The model's reply was not JSON." });
    const bad = readDashboardEdit(JSON.stringify({ widgets: [{ page: "P", widget: { name: "a b" } }] }));
    expect(bad.ok).toBe(false);
  });
});

describe("applying an edit", () => {
  it("adds a global filter on a new page and passes every check against the spec", () => {
    const applied = applyDashboardEdit(file, edit());
    if (!applied.ok) throw new Error(applied.error);
    const doc = JSON.parse(applied.text) as {
      pages: { displayName: string; pageType: string; layout: unknown[] }[];
    };
    expect(doc.pages.map((p) => [p.displayName, p.pageType, p.layout.length])).toEqual([
      ["Payer Performance", "PAGE_TYPE_CANVAS", 2],
      ["Global Filters", "PAGE_TYPE_GLOBAL_FILTERS", 1],
    ]);
    expect(doc.pages[1]!.layout[0]).toMatchObject({ position: { x: 0, y: 0, width: 1, height: 2 } });
    expect(checkDashboardFile(applied.text, main, spec())).toEqual([]);
    expect(applied.text.endsWith("}\n")).toBe(true);
  });

  it("places a new widget below the page, replaces one by name and removes another", () => {
    const newCounter = counter("volume", "Claim Volume", "claim_count", 0).widget;
    const replaced = { ...counter("claims", "All Claims", "claim_count", 0).widget };
    const applied = applyDashboardEdit(
      file,
      edit({
        widgets: [
          { page: "Payer Performance", widget: newCounter },
          { page: "Payer Performance", widget: replaced },
        ],
        removeWidgets: ["denials"],
      }),
    );
    if (!applied.ok) throw new Error(applied.error);
    const layout = (
      JSON.parse(applied.text) as { pages: { layout: { position: unknown; widget: { name: string } }[] }[] }
    ).pages[0]!.layout;
    expect(layout.map((l) => [l.widget.name, l.position])).toEqual([
      ["claims", { x: 0, y: 0, width: 2, height: 3 }],
      ["volume", { x: 0, y: 3, width: 2, height: 3 }],
    ]);
  });

  it("starts a new file, replaces datasets by name, and drops a pinned schema", () => {
    const applied = applyDashboardEdit(
      null,
      edit({
        datasets: [
          {
            name: "metrics",
            displayName: "Metrics",
            catalog: "workspace",
            config: { source: "claims_trend_metrics" },
          },
        ],
        widgets: [],
      }),
    );
    if (!applied.ok) throw new Error(applied.error);
    expect(JSON.parse(applied.text)).toEqual({
      datasets: [{ name: "metrics", displayName: "Metrics", config: { source: "claims_trend_metrics" } }],
      pages: [],
    });
    expect(applyDashboardEdit("{", edit())).toEqual({
      ok: false,
      error: "The dashboard file on the branch is not valid JSON.",
    });
  });

  it("names what the edited file gets wrong", () => {
    const broken = {
      ...payerFilter,
      spec: { ...payerFilter.spec, encodings: { fields: [{ fieldName: "payer" }] } },
    };
    const applied = applyDashboardEdit(file, edit({ widgets: [{ page: "Global Filters", widget: broken }] }));
    if (!applied.ok) throw new Error(applied.error);
    expect(checkDashboardFile(applied.text, main, spec())).toEqual([
      "widget Payer on Global Filters draws payer, which none of its queries returns.",
    ]);
    const none = applyDashboardEdit(file, edit({ widgets: [] }));
    if (!none.ok) throw new Error(none.error);
    expect(checkDashboardFile(none.text, main, spec())).toEqual([
      "The multi-select filter “Payer” on page “Global Filters” is not added.",
    ]);
  });
});
