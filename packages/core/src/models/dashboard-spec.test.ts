import { describe, expect, it } from "vitest";
import { checkLayouts, dashboardBlock, dashboardBlocks, emptyTrd, tagLocations } from "../documents/index.ts";
import { parseDashboard, dashboardChanges } from "./dashboard.ts";
import { parseDashboardSpec, unmetSpec, type DashboardSpecInput } from "./dashboard-spec.ts";

const payerFilter: DashboardSpecInput = {
  name: "claim_rejection_performance",
  title: "Claim rejection performance",
  description: "Add a payer filter to every page.",
  widgets: [
    {
      page: "Global Filters",
      title: "Payer",
      type: "filter-multi-select",
      dataset: "claims_metrics_filtered",
      fields: ["payer_name"],
      requirements: ["R1"],
    },
  ],
};

const spec = (input: DashboardSpecInput) => {
  const { spec: s, problems } = parseDashboardSpec(input);
  expect(problems).toEqual([]);
  return s!;
};

describe("parseDashboardSpec", () => {
  it("reads a change that adds one filter, with defaults filled in", () => {
    const s = spec(payerFilter);
    expect(s.datasets).toEqual([]);
    expect(s.widgets[0]).toMatchObject({ change: "add", description: "", fields: ["payer_name"] });
  });

  it("says where a spec is wrong", () => {
    const { spec: s, problems } = parseDashboardSpec({
      name: "Claims Dashboard",
      title: "x",
      datasets: [
        { name: "a", sql: "SELECT * FROM workspace.dental_claims.fact_claim" },
        { name: "b" },
        { name: "c", change: "remove" },
        { name: "d", metric_view: "dental_claims.claims_trend_metrics" },
      ],
      widgets: [
        { page: "P", title: "T", type: "sparkle", dataset: "a", fields: ["x"] },
        { page: "P", title: "U", type: "counter", dataset: "c", fields: [] },
        { page: "p", title: "t", type: "counter", dataset: "a", fields: ["x"], change: "change" },
      ],
    });
    expect(s).toBeNull();
    expect(problems.map((p) => `${p.at}: ${p.message}`)).toEqual([
      "name: must be lowercase letters, digits and underscores, starting with a letter",
      "datasets.3.metric_view: must be a metric view name without catalog or schema",
      expect.stringMatching(/^widgets\.0\.type: must be one of counter, line/),
      "datasets.0.sql: reads workspace.dental_claims.fact_claim; name the table without catalog or schema",
      "datasets.1: a new dataset needs either metric_view or sql",
      "widgets.1.dataset: reads c, which the spec removes",
      "widgets.1.fields: a new widget needs its fields",
      'widgets.2.title: "t" is listed twice on page "p"',
    ]);
    expect(parseDashboardSpec({ name: "x", title: "x" }).problems).toEqual([
      { at: "widgets", message: "the spec changes nothing" },
    ]);
  });
});

const file = (widgets: { name: string; title: string; type: string; field: string }[]) =>
  parseDashboard(
    JSON.stringify({
      datasets: [
        {
          name: "claims_metrics_filtered",
          displayName: "Claim metrics",
          config: { source: "claims_trend_metrics", dimensions: [{ name: "payer_name" }], measures: [] },
        },
      ],
      pages: [
        {
          name: "filters",
          displayName: "Global Filters",
          pageType: "PAGE_TYPE_GLOBAL_FILTERS",
          layout: widgets.map((w) => ({
            position: { x: 0, y: 0, width: 2, height: 2 },
            widget: {
              name: w.name,
              queries: [
                {
                  name: "q",
                  query: {
                    datasetName: "claims_metrics_filtered",
                    fields: [{ name: "f", expression: `\`${w.field}\`` }],
                  },
                },
              ],
              spec: { version: 2, widgetType: w.type, frame: { showTitle: true, title: w.title } },
            },
          })),
        },
      ],
    }),
  ).dashboard!;

describe("unmetSpec", () => {
  it("passes when the change list shows what the spec asks for", () => {
    const changes = dashboardChanges(
      file([]),
      file([{ name: "payer", title: "Payer", type: "filter-multi-select", field: "payer_name" }]),
    );
    expect(unmetSpec(spec(payerFilter), changes)).toEqual([]);
  });

  it("names what the file does not do", () => {
    const changes = dashboardChanges(
      file([]),
      file([{ name: "payer", title: "Payers", type: "filter-multi-select", field: "payer_name" }]),
    );
    expect(
      unmetSpec(spec({ ...payerFilter, datasets: [{ name: "old_metrics", change: "remove" }] }), changes),
    ).toEqual([
      "The multi-select filter “Payer” on page “Global Filters” is not added.",
      "The dataset old_metrics is not removed.",
    ]);
  });
});

const trd = (blocks: string[]) => ({
  ...emptyTrd(),
  changes: ["Add a payer filter.", ...blocks].join("\n\n"),
});

describe("the dashboard spec in a TRD", () => {
  const block = dashboardBlock(spec(payerFilter));

  it("round-trips through the block the TRD holds", () => {
    const [read] = dashboardBlocks(trd([block]).changes);
    expect(read).toMatchObject({ index: 1, problems: [] });
    expect(read!.spec).toEqual(spec(payerFilter));
  });

  it("counts a widget's requirements as covered, and reports bad and duplicate specs", () => {
    const requirements = [
      { id: "R1", text: "Filter by payer", acceptance: "" },
      { id: "R2", text: "Something else", acceptance: "" },
    ];
    expect(checkLayouts(trd([block]), requirements).map((p) => p.message)).toEqual([
      "R2 has no test in any model layout, measure in any metric view layout, or widget in any dashboard spec.",
    ]);
    expect(
      checkLayouts(trd([block, block, "```yaml grain-dashboard\nname: [\n```"])).map((p) => p.message),
    ).toEqual([
      "claim_rejection_performance has two dashboard specs.",
      expect.stringMatching(/^Dashboard spec 3 is not valid YAML/),
    ]);
    expect(tagLocations(trd([block])).get("R1")).toEqual([
      {
        section: "changes",
        heading: "Proposed changes",
        text: "claim_rejection_performance: Payer on Global Filters",
      },
    ]);
  });
});
