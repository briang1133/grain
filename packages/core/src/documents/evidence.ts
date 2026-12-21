// The evidence pack (issue #34): what Verify found, as `specs/<ISSUE-ID>/evidence.md` on the issue's
// branch and as the pull request's description. Written by Grain from stored results, never by a
// model, so every number in it is one an agent measured. Every test names a requirement, and every
// signed-off requirement is listed with its tests (M2 criterion 3).
import type { DashboardDiff } from "../models/dashboard-diff.ts";
import type { DiffResult } from "../engine.ts";
import { formatDimension, formatMeasure, measureChange, type MetricViewDiff } from "../models/metric-view.ts";
import type { Criterion } from "./trd.ts";

export interface EvidenceTest {
  model: string;
  name: string;
  /** Empty when the test names no requirement. */
  requirementId: string;
  passed: boolean;
  failingRows: number | null;
  detail: string;
}

export interface EvidenceRun {
  agent: string;
  id: number;
  requestedBy: string;
  requestedAt: string;
  finishedAt: string | null;
  status: string;
  summary: string;
}

export interface EvidenceInput {
  issue: { key: string; title: string; branch: string };
  /** The requirements as signed off, and who signed them off. */
  requirements: Criterion[];
  signedOff: { by: string; at: string };
  tests: { target: string; at: string; results: EvidenceTest[] };
  diff: {
    target: string;
    baseTarget: string;
    at: string;
    results: (DiffResult & { summary: string })[];
    /** Metric views (M3), measure by measure. */
    measures?: (MetricViewDiff & { summary: string })[];
    /** Dashboards (M4): each one's change list compared with main. */
    dashboards?: (DashboardDiff & { summary: string })[];
  } | null;
  /** The agent runs this pack is built from: build, tests and data diff. */
  runs: EvidenceRun[];
  /** When the newest run the pack comes from finished, so the same runs always give the same file. */
  generatedAt: string;
}

/** A pull request description longer than this is cut, with a pointer to the file. */
export const MAX_DESCRIPTION = 60_000;
const MAX_PERIODS = 24;

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
const n = (v: number | null) => (v === null ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: 2 }));
const day = (iso: string) => iso.replace("T", " ").slice(0, 16) + " UTC";
const changeOf = (a: number | null, b: number | null) => {
  if (a === null || b === null) return "—";
  const d = b - a;
  if (Math.abs(d) < 0.005) return "none";
  return `${d > 0 ? "+" : "−"}${n(Math.abs(d))}`;
};
const seconds = (r: EvidenceRun) =>
  r.finishedAt ? `${Math.round((Date.parse(r.finishedAt) - Date.parse(r.requestedAt)) / 1000)} s` : "—";

function testsSection(input: EvidenceInput): string[] {
  const { results } = input.tests;
  const passed = results.filter((t) => t.passed).length;
  const known = new Set(input.requirements.map((r) => r.id));
  const lines = [
    "## Requirements and their tests",
    "",
    `${passed} of ${results.length} tests passed in \`${input.tests.target}\` (${day(input.tests.at)}). Each test is a query that returns the rows that break it; it passes when it returns none.`,
    "",
    "| Requirement | Tests | Result |",
    "|---|---|---|",
    ...input.requirements.map((r) => {
      const mine = results.filter((t) => t.requirementId === r.id);
      const ok = mine.filter((t) => t.passed).length;
      return `| **${r.id}** ${cell(r.text)} | ${mine.length === 0 ? "**none**" : mine.map((t) => `\`${t.name}\``).join("<br>")} | ${mine.length === 0 ? "**No test**" : `${ok} of ${mine.length} passed`} |`;
    }),
  ];
  const unmapped = results.filter((t) => !known.has(t.requirementId));
  if (unmapped.length > 0)
    lines.push(
      "",
      `**Not mapped to a signed-off requirement:** ${unmapped.map((t) => `\`${t.name}\` (${t.requirementId || "none"})`).join(", ")}.`,
    );
  lines.push(
    "",
    "<details><summary>Every test</summary>",
    "",
    "| Test | Requirement | Model | Result | What it checks |",
    "|---|---|---|---|---|",
    ...results.map(
      (t) =>
        `| \`${t.name}\` | ${t.requirementId || "none"} | \`${t.model}\` | ${t.passed ? "Passed" : `**Failed**${t.failingRows ? ` (${n(t.failingRows)} rows)` : ""}`} | ${cell(t.detail)} |`,
    ),
    "",
    "</details>",
  );
  return lines;
}

function modelDiff(d: DiffResult & { summary: string }): string[] {
  const lines = [`### \`${d.asset.name}\``, "", d.summary, ""];
  if (d.status === "compared" || d.status === "duplicate_keys") {
    lines.push(
      "| Rows on main | Rows in the issue | Added | Removed | Changed | Key unique |",
      "|---|---|---|---|---|---|",
      `| ${n(d.baseRows)} | ${n(d.issueRows)} | ${d.status === "compared" ? n(d.added) : "—"} | ${d.status === "compared" ? n(d.removed) : "—"} | ${d.status === "compared" ? n(d.changed) : "—"} | ${d.duplicateKeys.issue > 0 ? "**No**" : "Yes"} (${d.keys.map((k) => `\`${k}\``).join(", ")}) |`,
      "",
    );
  }
  // Only columns that moved: totals of columns such as medians mean nothing on their own.
  const moved = d.columns.filter(
    (c) => (c.changed ?? 0) > 0 || c.on !== "both" || changeOf(c.baseTotal, c.issueTotal) !== "none",
  );
  if (moved.length > 0) {
    lines.push(
      "| Column | Rows changed | Total on main | Total in the issue | Change |",
      "|---|---|---|---|---|",
      ...moved.map(
        (c) =>
          `| \`${c.name}\` | ${c.on === "issue" ? "new column" : c.on === "base" ? "column removed" : n(c.changed)} | ${n(c.baseTotal)} | ${n(c.issueTotal)} | ${changeOf(c.baseTotal, c.issueTotal)} |`,
      ),
      "",
    );
  }
  const columns = moved
    .filter((c) => c.on === "both" && changeOf(c.baseTotal, c.issueTotal) !== "none")
    .map((c) => c.name);
  const periods = d.periods.filter((p) =>
    p.totals.some((t) => columns.includes(t.column) && changeOf(t.base, t.issue) !== "none"),
  );
  if (d.periodColumn && periods.length > 0) {
    lines.push(
      `**Effect on reported numbers, by \`${d.periodColumn}\`**${periods.length > MAX_PERIODS ? ` (the latest ${MAX_PERIODS} of ${periods.length} periods that changed)` : ""}:`,
      "",
      `| ${d.periodColumn} | ${columns.map((c) => `\`${c}\` on main | in the issue | change`).join(" | ")} |`,
      `|---|${columns.map(() => "---|---|---").join("|")}|`,
      ...periods.slice(-MAX_PERIODS).map((p) => {
        const vals = columns.map((c) => {
          const t = p.totals.find((x) => x.column === c);
          return `${n(t?.base ?? null)} | ${n(t?.issue ?? null)} | ${changeOf(t?.base ?? null, t?.issue ?? null)}`;
        });
        return `| ${p.period} | ${vals.join(" | ")} |`;
      }),
      "",
    );
  }
  for (const [label, keys] of [
    ["Examples of rows added", d.examples.added],
    ["Examples of rows removed", d.examples.removed],
    ["Examples of rows changed", d.examples.changed],
    ["Repeated keys", d.examples.duplicate],
  ] as const) {
    if (keys.length > 0) lines.push(`${label}: ${keys.map((k) => `\`${cell(k)}\``).join("; ")}.`, "");
  }
  return lines;
}

/** Changed groups shown for each measure in the pack. */
const MAX_GROUPS = 20;

function viewDiff(d: MetricViewDiff & { summary: string }): string[] {
  const lines = [`### Metric view \`${d.asset.name}\``, "", d.summary, ""];
  const compared = d.measures.filter((m) => m.status === "compared");
  if (compared.length === 0) return lines;
  const by = d.compareBy.length > 0 ? d.compareBy.map((c) => `\`${c}\``).join(", ") : "none (totals only)";
  lines.push(
    `Grouped by ${by}.`,
    "",
    "| Measure | Total on main | Total in the issue | Change | Groups changed |",
    "|---|---|---|---|---|",
    ...compared.map(
      (m) =>
        `| \`${m.measure}\` | ${cell(formatMeasure(m.baseTotal))} | ${cell(formatMeasure(m.issueTotal))} | ${measureChange(m.baseTotal, m.issueTotal)} | ${n(m.changed)} of ${n(m.groups)} |`,
    ),
    "",
  );
  for (const m of compared) {
    const rows = m.rows.filter((r) => r.changed).slice(0, MAX_GROUPS);
    if (rows.length === 0 || d.compareBy.length === 0) continue;
    lines.push(
      `**\`${m.measure}\` by ${by}**${(m.changed ?? 0) > rows.length ? ` (the first ${rows.length} of ${n(m.changed)} groups that changed)` : ""}:`,
      "",
      `| ${d.compareBy.map((c) => `\`${c}\``).join(" | ")} | On main | In the issue | Change |`,
      `|${d.compareBy.map(() => "---|").join("")}---|---|---|`,
      ...rows.map(
        (r) =>
          `| ${d.compareBy.map((c) => cell(formatDimension(r.dims[c] ?? null))).join(" | ")} | ${cell(formatMeasure(r.base))} | ${cell(formatMeasure(r.issue))} | ${measureChange(r.base, r.issue)} |`,
      ),
      "",
    );
  }
  return lines;
}

/** Changes listed for each dashboard in the pack. */
const MAX_CHANGES = 50;

function dashboardDiff(d: DashboardDiff & { summary: string }): string[] {
  const lines = [`### Dashboard \`${d.asset.name}\``, "", d.summary, ""];
  if (d.unmet.length > 0) lines.push("Not yet done:", "", ...d.unmet.map((u) => `- ${u}`), "");
  if (d.changes.length === 0) return lines;
  const shown = d.changes.slice(0, MAX_CHANGES);
  lines.push(
    d.status === "new" ? "What it has:" : "Changes from main:",
    "",
    ...shown.map((c) => `- ${c.text}`),
    ...(d.changes.length > shown.length ? [`- …and ${d.changes.length - shown.length} more`] : []),
    "",
  );
  return lines;
}

/** The evidence pack as Markdown. */
export function renderEvidence(input: EvidenceInput): string {
  const { issue } = input;
  const passed = input.tests.results.filter((t) => t.passed).length;
  const covered = input.requirements.filter((r) => input.tests.results.some((t) => t.requirementId === r.id));
  const lines = [
    `# Evidence for ${issue.key}: ${issue.title}`,
    "",
    `Written by Grain from the issue's latest build, tests and data diff, the last of which finished ${day(input.generatedAt)}, for the branch \`${issue.branch}\`. Every number here was measured by an agent; none was written by a model.`,
    "",
    "## Summary",
    "",
    `- **Tests:** ${passed} of ${input.tests.results.length} passed; ${covered.length} of ${input.requirements.length} signed-off requirements have at least one test.`,
    input.diff
      ? `- **Data diff:** ${[...input.diff.results, ...(input.diff.measures ?? []), ...(input.diff.dashboards ?? [])].map((d) => d.summary).join(" ")}`
      : "- **Data diff:** not run.",
    `- **Requirements:** ${input.requirements.map((r) => r.id).join(", ")}, as signed off by ${input.signedOff.by} on ${day(input.signedOff.at)}.`,
    "",
    ...testsSection(input),
    "",
    "## Data diff",
    "",
  ];
  if (input.diff && input.diff.results.length === 0 && !input.diff.measures?.length) {
    lines.push(
      `Each dashboard file on \`${issue.branch}\` compared with main's (${day(input.diff.at)}). Dashboards have no rows of their own; their queries are tested above.`,
      "",
      ...(input.diff.dashboards ?? []).flatMap(dashboardDiff),
    );
  } else if (input.diff) {
    lines.push(
      `\`${input.diff.target}\` compared with main's version built at the same time in \`${input.diff.baseTarget}\` (${day(input.diff.at)})${input.diff.results.length > 0 ? ", matching rows by each model's keys" : ""}${input.diff.measures?.length ? `${input.diff.results.length > 0 ? ", and" : ","} comparing each metric view measure by the dimensions the TRD names` : ""}.`,
      "",
      ...input.diff.results.flatMap(modelDiff),
      ...(input.diff.measures ?? []).flatMap(viewDiff),
      ...(input.diff.dashboards ?? []).flatMap(dashboardDiff),
    );
  } else {
    lines.push("Not run.", "");
  }
  lines.push(
    "## Run details",
    "",
    "| Agent | Run | Asked by | Started | Took | Result |",
    "|---|---|---|---|---|---|",
    ...input.runs.map(
      (r) =>
        `| ${r.agent} | ${r.id} | ${cell(r.requestedBy)} | ${day(r.requestedAt)} | ${seconds(r)} | ${cell(r.summary || r.status)} |`,
    ),
    "",
    "## Not in this pack yet",
    "",
    "Cost and run time, the standards review and the sensitive data scan are separate Verify gates; see them on the issue's Verify tab.",
    "",
  );
  return lines.join("\n");
}

/** The pull request's description: the pack, cut to fit with a pointer to the full file when long. */
export function evidenceDescription(markdown: string, filePath: string): string {
  if (markdown.length <= MAX_DESCRIPTION) return markdown;
  const cut = markdown.slice(0, MAX_DESCRIPTION);
  return `${cut.slice(0, cut.lastIndexOf("\n"))}\n\n…\n\nThe full evidence is in \`${filePath}\` on this branch.\n`;
}
