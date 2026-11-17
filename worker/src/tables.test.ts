import type { TableFacts } from "@grain/core/documents";
import { describe, expect, it } from "vitest";
import { addColumnValues, MAX_VALUES } from "./agents/tables.ts";

const table = (): TableFacts => ({
  name: "workspace.dental_claims.fact_claim",
  comment: "",
  columns: [
    { name: "claim_status", type: "string", comment: "" },
    { name: "claim_id", type: "string", comment: "" },
    { name: "patient_first_name", type: "string", comment: "" },
    { name: "paid_amount", type: "double", comment: "" },
  ],
});

describe("column values", () => {
  it("counts text columns in one query, reads only the few-valued ones in a second, and never reads personal columns", async () => {
    const sql: string[] = [];
    const t = table();
    const n = await addColumnValues(
      {
        query: async (q) => {
          sql.push(q);
          if (q.startsWith("SELECT approx_count_distinct")) return [["6", "83000"]];
          return [
            ["0", "pending"],
            ["0", "paid"],
            ["0", "denied"],
          ];
        },
      },
      [t],
    );
    expect(n).toBe(1);
    expect(sql[0]).toBe(
      "SELECT approx_count_distinct(`claim_status`), approx_count_distinct(`claim_id`) FROM `workspace`.`dental_claims`.`fact_claim`",
    );
    expect(sql[1]).toBe(
      "SELECT 0 AS col, CAST(`claim_status` AS STRING) AS value FROM `workspace`.`dental_claims`.`fact_claim` WHERE `claim_status` IS NOT NULL GROUP BY `claim_status`",
    );
    expect(t.columns.map((c) => [c.name, c.values])).toEqual([
      ["claim_status", ["denied", "paid", "pending"]],
      ["claim_id", undefined],
      ["patient_first_name", undefined],
      ["paid_amount", undefined],
    ]);
  });

  it("lists nothing when the count undercounted, and carries on when the warehouse fails", async () => {
    const t = table();
    const many = Array.from({ length: MAX_VALUES + 1 }, (_, i) => ["0", `v${i}`]);
    await addColumnValues({ query: async (q) => (q.startsWith("SELECT approx") ? [["19", "9"]] : many) }, [
      t,
    ]);
    expect(t.columns[0]!.values).toBeUndefined();
    expect(
      await addColumnValues({ query: async () => Promise.reject(new Error("no warehouse")) }, [table()]),
    ).toBe(0);
  });

  it("quotes names that contain backticks", async () => {
    const sql: string[] = [];
    const t: TableFacts = {
      name: "a.b.c",
      comment: "",
      columns: [{ name: "we`ird", type: "string", comment: "" }],
    };
    await addColumnValues({ query: async (q) => (sql.push(q), [["99"]]) }, [t]);
    expect(sql[0]).toBe("SELECT approx_count_distinct(`we``ird`) FROM `a`.`b`.`c`");
  });
});
