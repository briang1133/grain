// Model layouts inside a TRD (issues #27 and #28, decision 51). Each new or changed model's layout
// is a fenced YAML block in "Proposed changes", opened with ```yaml grain-model, so the TRD stays
// one reviewable file and the layout sits next to the prose that explains it. The block is data:
// parsed as plain YAML and validated strictly.
import { parse, stringify } from "yaml";
import { parseModelLayout, testedRequirements, type ModelLayout } from "../models/layout.ts";
import { measuredRequirements, parseMetricViewLayout, type MetricViewLayout } from "../models/metric-view.ts";
import { parseDashboardSpec, specRequirements, type DashboardSpec } from "../models/dashboard-spec.ts";
import type { Criterion, Trd, TrdProblem } from "./trd.ts";

export const LAYOUT_INFO = "yaml grain-model";
/** The info string of a metric view layout block (M3). */
export const METRIC_VIEW_INFO = "yaml grain-metric-view";
/** The info string of a dashboard spec block (M4). */
export const DASHBOARD_INFO = "yaml grain-dashboard";

export interface LayoutBlock {
  layout: ModelLayout | null;
  /** Where the block is in the section, counted from 1, for problems. */
  index: number;
  problems: string[];
}

const OPEN = /^ {0,3}(`{3,}|~{3,})\s*yaml\s+grain-model\s*$/;
const OPEN_METRIC_VIEW = /^ {0,3}(`{3,}|~{3,})\s*yaml\s+grain-metric-view\s*$/;
const OPEN_DASHBOARD = /^ {0,3}(`{3,}|~{3,})\s*yaml\s+grain-dashboard\s*$/;

/** The YAML of each block opened by `open`, in order, parsed and validated by `check`. Never throws. */
function fencedBlocks<T>(
  markdown: string,
  open: RegExp,
  check: (raw: unknown) => { layout: T | null; problems: { at: string; message: string }[] },
): { layout: T | null; index: number; problems: string[] }[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: { layout: T | null; index: number; problems: string[] }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const opened = open.exec(lines[i]!);
    if (!opened) continue;
    const fence = opened[1]!;
    let end = i + 1;
    while (end < lines.length && !lines[end]!.trim().startsWith(fence[0]!.repeat(fence.length))) end++;
    const yaml = lines.slice(i + 1, end).join("\n");
    const index = blocks.length + 1;
    i = end;
    let raw: unknown;
    try {
      raw = parse(yaml, { maxAliasCount: 10, uniqueKeys: true, customTags: [] });
    } catch (err) {
      blocks.push({
        layout: null,
        index,
        problems: [`is not valid YAML: ${(err as Error).message.split("\n")[0]}`],
      });
      continue;
    }
    const { layout, problems } = check(raw);
    blocks.push({ layout, index, problems: problems.map((p) => `${p.at}: ${p.message}`) });
  }
  return blocks;
}

/** The layout blocks in a piece of Markdown, in order. Never throws. */
export function layoutBlocks(markdown: string): LayoutBlock[] {
  return fencedBlocks(markdown, OPEN, parseModelLayout);
}

export interface MetricViewBlock {
  layout: MetricViewLayout | null;
  index: number;
  problems: string[];
}

/** The metric view layout blocks in a piece of Markdown, in order (M3). Never throws. */
export function metricViewBlocks(markdown: string): MetricViewBlock[] {
  return fencedBlocks(markdown, OPEN_METRIC_VIEW, parseMetricViewLayout);
}

/** A metric view layout as the block the TRD holds. */
export function metricViewBlock(layout: MetricViewLayout): string {
  return ["```" + METRIC_VIEW_INFO, stringify(layout, { lineWidth: 0 }).trimEnd(), "```"].join("\n");
}

export interface DashboardBlock {
  spec: DashboardSpec | null;
  index: number;
  problems: string[];
}

/** The dashboard spec blocks in a piece of Markdown, in order (M4). Never throws. */
export function dashboardBlocks(markdown: string): DashboardBlock[] {
  return fencedBlocks(markdown, OPEN_DASHBOARD, (raw) => {
    const { spec, problems } = parseDashboardSpec(raw);
    return { layout: spec, problems };
  }).map(({ layout, index, problems }) => ({ spec: layout, index, problems }));
}

/** A dashboard spec as the block the TRD holds. */
export function dashboardBlock(spec: DashboardSpec): string {
  return ["```" + DASHBOARD_INFO, stringify(spec, { lineWidth: 0 }).trimEnd(), "```"].join("\n");
}

/** A layout as the block the TRD holds. */
export function layoutBlock(layout: ModelLayout): string {
  return ["```" + LAYOUT_INFO, stringify(layout, { lineWidth: 0 }).trimEnd(), "```"].join("\n");
}

/**
 * Problems with the TRD's model layouts: a block that does not parse, a test that names a
 * requirement the PRD does not have, two layouts for one model, a relationship test that can never
 * run or pass, and, when the PRD is known, a requirement no layout tests (M2 criterion 3).
 */
export function checkLayouts(trd: Trd, prdRequirements?: readonly Criterion[]): TrdProblem[] {
  const blocks = layoutBlocks(trd.changes);
  const views = metricViewBlocks(trd.changes);
  const dashboards = dashboardBlocks(trd.changes);
  if (blocks.length === 0 && views.length === 0 && dashboards.length === 0) return [];
  const problems: TrdProblem[] = [];
  const names = new Set<string>();
  const tested = new Set<string>();
  for (const b of blocks) {
    for (const p of b.problems)
      problems.push({ severity: "error", at: "changes", message: `Model layout ${b.index} ${p}` });
    if (!b.layout) continue;
    if (names.has(b.layout.name)) {
      problems.push({ severity: "error", at: "changes", message: `${b.layout.name} has two model layouts.` });
    }
    names.add(b.layout.name);
    for (const id of testedRequirements(b.layout)) tested.add(id);
  }
  // A metric view's measures are tested against a plain SQL calculation (M3), so each serves its requirements.
  for (const v of views) {
    for (const p of v.problems)
      problems.push({ severity: "error", at: "changes", message: `Metric view layout ${v.index} ${p}` });
    if (!v.layout) continue;
    if (names.has(v.layout.name)) {
      problems.push({ severity: "error", at: "changes", message: `${v.layout.name} has two layouts.` });
    }
    names.add(v.layout.name);
    for (const id of measuredRequirements(v.layout)) tested.add(id);
  }
  // A dashboard's widgets are tested by running their queries in the dev schema (decision 80).
  const files = new Set<string>();
  for (const d of dashboards) {
    for (const p of d.problems)
      problems.push({ severity: "error", at: "changes", message: `Dashboard spec ${d.index} ${p}` });
    if (!d.spec) continue;
    if (files.has(d.spec.name))
      problems.push({ severity: "error", at: "changes", message: `${d.spec.name} has two dashboard specs.` });
    files.add(d.spec.name);
    for (const id of specRequirements(d.spec)) tested.add(id);
  }
  // Relationship tests run in the issue's dev schema: a bare name finds only the models built
  // there, so any other table must be named in full. A test against its own model never passes.
  const models = new Set(blocks.flatMap((b) => (b.layout ? [b.layout.name] : [])));
  for (const b of blocks) {
    const l = b.layout;
    if (!l) continue;
    for (const c of l.columns) {
      for (const t of c.tests) {
        if (t.type !== "relationship") continue;
        if (t.to === l.name)
          problems.push({
            severity: "error",
            at: "changes",
            message: `${l.name}.${c.name} has a relationship test against its own model, which can never pass; test against another table's key, or use a model test.`,
          });
        else if (!t.to.includes(".") && !models.has(t.to))
          problems.push({
            severity: "error",
            at: "changes",
            message: `${l.name}.${c.name} has a relationship test against ${t.to}, which is not a model in this TRD; name the table in full, such as workspace.dental_claims.${t.to}.`,
          });
      }
    }
  }
  if (prdRequirements) {
    const ids = new Set(prdRequirements.map((r) => r.id));
    for (const id of [...tested].toSorted()) {
      if (!ids.has(id))
        problems.push({
          severity: "error",
          at: id,
          message: `A layout tests ${id}, which is not in the PRD.`,
        });
    }
    for (const r of prdRequirements) {
      if (!tested.has(r.id)) {
        problems.push({
          severity: "error",
          at: r.id,
          message: `${r.id} has no test in any model layout, measure in any metric view layout, or widget in any dashboard spec.`,
        });
      }
    }
  }
  return problems;
}

/** A model's place in Proposed changes: the YAML as written, and the layout when it is valid. */
export interface LayoutEntry {
  yaml: string;
  layout: ModelLayout | null;
  problems: string[];
}

/** A metric view's place in Proposed changes (M3), in the same shape as a model's. */
export interface MetricViewEntry {
  yaml: string;
  layout: MetricViewLayout | null;
  problems: string[];
}

const MODEL_HEADING = /^#{3,6}\s+Model\s+`?[a-z0-9_]+`?\s*$/;
const METRIC_VIEW_HEADING = /^#{3,6}\s+Metric\s+view\s+`?[a-z0-9_]+`?\s*$/;

/**
 * Split "Proposed changes" into its prose, its model layouts and its metric view layouts, so the TRD
 * screen can show the prose as text and each layout as a form. Each block and the "### Model `name`"
 * or "### Metric view `name`" heading just above it are taken out of the prose; joinChanges puts them
 * back. An invalid block keeps its YAML.
 */
export function splitChanges(changes: string): {
  prose: string;
  layouts: LayoutEntry[];
  metricViews: MetricViewEntry[];
} {
  const lines = changes.replace(/\r\n?/g, "\n").split("\n");
  const kept: string[] = [];
  const layouts: LayoutEntry[] = [];
  const metricViews: MetricViewEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const model = OPEN.exec(lines[i]!);
    const view = model ? null : OPEN_METRIC_VIEW.exec(lines[i]!);
    const open = model ?? view;
    if (!open) {
      kept.push(lines[i]!);
      continue;
    }
    const fence = open[1]!;
    let end = i + 1;
    while (end < lines.length && !lines[end]!.trim().startsWith(fence[0]!.repeat(fence.length))) end++;
    const yaml = lines.slice(i + 1, end).join("\n");
    // Drop the heading that introduces the block, and the blank lines between them.
    while (kept.length > 0 && kept.at(-1)!.trim() === "") kept.pop();
    if (kept.length > 0 && (model ? MODEL_HEADING : METRIC_VIEW_HEADING).test(kept.at(-1)!.trim()))
      kept.pop();
    if (model) layouts.push(layoutEntry(yaml));
    else metricViews.push(metricViewEntry(yaml));
    i = end;
  }
  return {
    prose: kept
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    layouts,
    metricViews,
  };
}

const headed = (kind: string, info: string, e: { yaml: string; layout: { name: string } | null }) => {
  const name = e.layout?.name ?? /^name:\s*([a-z0-9_]+)/m.exec(e.yaml)?.[1] ?? "unnamed";
  return `### ${kind} \`${name}\`\n\n${"```" + info}\n${e.yaml.trimEnd()}\n\`\`\``;
};

/**
 * Proposed changes from prose and layouts: each layout under its own heading, as the design agent
 * writes it, models first and then metric views.
 */
export function joinChanges(
  prose: string,
  layouts: LayoutEntry[],
  metricViews: MetricViewEntry[] = [],
): string {
  return [
    prose.trim(),
    ...layouts.map((e) => headed("Model", LAYOUT_INFO, e)),
    ...metricViews.map((e) => headed("Metric view", METRIC_VIEW_INFO, e)),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Read YAML a person typed into a layout entry. Never throws. */
export function layoutEntry(yaml: string): LayoutEntry {
  const [block] = layoutBlocks(["```" + LAYOUT_INFO, yaml, "```"].join("\n"));
  return { yaml, layout: block?.layout ?? null, problems: block?.problems ?? ["is empty"] };
}

/** An entry from a layout the form produced. */
export const entryFor = (layout: ModelLayout): LayoutEntry => ({
  yaml: stringify(layout, { lineWidth: 0 }).trimEnd(),
  layout,
  problems: [],
});

/** Read YAML a person typed into a metric view entry. Never throws. */
export function metricViewEntry(yaml: string): MetricViewEntry {
  const [block] = metricViewBlocks(["```" + METRIC_VIEW_INFO, yaml, "```"].join("\n"));
  return { yaml, layout: block?.layout ?? null, problems: block?.problems ?? ["is empty"] };
}

/** An entry from a metric view layout the form produced. */
export const metricViewEntryFor = (layout: MetricViewLayout): MetricViewEntry => ({
  yaml: stringify(layout, { lineWidth: 0 }).trimEnd(),
  layout,
  problems: [],
});
