// What the test agent runs for a dashboard (M4 task 5): each SQL dataset's query, to see that it
// runs, returns rows, and returns the columns its widgets use; and each widget's query, built from
// its fields over its dataset, to see that it runs and returns rows. The statements name tables and
// metric views as the file does, without catalog or schema, so they run in whatever schema the
// statement's default is: the test agent runs them in the issue's dev schema.
import { bareSql, type Dashboard, type DashboardDataset, type DashboardWidget } from "./dashboard.ts";

/** The field every filter widget queries to link filters together; the warehouse has no such column. */
const FILTER_PREDICATE = /`associative_filter_predicate_group`/;

const quote = (name: string) => `\`${name.replaceAll("`", "``")}\``;

/** The query without the semicolon and blank lines that may end it, so it can be a subquery. */
const asSubquery = (sql: string) => sql.trim().replace(/;\s*$/, "");

/**
 * Dashboard parameters (`:name`) the query uses. A test cannot choose their values, so a query with
 * parameters is reported rather than run. `::` casts are not parameters.
 */
export function queryParameters(sql: string): string[] {
  return [...new Set([...bareSql(sql).matchAll(/(?<![:\w]):([A-Za-z_]\w*)/g)].map((m) => m[1]!))];
}

/** One row of the dataset's result, with its columns: whether it runs and what it returns. */
export function datasetTestStatement(ds: DashboardDataset): string {
  if (ds.kind !== "sql") throw new Error(`${ds.label} is a metric view dataset; test its widgets instead`);
  return `SELECT * FROM (\n${asSubquery(ds.sql)}\n) AS grain_dataset LIMIT 1`;
}

/**
 * One widget query as the dashboard would run it, unfiltered: its fields' expressions over the
 * dataset, grouped by every field that is not an aggregate. Null when there is nothing to run (a
 * text box, or only the filter-linking field).
 */
export function widgetTestStatement(d: Dashboard, query: DashboardWidget["queries"][number]): string | null {
  const ds = d.datasets.find((x) => x.name === query.dataset);
  if (!ds) return null;
  const fields = query.expressions
    .map((expression, i) => ({ expression, name: query.fields[i] ?? `field_${i + 1}` }))
    .filter((f) => f.expression.trim() && !FILTER_PREDICATE.test(f.expression));
  if (fields.length === 0) return null;
  const from =
    ds.kind === "sql"
      ? `(\n${asSubquery(ds.sql)}\n) AS grain_dataset`
      : `${quote(ds.source)}${ds.filter ? ` WHERE ${ds.filter}` : ""}`;
  return `SELECT ${fields.map((f) => `${f.expression} AS ${quote(f.name)}`).join(", ")} FROM ${from} GROUP BY ALL LIMIT 1`;
}
