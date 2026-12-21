// What Grain does next on an issue when the policy lets it move work on by itself (M5 task 4,
// decision 88). Pure: the facts are gathered by the app. Grain stops at every gate the issue's risk
// score asks a person for, at every failed agent run, at a question or decision an agent asked (M5
// task 6), and at anything a person is in the middle of; it never merges.
import type { Stage } from "./index.ts";
import type { GateType, PolicyGate } from "./transitions.ts";

/** An agent's latest run on the issue. */
export interface RunFact {
  status: "requested" | "queued" | "running" | "succeeded" | "failed" | "cancelled";
  requestedAt: string;
}

export const ADVANCE_AGENTS = ["design", "build", "test", "data-diff", "sensitive-data"] as const;
export type AdvanceAgent = (typeof ADVANCE_AGENTS)[number];

export interface AdvanceFacts {
  stage: Stage;
  approved: ReadonlySet<GateType>;
  /** When the design approval now in force was given. */
  designApprovedAt: string | null;
  /** The gates the latest risk score asks a person for; null when the issue was never scored. */
  required: readonly PolicyGate[] | null;
  scoredAt: string | null;
  /** The TRD: none, committed, or a draft with changes not yet committed and who made them last. */
  trd: { state: "none" } | { state: "committed"; at: string } | { state: "draft"; by: string };
  latest: Partial<Record<AdvanceAgent, RunFact>>;
  /** The agent running on the issue now, if any. */
  active: string | null;
  openQuestions: number;
  /** Decisions people made on the design agent's questions that the TRD does not take in yet (M5 task 6). */
  decisionsToApply?: number;
  /** Whether the latest build, tests and data diff make evidence that can be published. */
  evidence: { ready: true } | { ready: false; reason: string };
  pullRequest: boolean;
}

export type AdvanceStep =
  | { do: "move"; to: Stage }
  | { do: "run"; agent: AdvanceAgent }
  | { do: "commit_trd" }
  | { do: "score" }
  | { do: "give_design" }
  | { do: "publish" }
  | { wait: string };

const after = (a: string | undefined, b: string | null | undefined) =>
  a !== undefined && (b === null || b === undefined || Date.parse(a) > Date.parse(b));

/** A finished run that did not succeed stops Grain; a person decides what happens next. */
function failed(agent: AdvanceAgent, run: RunFact | undefined): AdvanceStep | null {
  if (!run || run.status === "succeeded") return null;
  if (run.status === "failed" || run.status === "cancelled") {
    return { wait: `The ${agent} agent's last run did not succeed; a person decides what happens next.` };
  }
  return { wait: `The ${agent} agent is working.` };
}

export function nextStep(f: AdvanceFacts): AdvanceStep {
  if (f.active) return { wait: `The ${f.active} agent is working.` };
  if (f.openQuestions > 0) return { wait: "An agent asked a question that a person must answer." };
  const needs = (gate: PolicyGate) => f.required === null || f.required.includes(gate);

  switch (f.stage) {
    case "inbox":
      return { wait: "A person moves the issue into Requirements." };
    case "requirements":
      return f.approved.has("prd_signoff")
        ? { do: "move", to: "tech_design" }
        : { wait: "A person signs off the PRD." };
    case "tech_design": {
      if (f.approved.has("approve_design")) return { do: "move", to: "build" };
      // A person answered the design agent's decisions: it drafts again so the TRD takes them in.
      if ((f.decisionsToApply ?? 0) > 0)
        return failed("design", f.latest.design) ?? { do: "run", agent: "design" };
      if (f.trd.state === "draft") {
        return f.trd.by === "agent:design"
          ? { do: "commit_trd" }
          : { wait: "The TRD has changes a person has not committed yet." };
      }
      if (f.trd.state === "none") {
        const design = f.latest.design;
        if (!design) return { do: "run", agent: "design" };
        return failed("design", design) ?? { wait: "The design agent finished without a TRD." };
      }
      if (f.required === null || after(f.trd.at, f.scoredAt)) return { do: "score" };
      if (needs("approve_design"))
        return { wait: "Design approval: the risk tier asks a person to approve the TRD." };
      return { do: "give_design" };
    }
    case "build": {
      const build = f.latest.build;
      if (!build || !after(build.requestedAt, f.designApprovedAt)) return { do: "run", agent: "build" };
      return failed("build", build) ?? { do: "move", to: "verify" };
    }
    case "verify": {
      if (f.pullRequest) return { do: "move", to: "review" };
      const build = f.latest.build;
      const test = f.latest.test;
      if (!test || !after(test.requestedAt, build?.requestedAt)) return { do: "run", agent: "test" };
      const testStopped = failed("test", test);
      if (testStopped) return testStopped;
      const diff = f.latest["data-diff"];
      // The data diff's own preconditions refuse it while tests fail; Grain then reports that.
      if (!diff || !after(diff.requestedAt, test.requestedAt)) return { do: "run", agent: "data-diff" };
      const diffStopped = failed("data-diff", diff);
      if (diffStopped) return diffStopped;
      // The sensitive data scan comes after the data diff (M5 task 7); its findings stop Grain through
      // the evidence, which waits until a build scans clean.
      const scan = f.latest["sensitive-data"];
      if (!scan || !after(scan.requestedAt, diff.requestedAt)) return { do: "run", agent: "sensitive-data" };
      const scanStopped = failed("sensitive-data", scan);
      if (scanStopped) return scanStopped;
      if (!f.evidence.ready) return { wait: f.evidence.reason };
      if (needs("accept_evidence") && !f.approved.has("accept_evidence")) {
        return { wait: "Evidence acceptance: the risk tier asks a person to accept the evidence." };
      }
      return { do: "publish" };
    }
    case "review":
      return { wait: "A person reviews and merges the pull request." };
    case "done":
      return { wait: "The issue is done." };
  }
}
