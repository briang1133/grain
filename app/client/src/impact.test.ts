import { describe, expect, it } from "vitest";
import type { DiffResultView, DiffView } from "./api.ts";
import { impactRows, impactSummary, type ReaderFact } from "./impact.ts";

const readers: ReaderFact[] = [
  { kind: "model", name: "claims_by_payer", via: ["int_claims"] },
  { kind: "dashboard", name: "payer_overview", via: ["int_claims", "claims_by_payer"] },
  { kind: "dashboard", name: "new_board", via: ["mart_new"] },
];
const result = (name: string, r: Partial<DiffResultView>) =>
  ({
    asset: { kind: "model", name, path: "" },
    status: "compared",
    added: 0,
    removed: 0,
    changed: 0,
    ...r,
  }) as DiffResultView;
const diff = (...results: DiffResultView[]): DiffView => ({
  blocked: null,
  run: { agentRunId: 1, baseTarget: "b", target: "t", at: "2026-12-21T10:00:00Z", results },
});

describe("who will see different numbers", () => {
  it("says who reads a change whose numbers move, through which assets, dashboards first", () => {
    const rows = impactRows(
      readers,
      diff(result("int_claims", { changed: 4 }), result("mart_new", { status: "new" })),
    );
    expect(rows.map((r) => [r.name, r.state])).toEqual([
      ["payer_overview", "different"],
      ["claims_by_payer", "different"],
      ["new_board", "new"],
    ]);
    expect(rows[0]!.why).toBe(
      "Reads int_claims, through claims_by_payer, whose numbers change in the data diff.",
    );
    expect(impactSummary(rows)).toBe("1 dashboard, 1 model will see different numbers.");
  });

  it("says none will when the diff shows no change, and may before the diff ran", () => {
    expect(impactSummary(impactRows(readers.slice(0, 2), diff(result("int_claims", {}))))).toBe(
      "1 dashboard, 1 model read what this issue changes, and none will see different numbers.",
    );
    const before = impactRows(readers.slice(0, 1), { blocked: null, run: null });
    expect(before[0]!.why).toBe("Reads int_claims. Compare with main to see whether its numbers change.");
    expect(impactSummary(before)).toBe("1 model may see different numbers.");
    expect(impactSummary([])).toBe("Nothing in the repo reads what this issue changes.");
  });
});
