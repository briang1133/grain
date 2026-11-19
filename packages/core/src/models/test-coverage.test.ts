import { describe, expect, it } from "vitest";
import type { AssetRef, TestResult } from "../engine.ts";
import { describeCoverage, testCoverage } from "./test-coverage.ts";

const asset: AssetRef = { kind: "model", name: "mart_x", path: "pipelines/mart_x.sql" };
const result = (name: string, requirementId: string, passed = true): TestResult => ({
  name,
  asset,
  requirementId,
  passed,
});

describe("test coverage", () => {
  it("is complete when every test passes, names a signed-off requirement, and each requirement has one", () => {
    const results = [result("a", "R1"), result("b", "R2"), result("c", "R2")];
    const c = testCoverage(["R1", "R2"], results);
    expect(c).toEqual({
      total: 3,
      passed: 3,
      requirements: [
        { id: "R1", tests: 1, passing: 1 },
        { id: "R2", tests: 2, passing: 2 },
      ],
      uncovered: [],
      unmapped: [],
      ok: true,
    });
    expect(describeCoverage(c, results, "workspace.grain_dev_gr_1")).toBe(
      "All 3 tests passed in workspace.grain_dev_gr_1, and every requirement (R1, R2) has at least one.",
    );
  });

  it("reports failed tests, requirements without a test, and tests that name no or an unknown requirement", () => {
    const results = [result("a", "R1", false), result("b", "R1"), result("c", ""), result("d", "R9")];
    const c = testCoverage(["R1", "R2", "R3"], results);
    expect(c.ok).toBe(false);
    expect(c.uncovered).toEqual(["R2", "R3"]);
    expect(c.unmapped).toEqual([
      { name: "c", requirementId: "" },
      { name: "d", requirementId: "R9" },
    ]);
    expect(c.requirements[0]).toEqual({ id: "R1", tests: 2, passing: 1 });
    expect(describeCoverage(c, results, "s")).toBe(
      "1 of 4 tests failed in s: a. R2, R3 have no test. c names no requirement. d names R9, which the signed-off PRD does not have.",
    );
  });

  it("is not complete when nothing ran", () => {
    const c = testCoverage(["R1"], []);
    expect(c.ok).toBe(false);
    expect(describeCoverage(c, [], "s")).toBe("No tests ran in s. R1 has no test.");
  });
});
