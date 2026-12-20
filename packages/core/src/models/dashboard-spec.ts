// The dashboard spec in a TRD (M4 task 2, decision 80). It says what should change in one
// dashboard file: the datasets and widgets to add, change or remove, each widget with the
// requirements it serves. It lists only what changes, so a change to a large dashboard stays short;
// a new dashboard lists everything as added. The dashboard agent edits the `.lvdash.json` file
// from it, and `unmetSpec` checks the built file's change list against it. It comes from a TRD, so
// it is data: validated strictly.
import { z } from "zod";
import { REQUIREMENT_ID } from "../documents/prd.ts";
import { qualifiedNames, WIDGET_KINDS, type DashboardChange } from "./dashboard.ts";
import { SQL_NAME, type LayoutProblem } from "./layout.ts";

const CHANGES = ["add", "change", "remove"] as const;
const change = z.enum(CHANGES).default("add");
const prose = (max: number) => z.string().max(max);
const requirement = z.string().regex(REQUIREMENT_ID, "must be a requirement ID such as R1");
/** Dataset names in existing files are free-form ids such as `claims01` or `c3368bfd`. */
const datasetName = z.string().regex(/^[A-Za-z0-9_]{1,100}$/, "must be letters, digits and underscores");
const fieldName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,254}$/, "must be a column, dimension or measure name");
const widgetType = z
  .string()
  .refine((t) => t in WIDGET_KINDS, `must be one of ${Object.keys(WIDGET_KINDS).join(", ")}`);

export const dashboardSpecSchema = z
  .strictObject({
    /** The file's name without `.lvdash.json`, such as `claim_rejection_performance`. */
    name: z
      .string()
      .regex(SQL_NAME, "must be lowercase letters, digits and underscores, starting with a letter"),
    title: prose(200).min(1),
    description: prose(2000).default(""),
    datasets: z
      .array(
        z.strictObject({
          name: datasetName,
          change,
          label: prose(200).default(""),
          /** The metric view the dataset reads, by name only: the environment picks the schema. */
          metric_view: z
            .string()
            .regex(SQL_NAME, "must be a metric view name without catalog or schema")
            .optional(),
          /** A SQL query, naming tables without catalog or schema. */
          sql: z.string().min(1).max(20000).optional(),
          description: prose(1000).default(""),
        }),
      )
      .max(30)
      .default([]),
    widgets: z
      .array(
        z.strictObject({
          page: prose(200).min(1),
          title: prose(200).min(1),
          change,
          type: widgetType,
          dataset: datasetName,
          /** The columns, dimensions or measures it shows, or filters on. */
          fields: z.array(fieldName).max(20).default([]),
          description: prose(1000).default(""),
          requirements: z.array(requirement).max(20).default([]),
        }),
      )
      .max(100)
      .default([]),
  })
  .superRefine((spec, ctx) => {
    if (spec.datasets.length === 0 && spec.widgets.length === 0)
      ctx.addIssue({ code: "custom", path: ["widgets"], message: "the spec changes nothing" });
    const names = new Set<string>();
    spec.datasets.forEach((d, i) => {
      if (names.has(d.name))
        ctx.addIssue({
          code: "custom",
          path: ["datasets", i, "name"],
          message: `"${d.name}" is listed twice`,
        });
      names.add(d.name);
      const sources = [d.metric_view, d.sql].filter((s) => s !== undefined).length;
      if (d.change === "add" && sources !== 1)
        ctx.addIssue({
          code: "custom",
          path: ["datasets", i],
          message: "a new dataset needs either metric_view or sql",
        });
      if (sources > 1)
        ctx.addIssue({ code: "custom", path: ["datasets", i], message: "give metric_view or sql, not both" });
      if (d.change === "remove" && sources > 0)
        ctx.addIssue({ code: "custom", path: ["datasets", i], message: "a removed dataset needs no query" });
      for (const q of qualifiedNames(d.sql ?? ""))
        ctx.addIssue({
          code: "custom",
          path: ["datasets", i, "sql"],
          message: `reads ${q}; name the table without catalog or schema`,
        });
    });
    const removed = new Set(spec.datasets.filter((d) => d.change === "remove").map((d) => d.name));
    const titles = new Set<string>();
    spec.widgets.forEach((w, i) => {
      const key = `${w.page}\u0000${w.title}`.toLowerCase();
      if (titles.has(key))
        ctx.addIssue({
          code: "custom",
          path: ["widgets", i, "title"],
          message: `"${w.title}" is listed twice on page "${w.page}"`,
        });
      titles.add(key);
      if (w.change !== "remove" && removed.has(w.dataset))
        ctx.addIssue({
          code: "custom",
          path: ["widgets", i, "dataset"],
          message: `reads ${w.dataset}, which the spec removes`,
        });
      if (w.change === "add" && w.type !== "text" && w.fields.length === 0)
        ctx.addIssue({
          code: "custom",
          path: ["widgets", i, "fields"],
          message: "a new widget needs its fields",
        });
    });
  });

export type DashboardSpec = z.output<typeof dashboardSpecSchema>;
export type DashboardSpecInput = z.input<typeof dashboardSpecSchema>;

/** Validate a dashboard spec. Never throws: what does not fit is reported with where it is. */
export function parseDashboardSpec(input: unknown): {
  spec: DashboardSpec | null;
  problems: LayoutProblem[];
} {
  const result = dashboardSpecSchema.safeParse(input);
  if (result.success) return { spec: result.data, problems: [] };
  return {
    spec: null,
    problems: result.error.issues.map((i) => ({ at: i.path.join(".") || "spec", message: i.message })),
  };
}

/** Every requirement the spec's widgets serve. */
export function specRequirements(spec: DashboardSpec): Set<string> {
  return new Set(spec.widgets.flatMap((w) => w.requirements));
}

const PAST = { add: "added", change: "changed", remove: "removed" } as const;
const norm = (s: string) => s.trim().toLowerCase();

/**
 * What the spec asks for that the built file's change list does not show: each widget and dataset
 * the spec adds, changes or removes must appear in `dashboardChanges` with that change. Widgets are
 * matched by title, datasets by name or label. This is how the test agent shows that the file does
 * what the TRD says (M4 criterion 3: the change list names the new filter).
 */
export function unmetSpec(spec: DashboardSpec, changes: DashboardChange[]): string[] {
  const missing: string[] = [];
  for (const w of spec.widgets) {
    const found = changes.some(
      (c) =>
        c.what !== "dataset" &&
        c.what !== "page" &&
        c.change === PAST[w.change] &&
        norm(c.name) === norm(w.title),
    );
    if (!found)
      missing.push(
        `The ${WIDGET_KINDS[w.type] ?? w.type} “${w.title}” on page “${w.page}” is not ${PAST[w.change]}.`,
      );
  }
  for (const d of spec.datasets) {
    const names = [d.name, d.label].filter(Boolean).map(norm);
    const found = changes.some(
      (c) =>
        c.what === "dataset" &&
        c.change === PAST[d.change] &&
        (names.includes(norm(c.name)) || names.includes(norm(c.key))),
    );
    // A dataset change the change list cannot see, such as a new description, is not an error.
    if (!found && d.change !== "change")
      missing.push(`The dataset ${d.label || d.name} is not ${PAST[d.change]}.`);
  }
  return missing;
}
