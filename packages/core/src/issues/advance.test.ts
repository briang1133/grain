import { describe, expect, it } from "vitest";
import { nextStep, type AdvanceFacts } from "./advance.ts";
import type { GateType } from "./transitions.ts";

const T = (minute: number) => `2026-12-21T10:${String(minute).padStart(2, "0")}:00.000Z`;
const ok = (minute: number) => ({ status: "succeeded" as const, requestedAt: T(minute) });

const facts = (over: Partial<AdvanceFacts> = {}, approved: GateType[] = ["prd_signoff"]): AdvanceFacts => ({
  stage: "tech_design",
  approved: new Set(approved),
  designApprovedAt: null,
  required: [],
  scoredAt: T(5),
  trd: { state: "committed", at: T(4) },
  latest: {},
  active: null,
  openQuestions: 0,
  evidence: { ready: false, reason: "Nothing has been built yet." },
  pullRequest: false,
  ...over,
});

describe("nextStep", () => {
  it("waits for a person while an agent works, a question is open, or the PRD is not signed off", () => {
    expect(nextStep(facts({ active: "build" }))).toEqual({ wait: "The build agent is working." });
    expect(nextStep(facts({ openQuestions: 1 }))).toEqual({
      wait: "An agent asked a question that a person must answer.",
    });
    expect(nextStep(facts({ stage: "requirements" }, []))).toEqual({ wait: "A person signs off the PRD." });
    expect(nextStep(facts({ stage: "requirements" }))).toEqual({ do: "move", to: "tech_design" });
  });

  it("has the design agent draft again once a person answers its decisions (M5 task 6)", () => {
    expect(nextStep(facts({ decisionsToApply: 1, latest: { design: ok(3) } }))).toEqual({
      do: "run",
      agent: "design",
    });
    expect(
      nextStep(facts({ decisionsToApply: 1, latest: { design: { status: "failed", requestedAt: T(6) } } })),
    ).toEqual({ wait: "The design agent's last run did not succeed; a person decides what happens next." });
    expect(nextStep(facts({ decisionsToApply: 1 }, ["prd_signoff", "approve_design"]))).toEqual({
      do: "move",
      to: "build",
    });
  });

  it("drafts, commits and scores the TRD before anything else in tech design", () => {
    expect(nextStep(facts({ trd: { state: "none" }, required: null, scoredAt: null }))).toEqual({
      do: "run",
      agent: "design",
    });
    expect(nextStep(facts({ trd: { state: "draft", by: "agent:design" } }))).toEqual({ do: "commit_trd" });
    expect(nextStep(facts({ trd: { state: "draft", by: "ana@example.com" } }))).toEqual({
      wait: "The TRD has changes a person has not committed yet.",
    });
    expect(nextStep(facts({ required: null, scoredAt: null }))).toEqual({ do: "score" });
    expect(nextStep(facts({ trd: { state: "committed", at: T(9) } }))).toEqual({ do: "score" });
    expect(
      nextStep(
        facts({ trd: { state: "none" }, latest: { design: { status: "failed", requestedAt: T(1) } } }),
      ),
    ).toEqual({
      wait: "The design agent's last run did not succeed; a person decides what happens next.",
    });
  });

  it("stops at design approval when the tier asks for it, and gives it otherwise", () => {
    expect(nextStep(facts({ required: ["approve_design", "approve_pull_request"] }))).toEqual({
      wait: "Design approval: the risk tier asks a person to approve the TRD.",
    });
    expect(nextStep(facts({ required: ["approve_pull_request"] }))).toEqual({ do: "give_design" });
    expect(nextStep(facts({}, ["prd_signoff", "approve_design"]))).toEqual({ do: "move", to: "build" });
  });

  it("builds after the design approval, and stops on a failed build", () => {
    const build = (over: Partial<AdvanceFacts>) =>
      nextStep(
        facts({ stage: "build", designApprovedAt: T(10), ...over }, ["prd_signoff", "approve_design"]),
      );
    expect(build({})).toEqual({ do: "run", agent: "build" });
    expect(build({ latest: { build: ok(2) } })).toEqual({ do: "run", agent: "build" });
    expect(build({ latest: { build: { status: "failed", requestedAt: T(11) } } })).toEqual({
      wait: "The build agent's last run did not succeed; a person decides what happens next.",
    });
    expect(build({ latest: { build: ok(11) } })).toEqual({ do: "move", to: "verify" });
  });

  it("tests, diffs, scans for sensitive data, then publishes unless the tier asks a person to accept the evidence", () => {
    const verify = (over: Partial<AdvanceFacts>) =>
      nextStep(facts({ stage: "verify", ...over }, ["prd_signoff", "approve_design"]));
    expect(verify({ latest: { build: ok(11) } })).toEqual({ do: "run", agent: "test" });
    expect(verify({ latest: { build: ok(11), test: ok(12) } })).toEqual({ do: "run", agent: "data-diff" });
    const diffed = { build: ok(11), test: ok(12), "data-diff": ok(13) };
    expect(verify({ latest: diffed })).toEqual({ do: "run", agent: "sensitive-data" });
    const ran = { ...diffed, "sensitive-data": ok(14) };
    expect(verify({ latest: ran, evidence: { ready: false, reason: "2 tests failed." } })).toEqual({
      wait: "2 tests failed.",
    });
    expect(verify({ latest: ran, evidence: { ready: true } })).toEqual({ do: "publish" });
    expect(verify({ latest: ran, evidence: { ready: true }, required: ["accept_evidence"] })).toEqual({
      wait: "Evidence acceptance: the risk tier asks a person to accept the evidence.",
    });
    expect(verify({ pullRequest: true })).toEqual({ do: "move", to: "review" });
  });

  it("never merges", () => {
    expect(nextStep(facts({ stage: "review" }))).toEqual({
      wait: "A person reviews and merges the pull request.",
    });
  });
});
