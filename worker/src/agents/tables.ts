// Tables a request names, with their real columns from Unity Catalog (issue #26). Agents draft
// from facts, not guesses: a table is named either in full (catalog.schema.table) or by its bare
// name when it is in prod's schema. Comments come from the warehouse, so they are data too.
import type { GrainConfig } from "@grain/core";
import type { TableFacts } from "@grain/core/documents";
import type { Workspace } from "../workspace.ts";

const MAX_TABLES = 8;
const MAX_COLUMNS = 80;
const QUALIFIED = /\b([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\b/gi;

interface TableInfo {
  full_name?: string;
  comment?: string;
  columns?: { name: string; type_text?: string; comment?: string }[];
}

const clip = (text: string | undefined, max: number) =>
  (text ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export async function namedTables(
  workspace: Workspace,
  config: GrainConfig,
  texts: string[],
): Promise<TableFacts[]> {
  const text = texts.join("\n");
  const names = new Set<string>();
  for (const m of text.matchAll(QUALIFIED)) names.add(`${m[1]}.${m[2]}.${m[3]}`.toLowerCase());

  const prod = config.analytical.environments.prod;
  if (prod.schema) {
    const { tables = [] } = await workspace
      .call<{
        tables?: { name: string }[];
      }>(
        "GET",
        `/api/2.1/unity-catalog/tables?catalog_name=${prod.catalog}&schema_name=${prod.schema}&max_results=500&omit_columns=true`,
      )
      .catch(() => ({ tables: [] }));
    const words = new Set(text.toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? []);
    for (const t of tables)
      if (words.has(t.name.toLowerCase()))
        names.add(`${prod.catalog}.${prod.schema}.${t.name}`.toLowerCase());
  }

  const facts: TableFacts[] = [];
  for (const name of [...names].slice(0, MAX_TABLES)) {
    try {
      const t = await workspace.call<TableInfo>("GET", `/api/2.1/unity-catalog/tables/${name}`);
      facts.push({
        name: t.full_name ?? name,
        comment: clip(t.comment, 300),
        columns: (t.columns ?? [])
          .slice(0, MAX_COLUMNS)
          .map((c) => ({ name: c.name, type: c.type_text ?? "", comment: clip(c.comment, 200) })),
      });
    } catch {
      // A name that is not a table, or one the agents may not read, is simply not described.
    }
  }
  return facts;
}

/** At most this many distinct values for a column to be listed. */
export const MAX_VALUES = 20;
const MAX_VALUE_LENGTH = 60;
const MAX_TEXT_COLUMNS = 25;
/** Columns that may hold personal details are never read, however few their values. */
const PERSONAL =
  /name|email|phone|address|street|zip|postal|birth|dob|ssn|social|member_id|subscriber|patient_id|first|last/i;

const quote = (name: string) => `\`${name.replace(/`/g, "``")}\``;
const tableRef = (full: string) => full.split(".").map(quote).join(".");

export interface Warehouse {
  /** Runs one read-only statement; returns its rows as strings. */
  query(sql: string): Promise<(string | null)[][]>;
}

/**
 * Add the values of the tables' low-cardinality text columns (decision 49): one query per table
 * counts each text column's distinct values, a second reads the values of those with few. Values
 * are data like every other part of the prompt. A table whose values cannot be read keeps none.
 */
export async function addColumnValues(warehouse: Warehouse, tables: TableFacts[]): Promise<number> {
  let listed = 0;
  for (const table of tables) {
    const text = table.columns
      .filter((c) => c.type.toLowerCase() === "string" && !PERSONAL.test(c.name))
      .slice(0, MAX_TEXT_COLUMNS);
    if (text.length === 0) continue;
    try {
      const [counts] = await warehouse.query(
        `SELECT ${text.map((c) => `approx_count_distinct(${quote(c.name)})`).join(", ")} FROM ${tableRef(table.name)}`,
      );
      const few = text.filter((_, i) => Number(counts?.[i] ?? Infinity) <= MAX_VALUES);
      if (few.length === 0) continue;
      const rows = await warehouse.query(
        few
          .map(
            (c, i) =>
              `SELECT ${i} AS col, CAST(${quote(c.name)} AS STRING) AS value FROM ${tableRef(table.name)} WHERE ${quote(c.name)} IS NOT NULL GROUP BY ${quote(c.name)}`,
          )
          .join(" UNION ALL "),
      );
      few.forEach((c, i) => {
        const values = rows
          .filter((r) => Number(r[0]) === i && r[1] !== null)
          .map((r) => r[1]!.slice(0, MAX_VALUE_LENGTH));
        // approx_count_distinct can undercount a little; list only what really is few.
        if (values.length > 0 && values.length <= MAX_VALUES) {
          c.values = values.toSorted();
          listed++;
        }
      });
    } catch {
      // Values help but are not needed: draft without them.
    }
  }
  return listed;
}
