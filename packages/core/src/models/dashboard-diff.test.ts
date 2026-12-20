import { describe, expect, it } from "vitest";
import { describeDashboardDiff, type DashboardDiff } from "./dashboard-diff.ts";

const d = (over: Partial<DashboardDiff>): DashboardDiff => ({
  asset: { kind: "dashboard", name: "claims", path: "databricks/claims.lvdash.json" },
  status: "compared",
  changes: [],
  unmet: [],
  ...over,
});
const change = {
  change: "added" as const,
  what: "filter" as const,
  key: "f",
  name: "Payer",
  text: "Added filter",
};

describe("a dashboard in the data diff", () => {
  it("says what changed in one sentence, and what the spec still asks for", () => {
    expect(describeDashboardDiff(d({}))).toBe("The dashboard claims is the same as on main.");
    expect(describeDashboardDiff(d({ changes: [change, change] }))).toBe(
      "The dashboard claims has 2 changes from main.",
    );
    expect(describeDashboardDiff(d({ status: "new", changes: [change] }))).toBe(
      "The dashboard claims is new, with 1 part.",
    );
    expect(describeDashboardDiff(d({ changes: [change], unmet: ["x"] }))).toBe(
      "The dashboard claims has 1 change from main. It does not yet do 1 thing the spec asks for.",
    );
    expect(describeDashboardDiff(d({ status: "failed", detail: "it is gone." }))).toBe(
      "The dashboard claims could not be compared: it is gone.",
    );
  });
});
