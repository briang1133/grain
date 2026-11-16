// The model layout (issue #25; edited in the TRD by the "Model layout in the TRD" task). It says
// what a model is, without saying how an engine builds it: the engine's scaffold turns it into
// source files. It comes from a TRD in the analytics repo, so it is data: validated strictly,
// and every name in it is checked before it reaches SQL.
import { z } from "zod";
import { REQUIREMENT_ID } from "../documents/prd.ts";

/** A model or column name as Grain writes it into SQL: lowercase, digits and underscores. */
export const SQL_NAME = /^[a-z][a-z0-9_]{0,254}$/;
/** A table a model reads: `catalog.schema.table`, or another model's bare name. */
export const SOURCE_NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){0,2}$/;
/** Column types Grain accepts: Databricks SQL type names, optionally with precision, such as DECIMAL(18,2). */
export const COLUMN_TYPE =
  /^(STRING|BOOLEAN|TINYINT|SMALLINT|INT|BIGINT|FLOAT|DOUBLE|DATE|TIMESTAMP|TIMESTAMP_NTZ|BINARY|DECIMAL\(\d{1,2},\s?\d{1,2}\))$/;

const name = z
  .string()
  .regex(SQL_NAME, "must be lowercase letters, digits and underscores, starting with a letter");
const requirement = z.string().regex(REQUIREMENT_ID, "must be a requirement ID such as R1");
const prose = (max: number) => z.string().max(max);

export const COLUMN_TESTS = ["not_null", "unique", "accepted_values", "range", "relationship"] as const;

const columnTest = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("not_null"), requirement }),
  z.strictObject({ type: z.literal("unique"), requirement }),
  z.strictObject({
    type: z.literal("accepted_values"),
    requirement,
    values: z.array(z.string().max(200)).min(1).max(100),
  }),
  z.strictObject({
    type: z.literal("range"),
    requirement,
    min: z.number().optional(),
    max: z.number().optional(),
  }),
  z.strictObject({
    type: z.literal("relationship"),
    requirement,
    /** The table or model, and its column, every non-null value must exist in. */
    to: z.string().regex(SOURCE_NAME, "must be a table name"),
    column: name,
  }),
]);

export const modelLayoutSchema = z
  .strictObject({
    name,
    description: prose(2000).min(1),
    layer: z.enum(["staging", "intermediate", "mart"]),
    materialization: z.enum(["materialized_view", "streaming_table"]).default("materialized_view"),
    /** One row per what, in words: "one row per payer and adjudication month". */
    grain: prose(300).min(1),
    schedule: prose(200).default(""),
    owner: prose(320).default(""),
    sensitivity: z.enum(["public", "internal", "confidential", "restricted"]).default("internal"),
    tags: z
      .array(z.string().regex(/^[a-z0-9_-]{1,50}$/))
      .max(20)
      .default([]),
    /** Tables and models it reads. */
    sources: z.array(z.string().regex(SOURCE_NAME, "must be a table name")).min(1).max(50),
    keys: z.strictObject({
      /** Columns that together identify a row; Grain tests they are unique and not null. */
      primary: z.array(name).min(1).max(10),
      /** The requirement the grain proves, usually the "one row per" requirement. */
      requirement,
    }),
    columns: z
      .array(
        z.strictObject({
          name,
          type: z
            .string()
            .regex(COLUMN_TYPE, "must be a Databricks SQL type such as STRING, BIGINT or DECIMAL(18,2)"),
          description: prose(1000).min(1),
          /** How it is computed, in words or SQL. The build agent writes the query from it. */
          definition: prose(2000).default(""),
          requirements: z.array(requirement).max(20).default([]),
          tests: z.array(columnTest).max(20).default([]),
        }),
      )
      .min(1)
      .max(500),
    /** Tests on the whole model: a query that returns the rows that break it. */
    tests: z
      .array(
        z.strictObject({
          name,
          requirement,
          description: prose(500).min(1),
          /** Optional at layout time; the build agent writes it when empty. */
          sql: prose(20_000).default(""),
        }),
      )
      .max(100)
      .default([]),
  })
  .superRefine((layout, ctx) => {
    const columns = new Set<string>();
    layout.columns.forEach((c, i) => {
      if (columns.has(c.name))
        ctx.addIssue({ code: "custom", path: ["columns", i, "name"], message: `"${c.name}" appears twice` });
      columns.add(c.name);
    });
    layout.keys.primary.forEach((k, i) => {
      if (!columns.has(k))
        ctx.addIssue({ code: "custom", path: ["keys", "primary", i], message: `"${k}" is not a column` });
    });
    const tests = new Set<string>();
    layout.tests.forEach((t, i) => {
      if (tests.has(t.name))
        ctx.addIssue({ code: "custom", path: ["tests", i, "name"], message: `"${t.name}" appears twice` });
      tests.add(t.name);
    });
    if (layout.sources.includes(layout.name)) {
      ctx.addIssue({ code: "custom", path: ["sources"], message: "a model cannot read itself" });
    }
  });

export type ModelLayout = z.output<typeof modelLayoutSchema>;
export type ModelLayoutInput = z.input<typeof modelLayoutSchema>;
export type ColumnTest = ModelLayout["columns"][number]["tests"][number];

export interface LayoutProblem {
  at: string;
  message: string;
}

/** Validate a layout. Never throws: what does not fit is reported with where it is. */
export function parseModelLayout(input: unknown): { layout: ModelLayout | null; problems: LayoutProblem[] } {
  const result = modelLayoutSchema.safeParse(input);
  if (result.success) return { layout: result.data, problems: [] };
  return {
    layout: null,
    problems: result.error.issues.map((i) => ({ at: i.path.join(".") || "layout", message: i.message })),
  };
}

/** Every requirement the layout's tests prove. Criterion 3 needs each requirement to have one. */
export function testedRequirements(layout: ModelLayout): Set<string> {
  return new Set([
    layout.keys.requirement,
    ...layout.columns.flatMap((c) => c.tests.map((t) => t.requirement)),
    ...layout.tests.map((t) => t.requirement),
  ]);
}
