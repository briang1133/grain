import type { AddressInfo } from "node:net";
import { createIssue, type SqlClient } from "@grain/db";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_ROWS, readOnlyRefusal, registerSqlRoutes, type QueryResult } from "./sql-api.ts";
import { memoryDatabase } from "./testing.ts";

const ANA = "ana@example.com";
const config = {
  analytical: {
    warehouse: "Serverless Starter Warehouse",
    environments: {
      dev: { catalog: "workspace", schema_prefix: "grain_dev", reader_groups: [] },
      prod: { catalog: "workspace", schema: "analytics" },
    },
  },
};

describe("readOnlyRefusal", () => {
  it("lets one reading statement through", () => {
    for (const sql of [
      "select * from fact_claim limit 5",
      "  SELECT 1;  ",
      "with t as (select 1 as a) select a from t",
      "show tables",
      "describe table fact_claim",
      "explain select 1",
      "select 'drop table x; delete' as note -- insert here\nfrom t",
      "select `update` from t /* merge */",
    ]) {
      expect(readOnlyRefusal(sql), sql).toBeNull();
    }
  });

  it("refuses writes, several statements and broken quoting, saying why", () => {
    expect(readOnlyRefusal("  ")).toBe("Write a query first.");
    expect(readOnlyRefusal("drop table fact_claim")).toMatch(/only reads: start with SELECT/);
    expect(readOnlyRefusal("with t as (select 1) insert into x select * from t")).toBe(
      "The SQL box only reads, and this query uses INSERT.",
    );
    expect(readOnlyRefusal("select 1; select 2")).toBe("Run one statement at a time.");
    expect(readOnlyRefusal("select 1; drop table x")).toBe("Run one statement at a time.");
    expect(readOnlyRefusal("select 'open")).toBe("The query has an unclosed quote or comment.");
    expect(readOnlyRefusal("select 1 /* open")).toBe("The query has an unclosed quote or comment.");
  });
});

describe("the SQL box route", () => {
  let base: string;
  let close: () => void;
  let client: SqlClient;
  let calls: { warehouse: string; target: unknown; statement: string; rowLimit: number }[];
  let answer: () => Promise<QueryResult>;

  beforeEach(async () => {
    client = (await memoryDatabase()).client;
    await createIssue(client, ANA, "acme/analytics", { title: "Mart", kind: "model" });
    calls = [];
    answer = async () => ({ columns: ["n"], rows: [["1"]] });
    const app = express();
    registerSqlRoutes(app, {
      db: client,
      databaseReady: () => true,
      config: async () => ({ ok: true, config: config as never }),
      run: async (warehouse, target, statement, rowLimit) => {
        calls.push({ warehouse, target, statement, rowLimit });
        return answer();
      },
    });
    const listener = app.listen(0);
    base = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
    close = () => listener.close();
  });
  afterEach(() => close());

  const post = async (body: unknown, user: string | null = ANA) => {
    const res = await fetch(`${base}/api/issues/GR-1/sql`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(user ? { "x-forwarded-email": user } : {}) },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const events = async () =>
    (
      await client.query<{ actor: string; type: string; payload: Record<string, unknown> }>(
        "select actor, type, payload from grain.event where type = 'sql.queried' order by id",
      )
    ).rows;

  it("runs on the issue's dev schema or on prod, and audits each query", async () => {
    const dev = await post({ target: "dev", statement: "select count(*) as n from fact_claim" });
    expect(dev.status).toBe(200);
    expect(dev.body).toMatchObject({ location: "workspace.grain_dev_gr_1", columns: ["n"], rows: [["1"]] });
    expect(calls[0]).toEqual({
      warehouse: "Serverless Starter Warehouse",
      target: { catalog: "workspace", schema: "grain_dev_gr_1" },
      statement: "select count(*) as n from fact_claim",
      rowLimit: MAX_ROWS + 1,
    });
    const prod = await post({ target: "prod", statement: "select 1" });
    expect(prod.body.location).toBe("workspace.analytics");
    const logged = await events();
    expect(logged.map((e) => [e.actor, e.payload.target, e.payload.ok])).toEqual([
      [ANA, "dev", true],
      [ANA, "prod", true],
    ]);
  });

  it("keeps at most MAX_ROWS rows and says so", async () => {
    answer = async () => ({
      columns: ["n"],
      rows: Array.from({ length: MAX_ROWS + 1 }, (_, i) => [String(i)]),
    });
    const { body } = await post({ target: "dev", statement: "select n from t" });
    expect((body.rows as unknown[]).length).toBe(MAX_ROWS);
    expect(body.truncated).toBe(true);
  });

  it("refuses a write before reaching the warehouse, and reports the warehouse's errors", async () => {
    const refused = await post({ target: "dev", statement: "delete from fact_claim" });
    expect(refused.status).toBe(400);
    expect(calls).toHaveLength(0);
    expect((await post({ target: "staging", statement: "select 1" })).body.error).toBe(
      "target must be dev or prod.",
    );
    expect((await post({ target: "dev", statement: "select 1" }, null)).status).toBe(401);

    answer = async () => {
      throw new Error("[TABLE_OR_VIEW_NOT_FOUND] The table fact_nothing cannot be found.");
    };
    const failed = await post({ target: "dev", statement: "select * from fact_nothing" });
    expect(failed.status).toBe(422);
    expect(failed.body.error).toMatch(/TABLE_OR_VIEW_NOT_FOUND/);
    expect((await events()).at(-1)?.payload).toMatchObject({ ok: false, target: "dev" });
  });
});
