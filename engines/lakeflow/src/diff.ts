// diff: compare the issue's version of each model with main's, built at the same time (decision 56).
//
// Everything runs in the warehouse: one pass per model joins the two tables on the layout's keys
// with null-safe equality and returns counts and totals. Only those, and up to five example keys of
// each kind, leave the warehouse. Keys are checked first: when a key repeats on a side, rows are not
// matched (the join would multiply them) and only totals are given. Nothing is written.
import type {
  ColumnDiff,
  DiffModel,
  DiffResult,
  EngineContext,
  PeriodTotals,
  SchemaTarget,
} from "@grain/core";
import { platform } from "./platform.ts";
import { runStatement, warehouseId, type StatementResult } from "./test-run.ts";

const EXAMPLES = 5;
const MAX_PERIODS = 500;
/** DOUBLE and FLOAT values within this relative difference are equal: summation order is not a change. */
export const FLOAT_TOLERANCE = 1e-9;
const NUMERIC = /^(tinyint|smallint|int|integer|bigint|long|short|byte|float|double|real|decimal)\b/i;
const FLOATING = /^(float|double|real)\b/i;
const DATED = /^(date|timestamp)/i;
const MISSING = /TABLE_OR_VIEW_NOT_FOUND|SCHEMA_NOT_FOUND/;

/** A quoted identifier. Layout names are already restricted; quoting keeps that true for any name. */
export const ident = (name: string) => `\`${name.replace(/`/g, "``")}\``;
export const tableName = (t: SchemaTarget, name: string) =>
  `${ident(t.catalog)}.${ident(t.schema)}.${ident(name)}`;

export interface Shape {
  name: string;
  type: string;
}

/** Whether a column's value is the same on both sides, as SQL over the join's `b` and `i`. */
export function sameValue(column: string, type: string): string {
  const b = `b.${ident(column)}`;
  const i = `i.${ident(column)}`;
  if (!FLOATING.test(type)) return `(${b} <=> ${i})`;
  return `(CASE WHEN ${b} IS NULL AND ${i} IS NULL THEN true WHEN ${b} IS NULL OR ${i} IS NULL THEN false ELSE abs(${b} - ${i}) <= ${FLOAT_TOLERANCE} * greatest(abs(${b}), abs(${i})) END)`;
}

const joinOn = (keys: string[]) => keys.map((k) => `b.${ident(k)} <=> i.${ident(k)}`).join(" AND ");
const sides = (base: string, issue: string) =>
  `WITH b AS (SELECT *, true AS grain__in FROM ${base}), i AS (SELECT *, true AS grain__in FROM ${issue})`;

/** Row counts and how many keys repeat on each side. */
export function keyCheckSql(base: string, issue: string, keys: string[]): string {
  const k = keys.map(ident).join(", ");
  return [
    "SELECT",
    `  (SELECT COUNT(*) FROM ${base}) AS base_rows,`,
    `  (SELECT COUNT(*) FROM ${issue}) AS issue_rows,`,
    `  (SELECT COUNT(*) FROM (SELECT 1 FROM ${base} GROUP BY ${k} HAVING COUNT(*) > 1)) AS base_duplicates,`,
    `  (SELECT COUNT(*) FROM (SELECT 1 FROM ${issue} GROUP BY ${k} HAVING COUNT(*) > 1)) AS issue_duplicates`,
  ].join("\n");
}

/**
 * The one pass: rows added, removed, changed and unchanged; for each compared column, how many matched
 * rows differ; and each numeric column's total on each side. Columns are named by position (c_0, b_0,
 * i_0) so no column name from a model reaches the result's names.
 */
export function comparePassSql(
  base: string,
  issue: string,
  keys: string[],
  compared: Shape[],
  baseNumeric: string[],
  issueNumeric: string[],
): string {
  const both = "b.grain__in AND i.grain__in";
  const same = compared.length > 0 ? compared.map((c) => sameValue(c.name, c.type)).join(" AND ") : "true";
  const select = [
    "  COUNT_IF(b.grain__in IS NULL) AS added",
    "  COUNT_IF(i.grain__in IS NULL) AS removed",
    `  COUNT_IF(${both} AND NOT (${same})) AS changed`,
    `  COUNT_IF(${both} AND (${same})) AS unchanged`,
    ...compared.map((c, n) => `  COUNT_IF(${both} AND NOT ${sameValue(c.name, c.type)}) AS c_${n}`),
    ...baseNumeric.map((c, n) => `  SUM(b.${ident(c)}) AS b_${n}`),
    ...issueNumeric.map((c, n) => `  SUM(i.${ident(c)}) AS i_${n}`),
  ];
  return `${sides(base, issue)}\nSELECT\n${select.join(",\n")}\nFROM b FULL OUTER JOIN i ON ${joinOn(keys)}`;
}

/** Totals by period, on both sides, for the numeric columns both sides have. */
export function periodSql(base: string, issue: string, period: string, numeric: string[]): string {
  const sums = numeric.map((c, n) => `SUM(${ident(c)}) AS s_${n}`).join(", ");
  const p = ident(period);
  return [
    `WITH bt AS (SELECT ${p} AS grain__period, ${sums} FROM ${base} GROUP BY ${p}),`,
    `it AS (SELECT ${p} AS grain__period, ${sums} FROM ${issue} GROUP BY ${p})`,
    `SELECT CAST(COALESCE(bt.grain__period, it.grain__period) AS STRING) AS period, ${numeric
      .map((_, n) => `bt.s_${n} AS b_${n}, it.s_${n} AS i_${n}`)
      .join(", ")}`,
    "FROM bt FULL OUTER JOIN it ON bt.grain__period <=> it.grain__period",
    `ORDER BY period LIMIT ${MAX_PERIODS}`,
  ].join("\n");
}

/** Up to five keys of one kind of difference. */
export function examplesSql(
  kind: "added" | "removed" | "changed",
  base: string,
  issue: string,
  keys: string[],
  compared: Shape[],
): string {
  const k = (side: string) => keys.map((c) => `${side}.${ident(c)}`).join(", ");
  if (kind === "added")
    return `${sides(base, issue)}\nSELECT ${k("i")} FROM i LEFT ANTI JOIN b ON ${joinOn(keys)} LIMIT ${EXAMPLES}`;
  if (kind === "removed")
    return `${sides(base, issue)}\nSELECT ${k("b")} FROM b LEFT ANTI JOIN i ON ${joinOn(keys)} LIMIT ${EXAMPLES}`;
  const same = compared.map((c) => sameValue(c.name, c.type)).join(" AND ") || "true";
  return `${sides(base, issue)}\nSELECT ${k("i")} FROM b JOIN i ON ${joinOn(keys)} WHERE NOT (${same}) LIMIT ${EXAMPLES}`;
}

export function duplicateExamplesSql(table: string, keys: string[]): string {
  const k = keys.map(ident).join(", ");
  return `SELECT ${k} FROM ${table} GROUP BY ${k} HAVING COUNT(*) > 1 LIMIT ${EXAMPLES}`;
}

export function totalsSql(table: string, numeric: string[]): string {
  return `SELECT COUNT(*) AS row_count${numeric.map((c, n) => `, SUM(${ident(c)}) AS s_${n}`).join("")} FROM ${table}`;
}

const num = (v: string | null | undefined) => (v === null || v === undefined ? null : Number(v));
const keysOf = (r: StatementResult, keys: string[]) =>
  r.rows.map((row) => keys.map((k, n) => `${k}=${row[n] ?? "NULL"}`).join(", "));
const firstRow = (r: StatementResult) => {
  const row = r.rows[0] ?? [];
  return Object.fromEntries(r.columns.map((c, n) => [c, row[n] ?? null]));
};

function empty(model: DiffModel, status: DiffResult["status"], detail?: string): DiffResult {
  return {
    asset: model.asset,
    status,
    keys: model.keys,
    baseRows: null,
    issueRows: null,
    added: 0,
    removed: 0,
    changed: 0,
    unchanged: 0,
    duplicateKeys: { base: 0, issue: 0 },
    columns: [],
    periodColumn: null,
    periods: [],
    examples: { added: [], removed: [], changed: [], duplicate: [] },
    ...(detail ? { detail } : {}),
  };
}

async function diffModel(
  run: (sql: string) => Promise<StatementResult>,
  base: SchemaTarget,
  issue: SchemaTarget,
  model: DiffModel,
): Promise<DiffResult> {
  const name = model.asset.name;
  const b = tableName(base, name);
  const i = tableName(issue, name);
  const shape = async (t: string): Promise<Shape[]> => {
    const r = await run(`SELECT * FROM ${t} LIMIT 0`);
    return r.columns.map((c, n) => ({ name: c, type: r.types[n] ?? "" }));
  };

  let issueShape: Shape[];
  try {
    issueShape = await shape(i);
  } catch (err) {
    return empty(
      model,
      "failed",
      `The issue's build has no readable ${name}: ${(err as Error).message.split("\n")[0]}`,
    );
  }
  const issueNumeric = issueShape.filter((c) => NUMERIC.test(c.type) && !model.keys.includes(c.name));

  let baseShape: Shape[];
  try {
    baseShape = await shape(b);
  } catch (err) {
    const message = (err as Error).message;
    if (!MISSING.test(message))
      return empty(model, "failed", `main's ${name} could not be read: ${message.split("\n")[0]}`);
    // A new model: only its own size and totals.
    const t = firstRow(
      await run(
        totalsSql(
          i,
          issueNumeric.map((c) => c.name),
        ),
      ),
    );
    return {
      ...empty(model, "new"),
      issueRows: num(t.row_count),
      added: num(t.row_count) ?? 0,
      columns: issueNumeric.map((c, n) => ({
        name: c.name,
        changed: null,
        baseTotal: null,
        issueTotal: num(t[`s_${n}`]),
        on: "issue",
      })),
    };
  }

  const missingKeys = model.keys.filter(
    (k) => !baseShape.some((c) => c.name === k) || !issueShape.some((c) => c.name === k),
  );
  if (missingKeys.length > 0)
    return empty(
      model,
      "failed",
      `Rows cannot be matched: ${missingKeys.join(", ")} ${missingKeys.length === 1 ? "is" : "are"} not on both sides.`,
    );

  const nonKey = (s: Shape[]) => s.filter((c) => !model.keys.includes(c.name));
  const compared = nonKey(issueShape).filter((c) => baseShape.some((x) => x.name === c.name));
  const baseNumeric = baseShape.filter((c) => NUMERIC.test(c.type) && !model.keys.includes(c.name));
  const columnList = (
    changed: (n: number) => number | null,
    bt: (c: string) => number | null,
    it: (c: string) => number | null,
  ): ColumnDiff[] => [
    ...nonKey(issueShape).map((c) => {
      const n = compared.findIndex((x) => x.name === c.name);
      return {
        name: c.name,
        changed: n === -1 ? null : changed(n),
        baseTotal: bt(c.name),
        issueTotal: it(c.name),
        on: (n === -1 ? "issue" : "both") as ColumnDiff["on"],
      };
    }),
    ...nonKey(baseShape)
      .filter((c) => !issueShape.some((x) => x.name === c.name))
      .map((c) => ({
        name: c.name,
        changed: null,
        baseTotal: bt(c.name),
        issueTotal: null,
        on: "base" as const,
      })),
  ];

  const check = firstRow(await run(keyCheckSql(b, i, model.keys)));
  const duplicateKeys = { base: num(check.base_duplicates) ?? 0, issue: num(check.issue_duplicates) ?? 0 };
  const baseRows = num(check.base_rows);
  const issueRows = num(check.issue_rows);

  if (duplicateKeys.base > 0 || duplicateKeys.issue > 0) {
    const bt = firstRow(
      await run(
        totalsSql(
          b,
          baseNumeric.map((c) => c.name),
        ),
      ),
    );
    const it = firstRow(
      await run(
        totalsSql(
          i,
          issueNumeric.map((c) => c.name),
        ),
      ),
    );
    const dup = duplicateKeys.issue > 0 ? i : b;
    const examples = keysOf(await run(duplicateExamplesSql(dup, model.keys)), model.keys);
    return {
      ...empty(model, "duplicate_keys"),
      baseRows,
      issueRows,
      duplicateKeys,
      columns: columnList(
        () => null,
        (c) => num(bt[`s_${baseNumeric.findIndex((x) => x.name === c)}`]),
        (c) => num(it[`s_${issueNumeric.findIndex((x) => x.name === c)}`]),
      ),
      examples: { added: [], removed: [], changed: [], duplicate: examples },
      detail: `${model.keys.join(", ")} ${model.keys.length === 1 ? "is" : "are"} not unique ${duplicateKeys.issue > 0 ? "in the issue's version" : "in main's version"}, so rows were not matched.`,
    };
  }

  const pass = firstRow(
    await run(
      comparePassSql(
        b,
        i,
        model.keys,
        compared,
        baseNumeric.map((c) => c.name),
        issueNumeric.map((c) => c.name),
      ),
    ),
  );
  const added = num(pass.added) ?? 0;
  const removed = num(pass.removed) ?? 0;
  const changed = num(pass.changed) ?? 0;
  const examples = { added: [] as string[], removed: [] as string[], changed: [] as string[], duplicate: [] };
  for (const [kind, count] of [
    ["added", added],
    ["removed", removed],
    ["changed", changed],
  ] as const) {
    if (count > 0)
      examples[kind] = keysOf(await run(examplesSql(kind, b, i, model.keys, compared)), model.keys);
  }

  const periodColumn =
    model.keys.find(
      (k) =>
        DATED.test(issueShape.find((c) => c.name === k)?.type ?? "") &&
        DATED.test(baseShape.find((c) => c.name === k)?.type ?? ""),
    ) ?? null;
  const shared = compared.filter((c) => NUMERIC.test(c.type)).map((c) => c.name);
  let periods: PeriodTotals[] = [];
  if (periodColumn && shared.length > 0) {
    const r = await run(periodSql(b, i, periodColumn, shared));
    periods = r.rows.map((row) => {
      const v = Object.fromEntries(r.columns.map((c, n) => [c, row[n] ?? null]));
      return {
        period: String(v.period),
        totals: shared.map((column, n) => ({ column, base: num(v[`b_${n}`]), issue: num(v[`i_${n}`]) })),
      };
    });
  }

  return {
    ...empty(model, "compared"),
    baseRows,
    issueRows,
    added,
    removed,
    changed,
    unchanged: num(pass.unchanged) ?? 0,
    columns: columnList(
      (n) => num(pass[`c_${n}`]),
      (c) => {
        const n = baseNumeric.findIndex((x) => x.name === c);
        return n === -1 ? null : num(pass[`b_${n}`]);
      },
      (c) => {
        const n = issueNumeric.findIndex((x) => x.name === c);
        return n === -1 ? null : num(pass[`i_${n}`]);
      },
    ),
    periodColumn: periods.length > 0 ? periodColumn : null,
    periods,
    examples,
  };
}

export async function diffModels(
  ctx: EngineContext,
  base: SchemaTarget,
  issue: SchemaTarget,
  models: DiffModel[],
): Promise<DiffResult[]> {
  const { ws, sleep, progress } = platform(ctx, "diff");
  if (!ctx.warehouse)
    throw new Error("The Lakeflow engine's diff needs a SQL warehouse (analytical.warehouse).");
  const warehouse = await warehouseId(ws, ctx.warehouse);
  const run = (sql: string) => runStatement(ws, sleep, warehouse, issue, sql);
  const results: DiffResult[] = [];
  for (const model of models) {
    await progress(
      `Comparing ${model.asset.name} in ${issue.catalog}.${issue.schema} with main's, in ${base.catalog}.${base.schema}, by ${model.keys.join(", ")}`,
    );
    try {
      results.push(await diffModel(run, base, issue, model));
    } catch (err) {
      results.push(
        empty(model, "failed", `The comparison could not run: ${(err as Error).message.split("\n")[0]}`),
      );
    }
  }
  return results;
}
