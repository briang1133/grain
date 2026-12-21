// The quality gates on the Verify page (M2), in the order the agents run them: each with its state
// and one line saying why, worked out from what the gates' own panels already load.
import type { DiffView, EvidenceView, StandardsView, TestsView } from "./api.ts";

export type GateState = "passed" | "review" | "failed" | "not_run";

export interface VerifyGate {
  n: number;
  name: string;
  state: GateState;
  detail: string;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function testsGate(tests: TestsView): Omit<VerifyGate, "n" | "name"> {
  if (!tests.run) return { state: "not_run", detail: "The test agent has not run yet." };
  const { passed, total, uncovered, unmapped, ok } = tests.coverage;
  if (ok) return { state: "passed", detail: `${passed} of ${total} passing, every requirement covered.` };
  const problems = [`${passed} of ${total} passing`];
  if (uncovered.length) problems.push(`${plural(uncovered.length, "requirement")} without a test`);
  if (unmapped.length) problems.push(`${plural(unmapped.length, "test")} naming no signed-off requirement`);
  return { state: "failed", detail: `${problems.join("; ")}.` };
}

function diffGate(diff: DiffView): Omit<VerifyGate, "n" | "name"> {
  if (!diff.run) return { state: "not_run", detail: "The data diff agent has not run yet." };
  const results = diff.run.results;
  const views = diff.run.measures ?? [];
  const boards = diff.run.dashboards ?? [];
  const broken = [
    ...results.filter((r) => r.status === "failed" || r.status === "duplicate_keys"),
    ...views.filter((v) => v.status === "failed" || v.measures.some((m) => m.status === "failed")),
    ...boards.filter((d) => d.status === "failed" || d.unmet.length > 0),
  ];
  if (broken.length) {
    return { state: "failed", detail: broken.map((r) => r.summary).join(" ") };
  }
  const changed = results.filter(
    (r) => r.status === "compared" && (r.added > 0 || r.removed > 0 || r.changed > 0),
  );
  // A metric view changes when a measure's value moves in any group, or a measure comes or goes.
  const changedViews = views.filter(
    (v) =>
      v.status === "compared" &&
      v.measures.some((m) => m.status !== "compared" || (m.changed ?? 0) > 0 || m.baseTotal !== m.issueTotal),
  );
  const changedBoards = boards.filter((d) => d.status === "compared" && d.changes.length > 0);
  if (changed.length || changedViews.length || changedBoards.length) {
    const what = [
      ...(changed.length ? [plural(changed.length, "existing model")] : []),
      ...(changedViews.length ? [plural(changedViews.length, "existing metric view")] : []),
      ...(changedBoards.length ? [plural(changedBoards.length, "existing dashboard")] : []),
    ];
    const one = changed.length + changedViews.length + changedBoards.length === 1;
    const look =
      changedBoards.length && !changed.length && !changedViews.length
        ? "check the change list below."
        : "check the numbers below.";
    return {
      state: "review",
      detail: `${what.join(" and ")} change${one ? "s" : ""}: ${look}`,
    };
  }
  const added = results.filter((r) => r.status === "new").length;
  const addedViews = views.filter((v) => v.status === "new").length;
  const addedBoards = boards.filter((d) => d.status === "new").length;
  const news = [
    ...(added ? [plural(added, "new model")] : []),
    ...(addedViews ? [plural(addedViews, "new metric view")] : []),
    ...(addedBoards ? [plural(addedBoards, "new dashboard")] : []),
  ].join(" and ");
  return {
    state: "passed",
    detail: news
      ? `${news}; ${views.length || boards.length ? "nothing existing changes" : "no existing model changes"}.`
      : boards.length && !results.length && !views.length
        ? "No changes in existing dashboards."
        : views.length && !results.length
          ? "No measure changes in existing metric views."
          : "No rows or values change in existing models.",
  };
}

function standardsGate(standards: StandardsView): Omit<VerifyGate, "n" | "name"> {
  if (!standards.run) return { state: "not_run", detail: "The standards agent has not run yet." };
  const findings = standards.run.findings;
  const open = findings.filter((f) => !f.handled).length;
  if (open) return { state: "failed", detail: `${plural(open, "finding")} to fix.` };
  if (!findings.length) return { state: "passed", detail: "Meets every rule in the team's standards." };
  const applied = findings.filter((f) => f.handled?.outcome === "applied").length;
  return {
    state: "review",
    detail: `${applied} fixed, ${findings.length - applied} skipped: run the tests and check the standards again.`,
  };
}

function sensitiveGate(scan: StandardsView): Omit<VerifyGate, "n" | "name"> {
  if (!scan.run) return { state: "not_run", detail: "The sensitive data scan has not run yet." };
  const findings = scan.run.findings;
  const open = findings.filter((f) => !f.handled).length;
  if (!findings.length)
    return { state: "passed", detail: "No column looks like personal data that is not declared." };
  if (open)
    return {
      state: "failed",
      detail: `${plural(open, "column")} look${open === 1 ? "s" : ""} like personal data in a model not marked sensitive.`,
    };
  return { state: "review", detail: "The fix agent handled the findings: build and scan again." };
}

function evidenceGate(evidence: EvidenceView): Omit<VerifyGate, "n" | "name"> {
  if (evidence.pullRequest) {
    return {
      state: "passed",
      detail: `Pull request #${evidence.pullRequest.number} is open with the evidence.`,
    };
  }
  if (evidence.blocked) return { state: "not_run", detail: evidence.blocked };
  if (!evidence.acceptance.required) {
    return { state: "passed", detail: "This risk tier needs no acceptance: the evidence can be published." };
  }
  return evidence.acceptance.accepted
    ? { state: "passed", detail: "Accepted: the evidence can be published." }
    : { state: "review", detail: "This risk tier asks a person to accept the evidence before review." };
}

export function verifyGates(views: {
  tests: TestsView;
  diff: DiffView;
  standards: StandardsView;
  /** The sensitive data scan (M5 task 7); left out by callers that do not load it. */
  sensitive?: StandardsView;
  evidence: EvidenceView;
}): VerifyGate[] {
  return [
    { name: "Tests", ...testsGate(views.tests) },
    { name: "Data diff", ...diffGate(views.diff) },
    { name: "Standards", ...standardsGate(views.standards) },
    ...(views.sensitive ? [{ name: "Sensitive data", ...sensitiveGate(views.sensitive) }] : []),
    { name: "Evidence", ...evidenceGate(views.evidence) },
  ].map((g, i) => ({ n: i + 1, ...g }));
}
