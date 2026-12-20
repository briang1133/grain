import { describe, expect, it } from "vitest";
import { parseDashboard } from "../models/dashboard.ts";
import { dashboardBlocks } from "./layouts.ts";
import { dashboardLines, draftTrdPrompt, readTrdDraft, type TrdDraftInput } from "./draft-trd.ts";
import { emptyPrd } from "./prd.ts";
import { emptyTrd } from "./trd.ts";

// A made-up dashboard in the shape of the reference repo's claim rejection dashboard.
const file = parseDashboard(
  JSON.stringify({
    datasets: [
      {
        name: "metrics",
        displayName: "Claim metrics",
        config: {
          source: "claims_trend_metrics",
          dimensions: [{ name: "payer_name" }, { name: "service_month" }],
          measures: [{ name: "denial_rate" }],
        },
      },
    ],
    pages: [
      {
        name: "payers",
        displayName: "Payer Performance",
        layout: [
          {
            position: { x: 0, y: 0, width: 2, height: 2 },
            widget: {
              name: "denials",
              queries: [
                {
                  name: "q",
                  query: {
                    datasetName: "metrics",
                    fields: [{ name: "v", expression: "MEASURE(`denial_rate`)" }],
                  },
                },
              ],
              spec: { version: 2, widgetType: "counter", frame: { title: "Denial Rate" } },
            },
          },
        ],
      },
    ],
  }),
).dashboard;

const input = (): TrdDraftInput => ({
  issueKey: "GR-30",
  title: "Add a filter by payer",
  kind: "dashboard",
  prd: {
    ...emptyPrd(),
    requirements: [
      { id: "R1", text: "People can filter the dashboard by payer.", acceptance: "", notes: "" },
    ],
  },
  tables: [],
  models: [],
  metricViews: [
    { name: "claims_trend_metrics", path: "metric_views/claims_trend_metrics.yml", layout: null },
  ],
  dashboards: [{ name: "claim_rejection", path: "databricks/claim_rejection.lvdash.json", dashboard: file }],
  current: emptyTrd(),
});

const filter = {
  page: "Payer Performance",
  title: "Payer",
  type: "filter-multi-select",
  dataset: "metrics",
  fields: ["payer_name"],
  requirements: ["R1"],
};
const reply = (dashboards: unknown[]) =>
  JSON.stringify({
    summary: "Add a payer filter. [R1]",
    changes: "Add a filter to the payer page. [R1]",
    models: [],
    metricViews: [],
    dashboards,
    verification: "The change list names the filter. [R1]",
    maintenance: "",
    openDecisions: "",
    tasks: "",
  });

describe("the design agent and dashboards", () => {
  it("shows each dashboard's datasets and widgets as data, and asks for a spec of what changes", () => {
    expect(dashboardLines(input().dashboards![0]!)).toBe(
      [
        "claim_rejection (databricks/claim_rejection.lvdash.json)",
        '- dataset metrics "Claim metrics": metric view claims_trend_metrics; fields payer_name, service_month, denial_rate',
        '- page "Payer Performance":',
        '  - counter "Denial Rate" (metrics: denial_rate)',
      ].join("\n"),
    );
    const p = draftTrdPrompt(input(), "n1");
    expect(p.system).toContain("This issue is a dashboard");
    expect(p.system).toContain("A dashboard spec lists only what changes.");
    expect(p.user).toContain('  - counter "Denial Rate" (metrics: denial_rate)');
  });

  it("puts a valid spec in Proposed changes and counts its widgets' requirements", () => {
    const read = readTrdDraft(
      reply([{ name: "claim_rejection", title: "Claim rejection", datasets: null, widgets: [filter] }]),
      input(),
    );
    if (!read.ok) throw new Error(read.error);
    expect(read.draft.problems).toEqual([]);
    expect(read.draft.trd.changes).toContain("### Dashboard `claim_rejection`");
    expect(dashboardBlocks(read.draft.trd.changes)[0]!.spec!.widgets[0]!.title).toBe("Payer");
  });

  it("reports what the files do not have", () => {
    const read = readTrdDraft(
      reply([
        {
          name: "claim_rejection",
          title: "Claim rejection",
          datasets: [
            { name: "gone", change: "remove" },
            { name: "extra", metric_view: "payer_metrics" },
          ],
          widgets: [
            { ...filter, fields: ["payer"] },
            { ...filter, title: "Volume", change: "change", type: "bar", requirements: [] },
            { ...filter, title: "Other", dataset: "nowhere", requirements: ["R9"] },
          ],
        },
        { name: "new_board", title: "New", widgets: [{ ...filter, change: "change", requirements: [] }] },
      ]),
      input(),
    );
    if (!read.ok) throw new Error(read.error);
    expect(read.draft.problems).toEqual([
      "Dashboard claim_rejection has no dataset gone to remove; the file's datasets are metrics.",
      "Dashboard claim_rejection dataset extra reads the metric view payer_metrics, which neither the repo nor this TRD has.",
      'Dashboard claim_rejection widget "Payer" uses payer, which metrics does not have; its fields are payer_name, service_month, denial_rate.',
      'Dashboard claim_rejection widget "Volume" is not in the file, so it cannot be changed; use a title the file has.',
      'Dashboard claim_rejection widget "Other" reads the dataset nowhere, which the dashboard will not have.',
      "Dashboard new_board is new, so everything in its spec is added; it changes or removes nothing.",
      'Dashboard new_board widget "Payer" reads the dataset metrics, which the dashboard will not have.',
      "Dashboard claim_rejection has a widget for R9, which is not in the PRD.",
    ]);
  });
});
