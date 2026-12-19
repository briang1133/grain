// The metric view layout (M3). It says what a Unity Catalog metric view is, in the TRD, with what
// Grain needs on top of Databricks' own YAML: a requirement for each measure, and the dimensions a
// comparison with prod is grouped by. `metricViewYaml` turns it into the YAML file the analytics repo
// keeps (spec 1.1, `docs/findings/m3-metric-view-docs.md`), and `layoutFromMetricView` reads such a
// file back, so an existing metric view can be changed. It comes from a TRD or the analytics repo,
// so it is data: validated strictly, with every name checked before it reaches SQL.
import { parse, stringify } from "yaml";
import { z } from "zod";
import { REQUIREMENT_ID } from "../documents/prd.ts";
import { SQL_NAME, type LayoutProblem } from "./layout.ts";

/** A table a metric view reads, always in full: `catalog.schema.table` (unqualified names are open question 8). */
export const QUALIFIED_TABLE = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
/** The Databricks metric view spec version Grain writes. */
export const METRIC_VIEW_VERSION = "1.1";

const name = z
  .string()
  .regex(SQL_NAME, "must be lowercase letters, digits and underscores, starting with a letter");
const requirement = z.string().regex(REQUIREMENT_ID, "must be a requirement ID such as R1");
const table = z.string().regex(QUALIFIED_TABLE, "must be a full table name, catalog.schema.table");
const prose = (max: number) => z.string().max(max);
/**
 * A SQL expression. The build puts the YAML between `$$` in a CREATE statement, so `$$` can never
 * appear; the warehouse checks the rest when it compiles the view.
 */
const expression = z
  .string()
  .min(1)
  .max(4000)
  .refine((s) => !s.includes("$$"), "must not contain $$");

export const metricViewLayoutSchema = z
  .strictObject({
    name,
    description: prose(2000).min(1),
    /** The fact table: one row per what the measures count. */
    source: table,
    /** A condition every row must meet, as SQL. */
    filter: expression.optional(),
    joins: z
      .array(
        z.strictObject({
          name,
          source: table,
          /** The join condition, with `source.` for the fact table and the join's name for this one. */
          on: expression,
        }),
      )
      .max(20)
      .default([]),
    dimensions: z
      .array(z.strictObject({ name, expr: expression, description: prose(1000).default("") }))
      .min(1)
      .max(200),
    measures: z
      .array(
        z.strictObject({
          name,
          /** An aggregate, such as SUM(source.paid_amount). */
          expr: expression,
          description: prose(1000).min(1),
          requirements: z.array(requirement).max(20).default([]),
        }),
      )
      .min(1)
      .max(200),
    /** Dimensions the comparison with prod groups each measure by. */
    compare_by: z.array(name).max(5).default([]),
  })
  .superRefine((layout, ctx) => {
    const seen = new Map<string, string>();
    const once = (kind: string, n: string, path: (string | number)[]) => {
      const before = seen.get(n);
      if (before) ctx.addIssue({ code: "custom", path, message: `"${n}" is already a ${before}` });
      seen.set(n, kind);
    };
    layout.joins.forEach((j, i) => once("join", j.name, ["joins", i, "name"]));
    layout.dimensions.forEach((d, i) => once("dimension", d.name, ["dimensions", i, "name"]));
    layout.measures.forEach((m, i) => once("measure", m.name, ["measures", i, "name"]));
    if (layout.joins.some((j) => j.name === "source"))
      ctx.addIssue({
        code: "custom",
        path: ["joins"],
        message: '"source" names the fact table; use another name',
      });
    const dimensions = new Set(layout.dimensions.map((d) => d.name));
    layout.compare_by.forEach((c, i) => {
      if (!dimensions.has(c))
        ctx.addIssue({ code: "custom", path: ["compare_by", i], message: `"${c}" is not a dimension` });
    });
  });

export type MetricViewLayout = z.output<typeof metricViewLayoutSchema>;
export type MetricViewLayoutInput = z.input<typeof metricViewLayoutSchema>;

/** Validate a metric view layout. Never throws: what does not fit is reported with where it is. */
export function parseMetricViewLayout(input: unknown): {
  layout: MetricViewLayout | null;
  problems: LayoutProblem[];
} {
  const result = metricViewLayoutSchema.safeParse(input);
  if (result.success) return { layout: result.data, problems: [] };
  return {
    layout: null,
    problems: result.error.issues.map((i) => ({ at: i.path.join(".") || "layout", message: i.message })),
  };
}

/** Every requirement the layout's measures serve. */
export function measuredRequirements(layout: MetricViewLayout): Set<string> {
  return new Set(layout.measures.flatMap((m) => m.requirements));
}

/** The metric view's file in the analytics repo: `<metric_views>/<name>.yml`. */
export const metricViewPath = (folder: string, viewName: string) => `${folder}/${viewName}.yml`;

const HEADER = (n: string) =>
  [
    `# ${n}: a Unity Catalog metric view, kept by Grain (docs/findings/m3-metric-view-docs.md).`,
    "# Requirement IDs are kept as `[R1]` at the start of a measure's comment.",
  ].join("\n");

const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
const REQUIREMENTS_IN_COMMENT = /^\[((?:R\d+)(?:,\s*R\d+)*)\]\s*/;

/** The Databricks metric view YAML for a layout: the file the analytics repo keeps. */
export function metricViewYaml(layout: MetricViewLayout): string {
  const doc: Record<string, unknown> = {
    version: METRIC_VIEW_VERSION,
    comment: layout.description,
    source: layout.source,
  };
  if (layout.filter) doc.filter = layout.filter;
  if (layout.joins.length > 0)
    doc.joins = layout.joins.map((j) => ({ name: j.name, source: j.source, on: j.on }));
  doc.fields = layout.dimensions.map((d) =>
    d.description ? { name: d.name, expr: d.expr, comment: d.description } : { name: d.name, expr: d.expr },
  );
  doc.measures = layout.measures.map((m) => ({
    name: m.name,
    expr: m.expr,
    comment: m.requirements.length > 0 ? `[${m.requirements.join(", ")}] ${m.description}` : m.description,
  }));
  return `${HEADER(layout.name)}\n${stringify(doc, { lineWidth: 0 })}`;
}

/**
 * A layout from a metric view's YAML file, so an existing view can be changed. Requirement IDs come
 * back from the `[R1]` prefix Grain writes; a view Grain did not write has none until the TRD adds
 * them. Never throws.
 */
export function layoutFromMetricView(
  viewName: string,
  yamlText: string,
): { layout: MetricViewLayout | null; problems: LayoutProblem[] } {
  let raw: unknown;
  try {
    raw = parse(yamlText, { maxAliasCount: 10, uniqueKeys: true, customTags: [] });
  } catch (err) {
    return {
      layout: null,
      problems: [{ at: "file", message: `is not valid YAML: ${(err as Error).message.split("\n")[0]}` }],
    };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { layout: null, problems: [{ at: "file", message: "is not a metric view definition" }] };
  const doc = raw as Record<string, unknown>;
  const unknownKeys = Object.keys(doc).filter(
    (k) =>
      !["version", "comment", "source", "filter", "joins", "fields", "dimensions", "measures"].includes(k),
  );
  if (unknownKeys.length > 0)
    return {
      layout: null,
      problems: [{ at: "file", message: `uses ${unknownKeys.join(", ")}, which Grain does not edit yet` }],
    };
  return parseMetricViewLayout({
    name: viewName,
    description: typeof doc.comment === "string" && doc.comment ? doc.comment : viewName,
    source: doc.source,
    ...(doc.filter === undefined ? {} : { filter: doc.filter }),
    joins: list(doc.joins).map((j) => ({ name: j.name, source: j.source, on: j.on })),
    dimensions: list(doc.fields ?? doc.dimensions).map((d) => ({
      name: d.name,
      expr: d.expr,
      description: typeof d.comment === "string" ? d.comment : "",
    })),
    measures: list(doc.measures).map((m) => {
      const comment = typeof m.comment === "string" ? m.comment : "";
      const ids = REQUIREMENTS_IN_COMMENT.exec(comment);
      return {
        name: m.name,
        expr: m.expr,
        description: (ids ? comment.slice(ids[0].length) : comment) || String(m.name),
        requirements: ids ? ids[1]!.split(/,\s*/) : [],
      };
    }),
  });
}

const SCHEMA_PART = /^[A-Za-z0-9_]+$/;

/**
 * The statement that creates or replaces a metric view in a schema from its layout: Databricks'
 * `CREATE OR REPLACE VIEW ... WITH METRICS LANGUAGE YAML AS $$ ... $$` with the file the repo keeps.
 * Names are checked before they reach SQL, and YAML holding `$$` (possible only in a description) is
 * refused, because it would end the statement's body.
 */
export function createMetricViewStatement(
  target: { catalog: string; schema: string },
  layout: MetricViewLayout,
): string {
  for (const part of [target.catalog, target.schema]) {
    if (!SCHEMA_PART.test(part))
      throw new Error(`"${part}" is not a catalog or schema name Grain writes into SQL.`);
  }
  const yaml = metricViewYaml(layout);
  if (yaml.includes("$$"))
    throw new Error(`The metric view ${layout.name} has $$ in its YAML; remove it from its descriptions.`);
  return `CREATE OR REPLACE VIEW \`${target.catalog}\`.\`${target.schema}\`.\`${layout.name}\`\nWITH METRICS\nLANGUAGE YAML\nAS $$\n${yaml.trimEnd()}\n$$`;
}

const q = (n: string) => `\`${n}\``;

/** A value as a number, or NULL when it is not one. */
const asNumber = (x: string) => `TRY_CAST(${x} AS DOUBLE)`;
/** SQL that is true when two values differ: not null-safe equal, and not within a millionth as numbers. */
const differs = (a: string, b: string) =>
  `(NOT (${a} <=> ${b}) AND NOT COALESCE(ABS(${asNumber(a)} - ${asNumber(b)}) <= 1e-6 * GREATEST(ABS(${asNumber(b)}), 1), FALSE))`;

/** A measure built from other measures with MEASURE(); it has no plain SQL of its own to compare with. */
export const composedMeasure = (expr: string) => /\bMEASURE\s*\(/i.test(expr);

/**
 * The statement that tests one measure of a metric view built in `target` (M3). It returns one row:
 * `grain_total`, the measure over every row, which must not be NULL ("each measure returns a
 * value"); and, grouped by the layout's `compare_by` dimensions (or not grouped when it has none),
 * `grain_groups` and `grain_mismatches`, the groups where the view's value differs from the same
 * expressions computed in plain SQL over the source and its joins. Numbers agree within a millionth
 * of their size, so floating-point sums do not fail. A composed measure only gets the first check.
 */
export function metricViewTestStatement(
  target: { catalog: string; schema: string },
  layout: MetricViewLayout,
  measureName: string,
): string {
  for (const part of [target.catalog, target.schema]) {
    if (!SCHEMA_PART.test(part))
      throw new Error(`"${part}" is not a catalog or schema name Grain writes into SQL.`);
  }
  const measure = layout.measures.find((m) => m.name === measureName);
  if (!measure) throw new Error(`${layout.name} has no measure ${measureName}.`);
  const view = `${q(target.catalog)}.${q(target.schema)}.${q(layout.name)}`;
  const total = `(SELECT MEASURE(${q(measure.name)}) FROM ${view})`;
  if (composedMeasure(measure.expr))
    return `SELECT ${total} AS grain_total, CAST(NULL AS BIGINT) AS grain_groups, CAST(NULL AS BIGINT) AS grain_mismatches`;
  const dims = layout.compare_by.map((dim) => layout.dimensions.find((d) => d.name === dim)!);
  const viewSide = [...dims.map((d) => q(d.name)), `MEASURE(${q(measure.name)}) AS grain_value`].join(", ");
  const plainSide = [
    ...dims.map((d) => `(${d.expr}) AS ${q(d.name)}`),
    `(${measure.expr}) AS grain_value`,
  ].join(", ");
  const joins = layout.joins.map((j) => `\n    LEFT JOIN ${j.source} AS ${q(j.name)} ON (${j.on})`).join("");
  const where = layout.filter ? `\n    WHERE (${layout.filter})` : "";
  const group = dims.length > 0 ? " GROUP BY ALL" : "";
  const on = dims.length > 0 ? dims.map((d) => `v.${q(d.name)} <=> p.${q(d.name)}`).join(" AND ") : "TRUE";
  return [
    "WITH",
    `  v AS (SELECT ${viewSide} FROM ${view}${group}),`,
    `  p AS (SELECT ${plainSide}\n    FROM ${layout.source} AS source${joins}${where}${group})`,
    `SELECT ${total} AS grain_total, COUNT(*) AS grain_groups, COUNT_IF(${differs("v.grain_value", "p.grain_value")}) AS grain_mismatches`,
    `FROM v FULL OUTER JOIN p ON ${on}`,
  ].join("\n");
}

/** Read the row metricViewTestStatement returns: whether the measure passed, and why not. */
export function readMetricViewTest(
  layout: MetricViewLayout,
  measureName: string,
  row: (string | null)[] | undefined,
): { passed: boolean; detail: string } {
  const [totalValue, groups, mismatches] = row ?? [];
  if (totalValue === null || totalValue === undefined)
    return { passed: false, detail: `${measureName} returns no value over the whole view (NULL).` };
  if (groups === null || groups === undefined)
    return {
      passed: true,
      detail: `${measureName} returns ${totalValue}; it is built from other measures, so it is checked through them.`,
    };
  const by = layout.compare_by.length > 0 ? `by ${layout.compare_by.join(", ")}` : "in total";
  const n = Number(mismatches ?? 0);
  return n === 0
    ? {
        passed: true,
        detail: `${measureName} returns ${totalValue} and matches plain SQL over the source ${by} (${groups} groups).`,
      }
    : {
        passed: false,
        detail: `${measureName} differs from plain SQL over the source ${by} in ${n} of ${groups} groups.`,
      };
}

/** One group of a measure's comparison: its dimension values and the two sides' values. */
export interface MeasureDiffRow {
  dims: Record<string, string | null>;
  base: string | null;
  issue: string | null;
  changed: boolean;
}

/**
 * How one measure differs between main's version of a metric view and the issue's (M3 diff).
 * `compared`: both have it. `new`: only the issue's has it. `removed`: only main's. `failed`: the
 * comparison could not run.
 */
export interface MeasureDiff {
  measure: string;
  status: "compared" | "new" | "removed" | "failed";
  groups: number | null;
  changed: number | null;
  baseTotal: string | null;
  issueTotal: string | null;
  /** Up to 50 groups, changed ones first. */
  rows: MeasureDiffRow[];
  detail?: string;
}

/** A metric view's comparison with main's version, measure by measure, grouped by `compareBy`. */
export interface MetricViewDiff {
  asset: { kind: "metric_view"; name: string; path: string };
  status: "compared" | "new" | "failed";
  compareBy: string[];
  measures: MeasureDiff[];
  detail?: string;
}

/** The most groups a measure's comparison brings back. */
export const MEASURE_DIFF_ROWS = 50;

/**
 * The statement that compares one measure between main's metric view (built in `base`) and the
 * issue's (in `issue`), grouped by `compareBy`, which must be dimensions of both. Each row is a
 * group, changed groups first, with the number of groups, the number changed and both totals.
 */
export function measureDiffStatement(
  base: { catalog: string; schema: string },
  issue: { catalog: string; schema: string },
  viewName: string,
  measureName: string,
  compareBy: string[],
): string {
  for (const part of [base.catalog, base.schema, issue.catalog, issue.schema]) {
    if (!SCHEMA_PART.test(part))
      throw new Error(`"${part}" is not a catalog or schema name Grain writes into SQL.`);
  }
  for (const n of [viewName, measureName, ...compareBy]) {
    if (!SQL_NAME.test(n)) throw new Error(`"${n}" is not a name Grain writes into SQL.`);
  }
  const view = (t: { catalog: string; schema: string }) => `${q(t.catalog)}.${q(t.schema)}.${q(viewName)}`;
  const side = (t: { catalog: string; schema: string }) =>
    `SELECT ${[...compareBy.map(q), `MEASURE(${q(measureName)}) AS grain_value`].join(", ")} FROM ${view(t)}${compareBy.length > 0 ? " GROUP BY ALL" : ""}`;
  const on = compareBy.length > 0 ? compareBy.map((d) => `b.${q(d)} <=> i.${q(d)}`).join(" AND ") : "TRUE";
  const dims = compareBy.map((d) => `COALESCE(i.${q(d)}, b.${q(d)}) AS ${q(d)}`);
  const cols = [
    ...dims,
    "b.grain_value AS grain_base",
    "i.grain_value AS grain_issue",
    `${differs("b.grain_value", "i.grain_value")} AS grain_changed`,
  ].join(", ");
  const total = (t: { catalog: string; schema: string }) =>
    `(SELECT MEASURE(${q(measureName)}) FROM ${view(t)})`;
  return [
    "WITH",
    `  b AS (${side(base)}),`,
    `  i AS (${side(issue)}),`,
    `  j AS (SELECT ${cols} FROM b FULL OUTER JOIN i ON ${on})`,
    `SELECT j.*, COUNT(*) OVER () AS grain_groups, COUNT_IF(grain_changed) OVER () AS grain_changed_groups, ${total(base)} AS grain_base_total, ${total(issue)} AS grain_issue_total`,
    `FROM j ORDER BY grain_changed DESC${compareBy.map((d) => `, ${q(d)}`).join("")}`,
    `LIMIT ${MEASURE_DIFF_ROWS}`,
  ].join("\n");
}

/** Read the rows measureDiffStatement returns, by column name. */
export function readMeasureDiff(
  measureName: string,
  compareBy: string[],
  result: { columns: string[]; rows: (string | null)[][] },
): MeasureDiff {
  const at = (row: (string | null)[], col: string) => row[result.columns.indexOf(col)] ?? null;
  const first = result.rows[0];
  return {
    measure: measureName,
    status: "compared",
    groups: first ? Number(at(first, "grain_groups")) : 0,
    changed: first ? Number(at(first, "grain_changed_groups")) : 0,
    baseTotal: first ? at(first, "grain_base_total") : null,
    issueTotal: first ? at(first, "grain_issue_total") : null,
    rows: result.rows.map((row) => ({
      dims: Object.fromEntries(compareBy.map((d) => [d, at(row, d)])),
      base: at(row, "grain_base"),
      issue: at(row, "grain_issue"),
      changed: at(row, "grain_changed") === "true",
    })),
  };
}

/** One line for a metric view's comparison, for the run's summary and the issue's activity. */
export function describeMetricViewDiff(d: MetricViewDiff): string {
  if (d.status === "new") return `${d.asset.name} is new: main has no such metric view.`;
  if (d.status === "failed") return `${d.asset.name} could not be compared: ${d.detail ?? "no reason given"}`;
  const by = d.compareBy.length > 0 ? `by ${d.compareBy.join(", ")}` : "in total";
  const changed = d.measures.filter((m) => m.status === "compared" && (m.changed ?? 0) > 0);
  const added = d.measures.filter((m) => m.status === "new").map((m) => m.measure);
  const removed = d.measures.filter((m) => m.status === "removed").map((m) => m.measure);
  const failed = d.measures.filter((m) => m.status === "failed").map((m) => m.measure);
  const parts = [
    changed.length === 0
      ? `no measure changed ${by}`
      : `${changed.map((m) => `${m.measure} changed in ${m.changed} of ${m.groups} groups`).join(", ")} (${by})`,
    ...(added.length > 0 ? [`new: ${added.join(", ")}`] : []),
    ...(removed.length > 0 ? [`removed: ${removed.join(", ")}`] : []),
    ...(failed.length > 0 ? [`not compared: ${failed.join(", ")}`] : []),
  ];
  return `${d.asset.name}: ${parts.join("; ")}.`;
}

const asMeasureNumber = (v: string | null) =>
  v === null || v.trim() === "" || Number.isNaN(Number(v)) ? null : Number(v);
const fourFigures = (x: number) =>
  Math.abs(x) >= 1000 || Number.isInteger(x)
    ? x.toLocaleString("en-US", { maximumFractionDigits: 2 })
    : Number(x.toPrecision(4)).toLocaleString("en-US", { maximumFractionDigits: 20 });

/**
 * A measure's value for people: whole numbers and large ones as usual, anything else to four
 * significant figures, so a rate that moves in its third decimal still shows the move.
 */
export function formatMeasure(v: string | null): string {
  const x = asMeasureNumber(v);
  return x === null ? (v ?? "—") : fourFigures(x);
}

/** How a measure moved from main to the issue: "none", or the signed difference. */
export function measureChange(base: string | null, issue: string | null): string {
  const a = asMeasureNumber(base);
  const b = asMeasureNumber(issue);
  if (a === null || b === null) return base === issue ? "none" : "changed";
  const d = b - a;
  // Two sums of the same doubles can differ in their last bits; that is not a change.
  if (Math.abs(d) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b), 1)) return "none";
  return `${d > 0 ? "+" : "−"}${fourFigures(Math.abs(d))}`;
}

/** A dimension value for people: a timestamp at midnight UTC, as DATE_TRUNC gives, is shown as its date. */
export const formatDimension = (v: string | null) =>
  v === null ? "NULL" : /^\d{4}-\d{2}-\d{2}T00:00:00(?:\.0+)?Z$/.test(v) ? v.slice(0, 10) : v;
