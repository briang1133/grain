// Check the Lakeflow engine on a real workspace (issue #25): scaffold the M2 sample mart, put in its
// query, build it in a throwaway dev schema with its own pipeline, run every test, and clean up.
//
//   DATABRICKS_HOST=https://<workspace> DATABRICKS_TOKEN=<token> \
//     npx tsx engines/lakeflow/scripts/workspace-check.ts [--keep] [--rebuild] [--break]
//
// It creates the schema <catalog>.grain_dev_engine_check, the pipeline grain-dev-engine-check and a
// folder under the caller's workspace home, and deletes all three unless --keep is given. It reads
// workspace.dental_claims, the reference analytics repo's prod schema; it never writes there.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseModelLayout, type EngineContext, type EngineWorkspace } from "@grain/core";
import { parse } from "yaml";
import { lakeflowEngine, QUERY_END, QUERY_START } from "../src/index.ts";

const host = process.env.DATABRICKS_HOST?.replace(/\/+$/, "");
const token = process.env.DATABRICKS_TOKEN;
if (!host || !token) throw new Error("Set DATABRICKS_HOST and DATABRICKS_TOKEN.");
const keep = process.argv.includes("--keep");
const catalog = process.env.GRAIN_CHECK_CATALOG ?? "workspace";
const warehouse = process.env.GRAIN_CHECK_WAREHOUSE ?? "Serverless Starter Warehouse";
const examples = join(import.meta.dirname, "../../../examples/sample-issue");

class CallError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const workspace: EngineWorkspace = {
  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${host}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) {
      const parsed = (() => {
        try {
          return JSON.parse(text) as { error_code?: string; message?: string };
        } catch {
          return {};
        }
      })();
      throw new CallError(
        res.status,
        parsed.error_code ?? "",
        `${method} ${path.split("?")[0]}: HTTP ${res.status} ${parsed.error_code ?? ""} ${parsed.message ?? text.slice(0, 300)}`,
      );
    }
    return (text ? JSON.parse(text) : {}) as T;
  },
};

const { layout, problems } = parseModelLayout(parse(readFileSync(join(examples, "layout.yml"), "utf8")));
if (!layout) throw new Error(JSON.stringify(problems));
const files = new Map<string, string>();
const paths = { pipelines: "pipelines", modelTests: "tests/models", resources: "resources" };
const t0 = Date.now();
const log = async (m: string) =>
  console.log(`${String(Math.round((Date.now() - t0) / 1000)).padStart(4)} s  ${m}`);
const ctx: EngineContext = {
  paths,
  files: {
    readFile: async (p) => files.get(p) ?? null,
    listFiles: async (dir) => [...files.keys()].filter((p) => p.startsWith(`${dir}/`)),
  },
  workspace,
  warehouse,
  progress: log,
};

for (const f of await lakeflowEngine.scaffold(ctx, layout)) files.set(f.path, f.content);
const modelFile = `pipelines/${layout.name}.sql`;
// --break swaps in a query that reads a column that does not exist, to check failed builds.
const broken = process.argv.includes("--break");
const query = broken
  ? "SELECT no_such_column FROM workspace.dental_claims.fact_claim"
  : readFileSync(join(examples, "query.sql"), "utf8")
      .split("\n")
      .filter((l) => !l.startsWith("--"))
      .join("\n")
      .trim();
files.set(
  modelFile,
  files
    .get(modelFile)!
    .replace(new RegExp(`${QUERY_START}[\\s\\S]*${QUERY_END}`), `${QUERY_START}\n${query}\n${QUERY_END}`),
);

const target = { issueKey: "engine-check", catalog, schema: "grain_dev_engine_check" };
const asset = { kind: "model" as const, name: layout.name, path: modelFile };
let pipelineId: string | undefined;
let exitCode = 1;
try {
  await workspace
    .call("POST", "/api/2.1/unity-catalog/schemas", {
      catalog_name: catalog,
      name: target.schema,
      comment: "Grain engine check (temporary)",
    })
    .catch((err: CallError) => {
      if (err.code !== "SCHEMA_ALREADY_EXISTS") throw err;
    });
  const built = await lakeflowEngine.build(ctx, target, [asset]);
  console.log("\nBUILD", JSON.stringify(built, null, 2));
  const list = await workspace.call<{ statuses?: { pipeline_id: string; name: string }[] }>(
    "GET",
    `/api/2.0/pipelines?filter=${encodeURIComponent("name LIKE 'grain-dev-engine-check'")}`,
  );
  pipelineId = list.statuses?.[0]?.pipeline_id;
  if (built.every((b) => b.ok)) {
    const table = await workspace.call<{
      table_type?: string;
      columns?: { name: string; type_text: string }[];
    }>("GET", `/api/2.1/unity-catalog/tables/${catalog}.${target.schema}.${layout.name}`);
    console.log(
      "\nTABLE",
      table.table_type,
      (table.columns ?? []).map((c) => `${c.name} ${c.type_text}`).join(", "),
    );
    const results = await lakeflowEngine.test(ctx, target, [asset]);
    console.log("\nTESTS");
    for (const r of results)
      console.log(`${r.passed ? "PASS" : "FAIL"} ${r.requirementId.padEnd(3)} ${r.name}: ${r.detail}`);
    exitCode = results.every((r) => r.passed) ? 0 : 1;
  }
  // A second build of unchanged files reuses the pipeline.
  if (process.argv.includes("--rebuild"))
    console.log("\nREBUILD", JSON.stringify(await lakeflowEngine.build(ctx, target, [asset])));
} finally {
  if (!keep) {
    if (pipelineId)
      await workspace
        .call("DELETE", `/api/2.0/pipelines/${pipelineId}`)
        .catch((e) => console.error(String(e)));
    await workspace
      .call("DELETE", `/api/2.1/unity-catalog/schemas/${catalog}.${target.schema}?force=true`)
      .catch((e) => console.error(String(e)));
    const me = await workspace.call<{ userName: string }>("GET", "/api/2.0/preview/scim/v2/Me");
    await workspace
      .call("POST", "/api/2.0/workspace/delete", {
        path: `/Workspace/Users/${me.userName}/.grain/builds/engine-check`,
        recursive: true,
      })
      .catch((e) => console.error(String(e)));
    console.log("\nCleaned up the schema, the pipeline and the uploaded files.");
  }
  process.exitCode = exitCode;
}
