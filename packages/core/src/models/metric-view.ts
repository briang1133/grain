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
