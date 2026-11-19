import type { DiffModel, EngineContext } from "@grain/core";
import { describe, expect, it } from "vitest";
import { comparePassSql, keyCheckSql, sameValue } from "./diff.ts";
import { lakeflowEngine } from "./index.ts";

const BASE = { catalog: "workspace", schema: "grain_dev_gr_7_base" };
const ISSUE = { catalog: "workspace", schema: "grain_dev_gr_7" };
const MODEL: DiffModel = {
  asset: { kind: "model", name: "mart_a", path: "pipelines/mart_a.sql" },
  keys: ["payer_id", "month"],
  columns: [],
};
const SHAPE = [
  { name: "payer_id", type_text: "string" },
  { name: "month", type_text: "date" },
  { name: "paid_count", type_text: "bigint" },
  { name: "median_days", type_text: "double" },
  { name: "payer_name", type_text: "string" },
];

type Answer = { columns: string[]; rows: (string | null)[][]; types?: string[] } | { error: string };

/** A warehouse that answers each statement with the first matching rule, and records them. */
function warehouse(rules: [RegExp, Answer | ((sql: string) => Answer)][]) {
  const statements: string[] = [];
  const ctx: EngineContext = {
    paths: { pipelines: "pipelines", modelTests: "tests/models", resources: "resources" },
    files: { readFile: async () => null, listFiles: async () => [] },
    warehouse: "1807b65354242948",
    sleep: async () => undefined,
    workspace: {
      call: async <T>(_method: string, path: string, body?: unknown): Promise<T> => {
        if (path !== "/api/2.0/sql/statements") throw new Error(`unexpected ${path}`);
        const sql = (body as { statement: string }).statement;
        statements.push(sql);
        const rule = rules.find(([re]) => re.test(sql));
        if (!rule) throw new Error(`no answer for: ${sql.slice(0, 200)}`);
        const a = typeof rule[1] === "function" ? rule[1](sql) : rule[1];
        if ("error" in a)
          return { statement_id: "s", status: { state: "FAILED", error: { message: a.error } } } as T;
        return {
          statement_id: "s",
          status: { state: "SUCCEEDED" },
          manifest: {
            schema: { columns: a.columns.map((name, n) => ({ name, type_text: a.types?.[n] ?? "string" })) },
          },
          result: { data_array: a.rows },
        } as T;
      },
    },
  };
  return { ctx, statements };
}

const shape: Answer = {
  columns: SHAPE.map((c) => c.name),
  types: SHAPE.map((c) => c.type_text),
  rows: [],
};

describe("the Lakeflow engine's diff", () => {
  it("matches rows by key in one pass and reports counts, changed columns, totals by period and example keys", async () => {
    const { ctx, statements } = warehouse([
      [/LIMIT 0$/, shape],
      [
        /AS base_duplicates/,
        {
          columns: ["base_rows", "issue_rows", "base_duplicates", "issue_duplicates"],
          rows: [["10", "11", "0", "0"]],
        },
      ],
      [
        /COUNT_IF\(b\.grain__in IS NULL\) AS added/,
        {
          columns: [
            "added",
            "removed",
            "changed",
            "unchanged",
            "c_0",
            "c_1",
            "c_2",
            "b_0",
            "b_1",
            "i_0",
            "i_1",
          ],
          rows: [["2", "1", "3", "6", "3", "0", "1", "100", "50.5", "130", "50.5"]],
        },
      ],
      [/FROM i LEFT ANTI JOIN b/, { columns: ["payer_id", "month"], rows: [["P9", "2025-01-01"]] }],
      [/FROM b LEFT ANTI JOIN i/, { columns: ["payer_id", "month"], rows: [["P8", "2024-12-01"]] }],
      [
        /FROM b JOIN i/,
        {
          columns: ["payer_id", "month"],
          rows: [
            ["P1", "2025-01-01"],
            ["P2", null],
          ],
        },
      ],
      [
        /AS grain__period/,
        {
          columns: ["period", "b_0", "i_0", "b_1", "i_1"],
          rows: [["2025-01-01", "60", "90", "20", "20"]],
        },
      ],
    ]);
    const [d] = await lakeflowEngine.diff(ctx, BASE, ISSUE, [MODEL]);
    expect(d).toEqual({
      asset: MODEL.asset,
      status: "compared",
      keys: ["payer_id", "month"],
      baseRows: 10,
      issueRows: 11,
      added: 2,
      removed: 1,
      changed: 3,
      unchanged: 6,
      duplicateKeys: { base: 0, issue: 0 },
      columns: [
        { name: "paid_count", changed: 3, baseTotal: 100, issueTotal: 130, on: "both" },
        { name: "median_days", changed: 0, baseTotal: 50.5, issueTotal: 50.5, on: "both" },
        { name: "payer_name", changed: 1, baseTotal: null, issueTotal: null, on: "both" },
      ],
      periodColumn: "month",
      periods: [
        {
          period: "2025-01-01",
          totals: [
            { column: "paid_count", base: 60, issue: 90 },
            { column: "median_days", base: 20, issue: 20 },
          ],
        },
      ],
      examples: {
        added: ["payer_id=P9, month=2025-01-01"],
        removed: ["payer_id=P8, month=2024-12-01"],
        changed: ["payer_id=P1, month=2025-01-01", "payer_id=P2, month=NULL"],
        duplicate: [],
      },
    });
    expect(statements[0]).toBe("SELECT * FROM `workspace`.`grain_dev_gr_7`.`mart_a` LIMIT 0");
    expect(statements[1]).toBe("SELECT * FROM `workspace`.`grain_dev_gr_7_base`.`mart_a` LIMIT 0");
    // Nothing but reads.
    expect(statements.every((s) => /^(SELECT|WITH)\b/.test(s))).toBe(true);
  });

  it("reports a model main does not have as new, with its size and totals", async () => {
    const { ctx } = warehouse([
      [
        /grain_dev_gr_7_base`\.`mart_a` LIMIT 0$/,
        { error: "[TABLE_OR_VIEW_NOT_FOUND] The table mart_a cannot be found." },
      ],
      [/LIMIT 0$/, shape],
      [/AS row_count/, { columns: ["row_count", "s_0", "s_1"], rows: [["1793", "64298", "46446.5"]] }],
    ]);
    const [d] = await lakeflowEngine.diff(ctx, BASE, ISSUE, [MODEL]);
    expect(d).toMatchObject({
      status: "new",
      baseRows: null,
      issueRows: 1793,
      added: 1793,
      columns: [
        { name: "paid_count", changed: null, baseTotal: null, issueTotal: 64298, on: "issue" },
        { name: "median_days", changed: null, baseTotal: null, issueTotal: 46446.5, on: "issue" },
      ],
    });
  });

  it("does not match rows when a key repeats, and gives totals and the repeated keys instead", async () => {
    const { ctx, statements } = warehouse([
      [/LIMIT 0$/, shape],
      [
        /AS base_duplicates/,
        {
          columns: ["base_rows", "issue_rows", "base_duplicates", "issue_duplicates"],
          rows: [["10", "12", "0", "2"]],
        },
      ],
      [/AS row_count/, { columns: ["row_count", "s_0", "s_1"], rows: [["10", "100", "5"]] }],
      [/HAVING COUNT\(\*\) > 1 LIMIT 5$/, { columns: ["payer_id", "month"], rows: [["P1", "2025-01-01"]] }],
    ]);
    const [d] = await lakeflowEngine.diff(ctx, BASE, ISSUE, [MODEL]);
    expect(d).toMatchObject({
      status: "duplicate_keys",
      duplicateKeys: { base: 0, issue: 2 },
      changed: 0,
      examples: { duplicate: ["payer_id=P1, month=2025-01-01"] },
      detail: "payer_id, month are not unique in the issue's version, so rows were not matched.",
    });
    expect(statements.some((s) => s.includes("FULL OUTER JOIN i"))).toBe(false);
  });

  it("reports columns added or dropped, and fails a model whose key is not on both sides", async () => {
    const baseShape: Answer = {
      columns: ["payer_id", "month", "paid_count", "old_col"],
      types: ["string", "date", "bigint", "int"],
      rows: [],
    };
    const { ctx } = warehouse([
      [/grain_dev_gr_7_base`\.`mart_a` LIMIT 0$/, baseShape],
      [/LIMIT 0$/, shape],
      [
        /AS base_duplicates/,
        {
          columns: ["base_rows", "issue_rows", "base_duplicates", "issue_duplicates"],
          rows: [["1", "1", "0", "0"]],
        },
      ],
      [
        /AS added/,
        {
          columns: ["added", "removed", "changed", "unchanged", "c_0", "b_0", "b_1", "i_0", "i_1"],
          rows: [["0", "0", "0", "1", "0", "5", "7", "5", "1.5"]],
        },
      ],
      [/AS grain__period/, { columns: ["period", "b_0", "i_0"], rows: [] }],
    ]);
    const [d] = await lakeflowEngine.diff(ctx, BASE, ISSUE, [MODEL]);
    expect(d!.columns.map((c) => [c.name, c.on, c.baseTotal, c.issueTotal])).toEqual([
      ["paid_count", "both", 5, 5],
      ["median_days", "issue", null, 1.5],
      ["payer_name", "issue", null, null],
      ["old_col", "base", 7, null],
    ]);
    expect(d!.periodColumn).toBeNull();

    const missing = warehouse([[/LIMIT 0$/, shape]]);
    const [m] = await lakeflowEngine.diff(missing.ctx, BASE, ISSUE, [{ ...MODEL, keys: ["claim_id"] }]);
    expect(m).toMatchObject({
      status: "failed",
      detail: "Rows cannot be matched: claim_id is not on both sides.",
    });
  });
});

describe("the diff's SQL", () => {
  it("compares DOUBLE within a relative tolerance and anything else null-safely", () => {
    expect(sameValue("paid", "bigint")).toBe("(b.`paid` <=> i.`paid`)");
    expect(sameValue("days", "double")).toBe(
      "(CASE WHEN b.`days` IS NULL AND i.`days` IS NULL THEN true WHEN b.`days` IS NULL OR i.`days` IS NULL THEN false ELSE abs(b.`days` - i.`days`) <= 1e-9 * greatest(abs(b.`days`), abs(i.`days`)) END)",
    );
  });

  it("quotes every name, so a column name cannot change the statement", () => {
    const sql = comparePassSql(
      "B",
      "I",
      ["k`; DROP TABLE x; --"],
      [{ name: "a", type: "int" }],
      ["a"],
      ["a"],
    );
    expect(sql).toContain("b.`k``; DROP TABLE x; --` <=> i.`k``; DROP TABLE x; --`");
    expect(keyCheckSql("B", "I", ["k"])).toContain("GROUP BY `k` HAVING COUNT(*) > 1");
  });
});
