// test: run each model's tests on the SQL warehouse, in the schema under test (issue #25).
//
// Each test is a query returning the rows that break it. Grain runs it wrapped as
// `SELECT COUNT(*) FROM (<test>)`, so a test can only ever be a single read-only query: anything
// else fails to parse. Model names in tests are unqualified and resolve in the target schema.
import type { AssetRef, EngineContext, EngineWorkspace, SchemaTarget, TestResult } from "@grain/core";
import { platform } from "./platform.ts";
import { testsPath } from "./scaffold.ts";
import { parseTests } from "./tests-file.ts";

interface Statement {
  statement_id: string;
  status: { state: string; error?: { error_code?: string; message?: string } };
  manifest?: { schema?: { columns?: { name: string; type_text?: string }[] } };
  result?: { data_array?: (string | null)[][] };
}

export interface StatementResult {
  columns: string[];
  /** Each column's SQL type as the warehouse reports it, such as `bigint` or `decimal(18,2)`. */
  types: string[];
  rows: (string | null)[][];
}

const TERMINAL = new Set(["SUCCEEDED", "FAILED", "CANCELED", "CLOSED"]);
const WAREHOUSE_ID = /^[0-9a-f]{16}$/;

/** The warehouse's id, from the id itself or its name as `.grain/grain.yml` gives it. */
export async function warehouseId(ws: EngineWorkspace, warehouse: string): Promise<string> {
  if (WAREHOUSE_ID.test(warehouse)) return warehouse;
  const { warehouses = [] } = await ws.call<{ warehouses?: { id: string; name: string }[] }>(
    "GET",
    "/api/2.0/sql/warehouses",
  );
  const found = warehouses.find((w) => w.name.toLowerCase() === warehouse.toLowerCase());
  if (!found) {
    throw new Error(
      `No SQL warehouse named "${warehouse}" is visible to the agents' identity. Grant it CAN USE on the warehouse, or fix analytical.warehouse.`,
    );
  }
  return found.id;
}

/** Run one statement and wait for it. Returns the rows, or throws with the warehouse's message. */
export async function runStatement(
  ws: EngineWorkspace,
  sleep: (ms: number) => Promise<void>,
  warehouse: string,
  target: { catalog: string; schema?: string | null },
  statement: string,
  timeoutMs = 10 * 60_000,
  /** At most this many rows come back (the API's `row_limit`); all of them when not given. */
  rowLimit?: number,
): Promise<StatementResult> {
  let s = await ws.call<Statement>("POST", "/api/2.0/sql/statements", {
    statement,
    warehouse_id: warehouse,
    catalog: target.catalog,
    ...(target.schema ? { schema: target.schema } : {}),
    ...(rowLimit ? { row_limit: rowLimit } : {}),
    wait_timeout: "30s",
    on_wait_timeout: "CONTINUE",
    format: "JSON_ARRAY",
    disposition: "INLINE",
  });
  const started = Date.now();
  while (!TERMINAL.has(s.status.state)) {
    if (Date.now() - started > timeoutMs) {
      await ws.call("POST", `/api/2.0/sql/statements/${s.statement_id}/cancel`).catch(() => undefined);
      throw new Error(`The query did not finish within ${Math.round(timeoutMs / 60_000)} minutes.`);
    }
    await sleep(3000);
    s = await ws.call<Statement>("GET", `/api/2.0/sql/statements/${s.statement_id}`);
  }
  if (s.status.state !== "SUCCEEDED") {
    throw new Error(s.status.error?.message ?? `The query ended ${s.status.state.toLowerCase()}.`);
  }
  return {
    columns: (s.manifest?.schema?.columns ?? []).map((c) => c.name),
    types: (s.manifest?.schema?.columns ?? []).map((c) => c.type_text ?? ""),
    rows: s.result?.data_array ?? [],
  };
}

/** Rows as `col=value, col=value; ...`, short enough for a test result. */
export function sampleRows({ columns, rows }: StatementResult): string {
  return rows
    .map((row) => row.map((v, i) => `${columns[i] ?? `col${i + 1}`}=${v ?? "NULL"}`).join(", "))
    .join("; ")
    .slice(0, 1000);
}

export async function testModels(
  ctx: EngineContext,
  target: SchemaTarget,
  assets: AssetRef[],
): Promise<TestResult[]> {
  const { ws, sleep, progress } = platform(ctx, "test");
  if (!ctx.warehouse)
    throw new Error("The Lakeflow engine's test needs a SQL warehouse (analytical.warehouse).");
  const warehouse = await warehouseId(ws, ctx.warehouse);
  const results: TestResult[] = [];
  for (const asset of assets.filter((a) => a.kind === "model")) {
    const path = testsPath(ctx.paths.modelTests, asset.name);
    const text = await ctx.files.readFile(path);
    if (text === null) {
      results.push({
        name: `${asset.name}__tests_file`,
        asset,
        requirementId: "",
        passed: false,
        detail: `${path} is not in the analytics repo.`,
      });
      continue;
    }
    const { tests, problems } = parseTests(text);
    for (const p of problems) {
      results.push({
        name: `${asset.name}__tests_file`,
        asset,
        requirementId: "",
        passed: false,
        detail: `${path} line ${p.line}: ${p.message}`,
      });
    }
    await progress(`Running ${tests.length} tests on ${asset.name} in ${target.catalog}.${target.schema}`);
    for (const t of tests) {
      const base = { name: t.name, asset, requirementId: t.requirement };
      if (!t.sql) {
        results.push({ ...base, passed: false, detail: `Not written yet: ${t.checks}` });
        continue;
      }
      try {
        const count = await runStatement(
          ws,
          sleep,
          warehouse,
          target,
          `SELECT COUNT(*) AS failing_rows FROM (\n${t.sql}\n) AS grain_test`,
        );
        const failing = Number(count.rows[0]?.[0] ?? Number.NaN);
        if (!Number.isFinite(failing)) throw new Error("The test returned no count.");
        let detail = t.checks;
        if (failing > 0) {
          // Show a few of the rows that break it, so the failure explains itself.
          const sample = await runStatement(
            ws,
            sleep,
            warehouse,
            target,
            `SELECT * FROM (\n${t.sql}\n) AS grain_test LIMIT 3`,
          );
          detail = `${failing} ${failing === 1 ? "row breaks" : "rows break"} it: ${t.checks.replace(/\.+$/, "")}. ${failing === 1 ? "It is" : "For example"}: ${sampleRows(sample)}`;
        }
        results.push({ ...base, passed: failing === 0, failingRows: failing, detail });
      } catch (err) {
        results.push({ ...base, passed: false, detail: `The test could not run: ${(err as Error).message}` });
      }
    }
  }
  const failed = results.filter((r) => !r.passed).length;
  await progress(
    failed === 0 ? `All ${results.length} tests passed` : `${failed} of ${results.length} tests failed`,
  );
  return results;
}
