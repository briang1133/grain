import { describe, expect, it } from "vitest";
import type { DiffResult } from "../engine.ts";
import { evidenceDescription, MAX_DESCRIPTION, renderEvidence, type EvidenceInput } from "./evidence.ts";

const DIFF: DiffResult & { summary: string } = {
  asset: {
    kind: "model",
    name: "mart_payer_adjudication_monthly",
    path: "pipelines/mart_payer_adjudication_monthly.sql",
  },
  status: "compared",
  keys: ["payer_organization_id", "adjudication_month"],
  baseRows: 1793,
  issueRows: 1793,
  added: 0,
  removed: 0,
  changed: 1105,
  unchanged: 688,
  duplicateKeys: { base: 0, issue: 0 },
  columns: [
    { name: "median_days_to_adjudication", changed: 0, baseTotal: 46446.5, issueTotal: 46446.5, on: "both" },
    { name: "paid_claim_count", changed: 1105, baseTotal: 64298, issueTotal: 74179, on: "both" },
  ],
  periodColumn: "adjudication_month",
  periods: [
    {
      period: "2023-11-01",
      totals: [
        { column: "paid_claim_count", base: 123, issue: 141 },
        { column: "median_days_to_adjudication", base: 210.5, issue: 210.5 },
      ],
    },
    { period: "2023-12-01", totals: [{ column: "paid_claim_count", base: 1112, issue: 1112 }] },
  ],
  examples: {
    added: [],
    removed: [],
    changed: ["payer_organization_id=ORG-001101, adjudication_month=2024-08-01"],
    duplicate: [],
  },
  summary:
    "mart_payer_adjudication_monthly: 1,793 rows on both sides; 1,105 changed, all in paid_claim_count, total 64,298 → 74,179 (+9,881).",
};

const INPUT: EvidenceInput = {
  issue: { key: "GR-14", title: "Count partially paid claims as paid", branch: "grain/gr-14" },
  requirements: [
    { id: "R1", text: "One row per payer and month", acceptance: "" },
    { id: "R4", text: "Paid claim count | paid amount", acceptance: "" },
  ],
  signedOff: { by: "ana@example.com", at: "2026-11-19T18:23:00.000Z" },
  tests: {
    target: "workspace.grain_dev_gr_14",
    at: "2026-11-19T18:25:20.000Z",
    results: [
      {
        model: "mart_x",
        name: "mart_x__primary_key",
        requirementId: "R1",
        passed: true,
        failingRows: 0,
        detail: "keys identify one row",
      },
      {
        model: "mart_x",
        name: "mart_x__paid_amount_reconciles",
        requirementId: "R4",
        passed: true,
        failingRows: 0,
        detail: "totals match",
      },
    ],
  },
  diff: {
    target: "workspace.grain_dev_gr_14",
    baseTarget: "workspace.grain_dev_gr_14_base",
    at: "2026-11-19T18:26:36.000Z",
    results: [DIFF],
  },
  runs: [
    {
      agent: "build",
      id: 11,
      requestedBy: "ana@example.com",
      requestedAt: "2026-11-19T18:23:02.000Z",
      finishedAt: "2026-11-19T18:24:23.000Z",
      status: "succeeded",
      summary: "Built 1 model",
    },
  ],
  generatedAt: "2026-11-19T19:00:00.000Z",
};

describe("the evidence pack", () => {
  it("lists every signed-off requirement with its tests, the data diff and the runs it came from", () => {
    const md = renderEvidence(INPUT);
    expect(md).toContain("# Evidence for GR-14: Count partially paid claims as paid");
    expect(md).toContain(
      "- **Tests:** 2 of 2 passed; 2 of 2 signed-off requirements have at least one test.",
    );
    expect(md).toContain("| **R1** One row per payer and month | `mart_x__primary_key` | 1 of 1 passed |");
    // A pipe in a requirement cannot break the table.
    expect(md).toContain(
      "| **R4** Paid claim count \\| paid amount | `mart_x__paid_amount_reconciles` | 1 of 1 passed |",
    );
    expect(md).toContain(
      "| 1,793 | 1,793 | 0 | 0 | 1,105 | Yes (`payer_organization_id`, `adjudication_month`) |",
    );
    expect(md).toContain("| `paid_claim_count` | 1,105 | 64,298 | 74,179 | +9,881 |");
    // A column that did not change, such as a median, has no totals in the pack.
    expect(md).not.toContain("median_days_to_adjudication` |");
    expect(md).toContain("| 2023-11-01 | 123 | 141 | +18 |");
    expect(md).not.toContain("| 2023-12-01 |");
    expect(md).toContain("| build | 11 | ana@example.com | 2026-11-19 18:23 UTC | 81 s | Built 1 model |");
  });

  it("says plainly when a requirement has no test or a test names none", () => {
    const md = renderEvidence({
      ...INPUT,
      tests: { ...INPUT.tests, results: [{ ...INPUT.tests.results[0]!, requirementId: "" }] },
      diff: null,
    });
    expect(md).toContain("0 of 2 signed-off requirements have at least one test.");
    expect(md).toContain("| **R1** One row per payer and month | **none** | **No test** |");
    expect(md).toContain("**Not mapped to a signed-off requirement:** `mart_x__primary_key` (none).");
    expect(md).toContain("- **Data diff:** not run.");
  });

  it("compares each metric view measure with main's, by the TRD's dimensions (M3)", () => {
    const md = renderEvidence({
      ...INPUT,
      diff: {
        ...INPUT.diff!,
        results: [],
        measures: [
          {
            asset: {
              kind: "metric_view",
              name: "claims_trend_metrics",
              path: "metric_views/claims_trend_metrics.yml",
            },
            status: "compared",
            compareBy: ["claim_month"],
            summary: "claims_trend_metrics: paid changed in 1 of 3 groups (by claim_month).",
            measures: [
              {
                measure: "paid",
                status: "compared",
                groups: 3,
                changed: 1,
                baseTotal: "300",
                issueTotal: "320.5",
                rows: [
                  { dims: { claim_month: "2026-01-01" }, base: "100", issue: "120.5", changed: true },
                  { dims: { claim_month: "2026-02-01" }, base: "100", issue: "100", changed: false },
                ],
              },
            ],
          },
        ],
      },
    });
    expect(md).toContain(
      "- **Data diff:** claims_trend_metrics: paid changed in 1 of 3 groups (by claim_month).",
    );
    expect(md).toContain(", comparing each metric view measure by the dimensions the TRD names.");
    expect(md).toContain("### Metric view `claims_trend_metrics`");
    expect(md).toContain("| `paid` | 300 | 320.5 | +20.5 | 1 of 3 |");
    expect(md).toContain("| 2026-01-01 | 100 | 120.5 | +20.5 |");
    expect(md).not.toContain("| 2026-02-01 |");
  });

  it("lists each dashboard's changes from main, and what the spec still asks for (M4)", () => {
    const md = renderEvidence({
      ...INPUT,
      diff: {
        ...INPUT.diff!,
        results: [],
        dashboards: [
          {
            asset: { kind: "dashboard", name: "claims", path: "databricks/claims.lvdash.json" },
            status: "compared",
            changes: [
              {
                change: "added",
                what: "filter",
                key: "f",
                name: "Payer",
                text: "Added the multi-select filter “Payer”",
              },
            ],
            unmet: [],
            summary: "The dashboard claims has 1 change from main.",
          },
        ],
      },
    });
    expect(md).toContain("- **Data diff:** The dashboard claims has 1 change from main.");
    expect(md).toContain("Each dashboard file on `grain/gr-14` compared with main's");
    expect(md).toContain(
      "### Dashboard `claims`\n\nThe dashboard claims has 1 change from main.\n\nChanges from main:\n\n- Added the multi-select filter “Payer”\n",
    );
    expect(md).not.toContain("matching rows by each model's keys");
  });

  it("cuts a description that is too long for a pull request and points at the file", () => {
    const long = `# Evidence\n${"line of evidence\n".repeat(MAX_DESCRIPTION / 10)}`;
    const d = evidenceDescription(long, "specs/GR-14/evidence.md");
    expect(d.length).toBeLessThan(MAX_DESCRIPTION + 200);
    expect(d).toMatch(/The full evidence is in `specs\/GR-14\/evidence.md` on this branch.\n$/);
    expect(evidenceDescription("short", "x")).toBe("short");
  });
});
