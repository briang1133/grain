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
