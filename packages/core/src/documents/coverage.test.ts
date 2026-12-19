import { describe, expect, it } from "vitest";
import { parseMetricViewLayout } from "../models/metric-view.ts";
import { changedRequirements, coverage } from "./coverage.ts";
import { metricViewBlock } from "./layouts.ts";
import { emptyTrd, type Trd } from "./trd.ts";

const reqs = [
  { id: "R1", text: "One row per payer, plan and month", acceptance: "no duplicates" },
  { id: "R2", text: "Voids excluded", acceptance: "counts match" },
  { id: "R3", text: "Median days", acceptance: "spot check" },
];

const trd: Trd = {
  ...emptyTrd(),
  criteria: reqs,
  changes: "- new `pipelines/mart/payer.sql`: one row per payer [R1]\n- changed fact: excludes voids [R2]",
  verification: "- unique key test [R1]\n- reconciliation [R1, R2]",
  decisions: "- First or final payment for partial payments? [R3]",
};

describe("requirement coverage", () => {
  it("shows where the TRD covers each requirement", () => {
    const result = coverage(reqs, trd, null);
    expect(result.map((r) => [r.id, r.state])).toEqual([
      ["R1", "covered"],
      ["R2", "covered"],
      ["R3", "decision"],
    ]);
    expect(result[0]!.locations).toEqual([
      {
        section: "changes",
        heading: "Proposed changes",
        text: "new `pipelines/mart/payer.sql`: one row per payer [R1]",
      },
      { section: "verification", heading: "Verification plan", text: "unique key test [R1]" },
      { section: "verification", heading: "Verification plan", text: "reconciliation [R1, R2]" },
    ]);
  });

  it("calls a requirement open when the TRD never tags it", () => {
    expect(coverage(reqs, { ...trd, decisions: "None." }, null)[2]).toMatchObject({
      id: "R3",
      state: "open",
      locations: [],
    });
  });

  it("marks a requirement stale when it changed since sign-off, even if tagged", () => {
    const edited = reqs.map((r) =>
      r.id === "R2" ? { ...r, acceptance: "counts match after exclusions" } : r,
    );
    const result = coverage(edited, trd, reqs);
    expect(result.map((r) => r.state)).toEqual(["covered", "stale", "decision"]);
    expect(result[1]!.staleReasons).toEqual([
      "Changed in the PRD since it was signed off.",
      "The TRD carries an older version of it.",
    ]);
  });

  it("treats spacing differences as no change", () => {
    const spaced = reqs.map((r) => ({ ...r, text: `  ${r.text}  ` }));
    expect(changedRequirements(reqs, spaced)).toEqual([]);
  });

  it("names requirements that were changed, added or removed", () => {
    const after = [{ ...reqs[0]!, text: "changed" }, reqs[1]!, { id: "R4", text: "new", acceptance: "a" }];
    expect(changedRequirements(reqs, after).toSorted()).toEqual(["R1", "R3", "R4"]);
  });

  it("counts a metric view measure's requirements as coverage, without any [R] tag", () => {
    const view = parseMetricViewLayout({
      name: "claims_trend_metrics",
      description: "Claims trend metrics.",
      source: "workspace.dental_claims.fact_claim",
      dimensions: [{ name: "payer_name", expr: "source.payer_name" }],
      measures: [
        { name: "denial_rate", expr: "AVG(1)", description: "Denials.", requirements: ["R1"] },
        { name: "claim_count", expr: "COUNT(1)", description: "Claims.", requirements: ["R2"] },
      ],
    }).layout!;
    const untagged: Trd = {
      ...emptyTrd(),
      criteria: reqs,
      summary: "Change the denial rate (R1); keep the rest (R2).",
      changes: `### Metric view \`claims_trend_metrics\`\n\n${metricViewBlock(view)}`,
    };
    const result = coverage(reqs, untagged, null);
    expect(result.map((r) => [r.id, r.state])).toEqual([
      ["R1", "covered"],
      ["R2", "covered"],
      ["R3", "open"],
    ]);
    expect(result[0]!.locations).toEqual([
      { section: "changes", heading: "Proposed changes", text: "claims_trend_metrics: measure denial_rate" },
    ]);
  });
});
