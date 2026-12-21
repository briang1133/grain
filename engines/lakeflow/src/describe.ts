// describe: what a model is, read from its pipeline SQL in the repo (issue #25). It reads the
// header and column list scaffold writes, and finds what the query reads; it does not run SQL.
import type { AssetDescription, AssetRef, EngineContext } from "@grain/core";
import { SQL_NAME } from "@grain/core";
import { QUERY_END, QUERY_START } from "./scaffold.ts";

const CREATE =
  /CREATE\s+(?:OR\s+REFRESH\s+)?(?:PRIVATE\s+)?(?:MATERIALIZED\s+VIEW|STREAMING\s+TABLE|LIVE\s+TABLE)\s+([A-Za-z0-9_.`]+)/i;

/**
 * The SQL with comments removed and string literals emptied, so names inside them are not mistaken
 * for tables. Scans in order, because a quote can sit in a comment and `--` in a string.
 */
export function code(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    if (c === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
    } else if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 2;
      out += " ";
    } else if (c === "'" || c === '"') {
      i++;
      while (i < sql.length && sql[i] !== c) i += sql[i] === "\\" ? 2 : 1;
      i++;
      out += "''";
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

export interface ParsedModel {
  name: string;
  description: string;
  keys: string[];
  columns: { name: string; type: string; description: string }[];
  /** Tables and models the query reads, lowercased, without CTE names. */
  reads: string[];
}

function unquote(s: string) {
  return s.replace(/\\'/g, "'").replace(/\\\\/g, "\\");
}

export function parseModel(sql: string): ParsedModel | null {
  const create = CREATE.exec(code(sql));
  if (!create) return null;
  const name = create[1]!.replace(/`/g, "").split(".").at(-1)!.toLowerCase();
  const description = /^--\s*[a-z0-9_]+:\s*(.+)$/m.exec(sql)?.[1]?.trim() ?? "";
  const keys = (/^--\s*grain:keys\s+(.+)$/m.exec(sql)?.[1] ?? "")
    .split(",")
    .map((k) => k.trim())
    .filter((k) => SQL_NAME.test(k));

  // Columns: `name TYPE COMMENT '...'` lines in the column list.
  const columns: ParsedModel["columns"] = [];
  const COLUMN =
    /^\s*([a-z][a-z0-9_]*)\s+([A-Z_]+(?:\(\s*\d+\s*,\s*\d+\s*\))?)(?:\s+NOT\s+NULL)?(?:\s+COMMENT\s+'((?:\\.|[^'\\])*)')?\s*,?\s*$/;
  const start = sql.search(CREATE);
  // The query starts at the AS followed by SELECT, WITH, a parenthesis or the query marker.
  const asMatch = /\bAS\s+(?=SELECT\b|WITH\b|\(|-- grain:query:start)/i.exec(sql.slice(start));
  const asAt = asMatch ? start + asMatch.index : -1;
  for (const line of sql
    .slice(start, asAt === -1 ? undefined : asAt)
    .split("\n")
    .slice(1)) {
    const m = COLUMN.exec(line);
    if (m && !/^(COMMENT|TBLPROPERTIES|CONSTRAINT|AS)$/i.test(m[1]!)) {
      columns.push({ name: m[1]!, type: m[2]!.replace(/\s+/g, ""), description: unquote(m[3] ?? "") });
    }
  }

  // What the query reads: the marked query if there is one, else everything after AS.
  const qs = sql.indexOf(QUERY_START);
  const qe = sql.indexOf(QUERY_END);
  const query = code(qs !== -1 && qe > qs ? sql.slice(qs, qe) : asAt === -1 ? "" : sql.slice(asAt));
  const ctes = new Set(
    [...query.matchAll(/(?:\bWITH|,)\s*([A-Za-z_][A-Za-z0-9_]*)\s+AS\s*\(/gi)].map((m) =>
      m[1]!.toLowerCase(),
    ),
  );
  const reads = [
    ...new Set(
      [...query.matchAll(/\b(?:FROM|JOIN)\s+([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*){0,2})/gi)]
        .map((m) => m[1]!.toLowerCase())
        .filter((t) => !ctes.has(t)),
    ),
  ].toSorted();
  return { name, description, keys, columns, reads };
}

const modelRef = (pipelines: string, name: string): AssetRef => ({
  kind: "model",
  name,
  path: `${pipelines}/${name}.sql`,
});

export async function describeModel(ctx: EngineContext, asset: AssetRef): Promise<AssetDescription> {
  const sql = await ctx.files.readFile(asset.path);
  if (sql === null) throw new Error(`${asset.path} is not in the analytics repo.`);
  const model = parseModel(sql);
  if (!model) throw new Error(`${asset.path} does not create a materialized view or streaming table.`);

  // Other models in the pipelines folder, to tell repo models from outside tables.
  const others = new Map<string, ParsedModel>();
  for (const path of await ctx.files.listFiles(ctx.paths.pipelines)) {
    if (!path.endsWith(".sql") || path === asset.path) continue;
    const text = await ctx.files.readFile(path);
    const parsed = text === null ? null : parseModel(text);
    if (parsed) others.set(parsed.name, parsed);
  }
  const upstream = model.reads.map((t) => (others.has(t) ? modelRef(ctx.paths.pipelines, t) : t));
  const downstream = [...others.values()]
    .filter((o) => o.reads.includes(model.name))
    .map((o) => modelRef(ctx.paths.pipelines, o.name));
  return {
    asset,
    description: model.description,
    columns: model.columns,
    keys: model.keys,
    upstream,
    downstream,
  };
}

/** Every model in the pipelines folder and what it reads (M5 risk scoring). */
export async function modelLineage(ctx: EngineContext): Promise<{ asset: AssetRef; reads: string[] }[]> {
  const found: { asset: AssetRef; reads: string[] }[] = [];
  for (const path of await ctx.files.listFiles(ctx.paths.pipelines)) {
    if (!path.endsWith(".sql")) continue;
    const text = await ctx.files.readFile(path);
    const parsed = text === null ? null : parseModel(text);
    if (parsed) found.push({ asset: { kind: "model", name: parsed.name, path }, reads: parsed.reads });
  }
  return found;
}
