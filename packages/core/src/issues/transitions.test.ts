import { describe, expect, it } from "vitest";
import type { Stage } from "./index.ts";
import { availableMoves, checkTransition, type GateType, type TransitionFacts } from "./transitions.ts";

const facts = (
  stage: Stage,
  approved: GateType[] = [],
  riskTier: TransitionFacts["riskTier"] = "high",
): TransitionFacts => ({
  stage,
  riskTier,
  approvedGates: new Set(approved),
});

describe("stage transitions", () => {
  it("moves forward one stage freely where no gate guards it", () => {
    expect(checkTransition(facts("inbox"), "requirements")).toEqual({ allowed: true });
    expect(checkTransition(facts("build"), "verify")).toEqual({ allowed: true });
  });

  it("refuses skipping stages and staying put", () => {
    expect(checkTransition(facts("inbox"), "build")).toMatchObject({ allowed: false });
    expect(checkTransition(facts("inbox"), "inbox")).toMatchObject({ allowed: false });
  });

  it("allows sending work back to any earlier stage", () => {
    expect(checkTransition(facts("verify"), "requirements")).toEqual({ allowed: true });
  });

  it("needs a signed-off PRD to enter tech design, at every tier", () => {
    for (const tier of ["low", "medium", "high"] as const) {
      expect(checkTransition(facts("requirements", [], tier), "tech_design")).toEqual({
        allowed: false,
        reasons: ["The PRD must be signed off before tech design starts."],
      });
      expect(checkTransition(facts("requirements", ["prd_signoff"], tier), "tech_design")).toEqual({
        allowed: true,
      });
    }
  });

  it("needs an approved TRD to enter build only where policy requires one", () => {
    expect(checkTransition(facts("tech_design", ["prd_signoff"], "high"), "build")).toMatchObject({
      allowed: false,
      reasons: [expect.stringContaining("approved TRD")],
    });
    expect(checkTransition(facts("tech_design", ["prd_signoff", "approve_design"], "high"), "build")).toEqual(
      {
        allowed: true,
      },
    );
    expect(checkTransition(facts("tech_design", [], "medium"), "build")).toEqual({ allowed: true });
    expect(checkTransition(facts("tech_design", [], "low"), "build")).toEqual({ allowed: true });
  });

  it("follows a policy that differs from the default", () => {
    const f = { ...facts("tech_design", [], "low"), policyGates: ["approve_design"] as const };
    expect(checkTransition(f, "build")).toMatchObject({ allowed: false });
  });

  it("lists the next stage, with its check, and every earlier stage", () => {
    const moves = availableMoves(facts("tech_design", ["prd_signoff"]));
    expect(moves.map((m) => `${m.direction}:${m.to}:${m.check.allowed}`)).toEqual([
      "forward:build:false",
      "back:requirements:true",
      "back:inbox:true",
    ]);
    expect(availableMoves(facts("done")).every((m) => m.direction === "back")).toBe(true);
  });
});
