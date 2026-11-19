import { describe, expect, it } from "vitest";
import type { DiffResult } from "../engine.ts";
import { describeDiff, diffChangesNumbers } from "./diff-summary.ts";

const base: DiffResult = {
  asset: { kind: "model", name: "mart_x", path: "pipelines/mart_x.sql" },
  status: "compared",
  keys: ["payer_id", "month"],
  baseRows: 1793,
  issueRows: 1793,
  added: 0,
  removed: 0,
  changed: 0,
  unchanged: 1793,
  duplicateKeys: { base: 0, issue: 0 },
  columns: [
    { name: "paid_claim_count", changed: 0, baseTotal: 64298, issueTotal: 64298, on: "both" },
    {
      name: "median_days",
      changed: 0,
      baseTotal: 64395.499999999985,
      issueTotal: 64395.50000000001,
      on: "both",
    },
  ],
  periodColumn: "month",
  periods: [],
  examples: { added: [], removed: [], changed: [], duplicate: [] },
};

describe("describeDiff", () => {
  it("says when nothing differs", () => {
    expect(describeDiff(base)).toBe("mart_x: no difference from main's version (1,793 rows on both sides).");
    expect(diffChangesNumbers(base)).toBe(false);
  });

  it("names the one changed column with how its total moved (criterion 2's change)", () => {
    const d: DiffResult = {
      ...base,
      changed: 1105,
      unchanged: 688,
      columns: [
        { name: "paid_claim_count", changed: 1105, baseTotal: 64298, issueTotal: 74179, on: "both" },
        base.columns[1]!,
      ],
    };
    expect(describeDiff(d)).toBe(
      "mart_x: 1,793 rows on both sides; 1,105 changed, all in paid_claim_count, total 64,298 → 74,179 (+9,881).",
    );
    expect(diffChangesNumbers(d)).toBe(true);
  });

  it("reports rows added and removed, several changed columns, and columns added or dropped", () => {
    const d: DiffResult = {
      ...base,
      baseRows: 10,
      issueRows: 11,
      added: 2,
      removed: 1,
      changed: 3,
      columns: [
        { name: "a", changed: 3, baseTotal: 10.5, issueTotal: 7.25, on: "both" },
        { name: "b", changed: 1, baseTotal: null, issueTotal: null, on: "both" },
        { name: "c", changed: null, baseTotal: null, issueTotal: 4, on: "issue" },
        { name: "d", changed: null, baseTotal: 1, issueTotal: null, on: "base" },
      ],
    };
    expect(describeDiff(d)).toBe(
      "mart_x: 10 rows on main, 11 rows in the issue; 2 added, 1 removed; 3 changed: a in 3 rows, total 10.5 → 7.25 (−3.25); b in 1 row; new column c, column d removed.",
    );
  });

  it("describes new models, duplicate keys and failures", () => {
    expect(describeDiff({ ...base, status: "new", baseRows: null, issueRows: 5 })).toBe(
      "mart_x is new: 5 rows, nothing on main to compare with.",
    );
    expect(
      describeDiff({
        ...base,
        status: "duplicate_keys",
        detail: "payer_id, month are not unique in the issue's version, so rows were not matched.",
        issueRows: 1800,
      }),
    ).toBe(
      "mart_x: payer_id, month are not unique in the issue's version, so rows were not matched. 1,793 rows on main, 1,800 rows in the issue.",
    );
    expect(describeDiff({ ...base, status: "failed", detail: "No warehouse." })).toBe(
      "mart_x: the comparison failed. No warehouse.",
    );
  });
});
