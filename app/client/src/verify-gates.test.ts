import { describe, expect, it } from "vitest";
import type {
  DiffResultView,
  DiffView,
  EvidenceView,
  FindingView,
  MetricViewDiffView,
  DashboardDiffView,
  StandardsView,
  TestsView,
} from "./api.ts";
import { verifyGates } from "./verify-gates.ts";

const noTests: TestsView = { run: null, coverage: null };
const noDiff: DiffView = { blocked: "Run the tests first.", run: null };
const noStandards: StandardsView = { blocked: null, fixBlocked: null, run: null };
const noEvidence: EvidenceView = {
  blocked: "Run the tests first.",
  acceptance: { required: true, accepted: false },
  runs: null,
  markdown: null,
  pullRequest: null,
};

const tests = (ok: boolean): TestsView => ({
  run: { agentRunId: 1, target: "workspace.grain_dev_gr_1", at: "2026-12-18T10:00:00Z", results: [] },
  coverage: {
    total: 12,
    passed: ok ? 12 : 11,
    requirements: [],
    uncovered: ok ? [] : ["R4"],
    unmapped: [],
    ok,
  },
});
const result = (r: Partial<DiffResultView>): DiffResultView =>
  ({ status: "compared", added: 0, removed: 0, changed: 0, summary: "s", ...r }) as DiffResultView;
const diff = (...results: DiffResultView[]): DiffView => ({
  blocked: null,
  run: { agentRunId: 2, baseTarget: "b", target: "t", at: "2026-12-18T10:00:00Z", results },
});
const finding = (handled: FindingView["handled"]) => ({ id: 1, handled }) as FindingView;
const standards = (...findings: FindingView[]): StandardsView => ({
  blocked: null,
  fixBlocked: null,
  run: { agentRunId: 3, gate: "standards", at: "2026-12-18T10:00:00Z", findings },
});

/** A metric view comparison (M3) with one measure. */
const metricView = (over: Partial<MetricViewDiffView> = {}, changed = 0): MetricViewDiffView => ({
  asset: { kind: "metric_view", name: "v", path: "metric_views/v.yml" },
  status: "compared",
  compareBy: ["claim_month"],
  measures: [
    {
      measure: "paid",
      status: "compared",
      groups: 3,
      changed,
      baseTotal: "1",
      issueTotal: "1",
      rows: [],
    },
  ],
  summary: "v: summary.",
  ...over,
});

const board = (over: Partial<DashboardDiffView> = {}): DashboardDiffView => ({
  asset: { kind: "dashboard", name: "claims", path: "databricks/claims.lvdash.json" },
  status: "compared",
  changes: [],
  unmet: [],
  summary: "The dashboard claims summary.",
  ...over,
});

describe("verifyGates", () => {
  it("lists the gates in order, none run yet", () => {
    const gates = verifyGates({ tests: noTests, diff: noDiff, standards: noStandards, evidence: noEvidence });
    expect(gates.map((g) => [g.n, g.name, g.state])).toEqual([
      [1, "Tests", "not_run"],
      [2, "Data diff", "not_run"],
      [3, "Standards", "not_run"],
      [4, "Evidence", "not_run"],
    ]);
    expect(gates[3]!.detail).toBe("Run the tests first.");
  });

  it("adds the sensitive data scan after the standards when it is loaded (M5 task 7)", () => {
    const scan = (...findings: FindingView[]): StandardsView => ({
      ...standards(...findings),
      run: { ...standards(...findings).run!, gate: "sensitive_data" },
    });
    const at = (sensitive: StandardsView) =>
      verifyGates({
        tests: noTests,
        diff: noDiff,
        standards: noStandards,
        sensitive,
        evidence: noEvidence,
      })[3]!;
    expect(at({ ...scan(), run: null })).toMatchObject({ n: 4, name: "Sensitive data", state: "not_run" });
    expect(at(scan())).toMatchObject({ state: "passed" });
    expect(at(scan(finding(null), finding(null)))).toMatchObject({
      state: "failed",
      detail: "2 columns look like personal data in a model not marked sensitive.",
    });
  });

  it("passes clean gates and asks a person to look at changed numbers", () => {
    const gates = verifyGates({
      tests: tests(true),
      diff: diff(result({ status: "new" }), result({ changed: 3 })),
      standards: standards(),
      evidence: { ...noEvidence, blocked: null },
    });
    expect(gates.map((g) => g.state)).toEqual(["passed", "review", "passed", "review"]);
    expect(gates[0]!.detail).toBe("12 of 12 passing, every requirement covered.");
    expect(gates[1]!.detail).toBe("1 existing model changes: check the numbers below.");
  });

  it("fails what is broken and says why", () => {
    const gates = verifyGates({
      tests: tests(false),
      diff: diff(result({ status: "duplicate_keys", summary: "Keys repeat in the issue's version." })),
      standards: standards(
        finding(null),
        finding({ outcome: "applied", commitSha: "a", detail: "", agentRunId: 4 }),
      ),
      evidence: noEvidence,
    });
    expect(gates.slice(0, 3).map((g) => [g.state, g.detail])).toEqual([
      ["failed", "11 of 12 passing; 1 requirement without a test."],
      ["failed", "Keys repeat in the issue's version."],
      ["failed", "1 finding to fix."],
    ]);
  });

  it("counts handled findings and an open pull request", () => {
    const gates = verifyGates({
      tests: tests(true),
      diff: diff(result({ status: "new" })),
      standards: standards(finding({ outcome: "skipped", commitSha: null, detail: "", agentRunId: 4 })),
      evidence: {
        ...noEvidence,
        blocked: null,
        pullRequest: { number: 7 } as EvidenceView["pullRequest"],
      },
    });
    expect(gates[1]!.detail).toBe("1 new model; no existing model changes.");
    expect(gates[2]).toMatchObject({
      state: "review",
      detail: expect.stringContaining("0 fixed, 1 skipped"),
    });
    expect(gates[3]).toMatchObject({ state: "passed", detail: "Pull request #7 is open with the evidence." });
  });

  it("reads metric view measures in the data diff gate (M3)", () => {
    const gate = (v: MetricViewDiffView) =>
      verifyGates({
        tests: noTests,
        diff: {
          blocked: null,
          run: {
            agentRunId: 2,
            baseTarget: "b",
            target: "t",
            at: "2026-12-18T10:00:00Z",
            results: [],
            measures: [v],
          },
        },
        standards: noStandards,
        evidence: noEvidence,
      })[1]!;
    expect(gate(metricView())).toMatchObject({
      state: "passed",
      detail: "No measure changes in existing metric views.",
    });
    expect(gate(metricView({}, 2))).toMatchObject({
      state: "review",
      detail: "1 existing metric view changes: check the numbers below.",
    });
    expect(gate(metricView({ status: "new", measures: [] }))).toMatchObject({
      state: "passed",
      detail: "1 new metric view; nothing existing changes.",
    });
    expect(gate(metricView({ status: "failed", summary: "v could not be compared: x" }))).toMatchObject({
      state: "failed",
      detail: "v could not be compared: x",
    });
  });

  it("gates dashboards on their change list (M4)", () => {
    const gate = (d: DashboardDiffView) =>
      verifyGates({
        tests: tests(true),
        diff: {
          blocked: null,
          run: {
            agentRunId: 2,
            baseTarget: "b",
            target: "t",
            at: "2026-12-18T10:00:00Z",
            results: [],
            dashboards: [d],
          },
        },
        standards: noStandards,
        evidence: noEvidence,
      })[1]!;
    const added = {
      change: "added" as const,
      what: "filter" as const,
      key: "f",
      name: "Payer",
      text: "Added filter",
    };
    expect(gate(board())).toMatchObject({ state: "passed", detail: "No changes in existing dashboards." });
    expect(gate(board({ changes: [added] }))).toMatchObject({
      state: "review",
      detail: "1 existing dashboard changes: check the change list below.",
    });
    expect(gate(board({ status: "new", changes: [added] }))).toMatchObject({
      state: "passed",
      detail: "1 new dashboard; nothing existing changes.",
    });
    expect(gate(board({ unmet: ["The filter “Payer” is not added."], summary: "Not done." }))).toMatchObject({
      state: "failed",
      detail: "Not done.",
    });
  });
});
