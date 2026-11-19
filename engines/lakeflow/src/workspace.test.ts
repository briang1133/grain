import type { EngineContext, EngineWorkspace } from "@grain/core";
import { describe, expect, it } from "vitest";
import { devPipelineName, lakeflowEngine, pipelineSpec } from "./index.ts";

const PATHS = { pipelines: "pipelines", modelTests: "tests/models", resources: "resources" };
const MART = { kind: "model" as const, name: "mart_a", path: "pipelines/mart_a.sql" };
const TARGET = { issueKey: "GR-7", catalog: "workspace", schema: "grain_dev_gr_7" };

class CallError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface Fake {
  pipelines: Map<string, unknown>;
  /** The states each update goes through, polled in order. */
  updateStates: string[];
  updates: number;
  events: unknown[];
  statements: string[];
  conflictsLeft: number;
  /** Rows each test query returns, by a substring of its SQL. */
  failing: Record<string, number>;
  failStatement?: string;
  warehouses: { id: string; name: string }[];
}

function fakeWorkspace(f: Fake): { ws: EngineWorkspace; calls: string[] } {
  const calls: string[] = [];
  let updatePoll = 0;
  const ws: EngineWorkspace = {
    async call<T>(method: string, path: string, body?: unknown): Promise<T> {
      calls.push(`${method} ${path.split("?")[0]}`);
      const b = body as Record<string, unknown>;
      if (path === "/api/2.0/preview/scim/v2/Me") return { userName: "sp-123" } as T;
      if (path.startsWith("/api/2.0/workspace/")) return {} as T;
      if (method === "GET" && path.startsWith("/api/2.0/pipelines?")) {
        return {
          statuses: [...f.pipelines.keys()].map((id) => ({
            pipeline_id: id,
            name: (f.pipelines.get(id) as { name: string }).name,
          })),
        } as T;
      }
      if (method === "POST" && path === "/api/2.0/pipelines") {
        f.pipelines.set("p1", body);
        return { pipeline_id: "p1" } as T;
      }
      if (method === "PUT") {
        f.pipelines.set(path.split("/").at(-1)!, body);
        return {} as T;
      }
      if (method === "POST" && path.endsWith("/updates")) {
        if (f.conflictsLeft-- > 0)
          throw new CallError("RESOURCE_CONFLICT", "An active update already exists");
        f.updates++;
        updatePoll = 0;
        return { update_id: `u${f.updates}` } as T;
      }
      if (path.includes("/updates/")) {
        return { update: { state: f.updateStates[Math.min(updatePoll++, f.updateStates.length - 1)] } } as T;
      }
      if (path.includes("/events")) return { events: f.events } as T;
      if (path === "/api/2.0/sql/warehouses") return { warehouses: f.warehouses } as T;
      if (method === "POST" && path === "/api/2.0/sql/statements") {
        const sql = String(b.statement);
        f.statements.push(sql);
        if (f.failStatement && sql.includes(f.failStatement)) {
          return {
            statement_id: "s",
            status: { state: "FAILED", error: { message: "TABLE_OR_VIEW_NOT_FOUND mart_a" } },
          } as T;
        }
        const hit = Object.entries(f.failing).find(([k]) => sql.includes(k));
        if (sql.startsWith("SELECT COUNT(*)")) {
          return { statement_id: "s", status: { state: "PENDING" } } as T;
        }
        return {
          statement_id: "s",
          status: { state: "SUCCEEDED" },
          manifest: { schema: { columns: [{ name: "expected" }, { name: "actual" }] } },
          result: { data_array: hit ? [["10", "9"]] : [] },
        } as T;
      }
      if (method === "GET" && path === "/api/2.0/sql/statements/s") {
        const sql = f.statements.at(-1)!;
        const hit = Object.entries(f.failing).find(([k]) => sql.includes(k));
        return {
          statement_id: "s",
          status: { state: "SUCCEEDED" },
          result: { data_array: [[String(hit ? hit[1] : 0)]] },
        } as T;
      }
      throw new Error(`unexpected ${method} ${path}`);
    },
  };
  return { ws, calls };
}

const fake = (over: Partial<Fake> = {}): Fake => ({
  pipelines: new Map(),
  updateStates: ["WAITING_FOR_RESOURCES", "RUNNING", "COMPLETED"],
  updates: 0,
  events: [],
  statements: [],
  conflictsLeft: 0,
  failing: {},
  warehouses: [{ id: "1807b65354242948", name: "Serverless Starter Warehouse" }],
  ...over,
});

function context(
  f: Fake,
  files: Record<string, string>,
  progress: string[] = [],
): { ctx: EngineContext; calls: string[] } {
  const { ws, calls } = fakeWorkspace(f);
  const all = new Map(Object.entries(files));
  return {
    calls,
    ctx: {
      paths: PATHS,
      files: {
        readFile: async (p) => all.get(p) ?? null,
        listFiles: async (dir) => [...all.keys()].filter((p) => p.startsWith(`${dir}/`)),
      },
      workspace: ws,
      warehouse: "Serverless Starter Warehouse",
      sleep: async () => undefined,
      progress: async (m) => void progress.push(m),
    },
  };
}

const SOURCES = {
  "pipelines/mart_a.sql": "CREATE OR REFRESH MATERIALIZED VIEW mart_a AS SELECT 1 AS a",
  "pipelines/README.md": "not SQL",
};

describe("build", () => {
  it("creates the issue's own serverless pipeline over the branch's SQL, runs one update and reports each model", async () => {
    const f = fake();
    const progress: string[] = [];
    const { ctx, calls } = context(f, SOURCES, progress);
    const results = await lakeflowEngine.build(ctx, TARGET, [MART]);
    expect(results).toEqual([{ asset: MART, ok: true, detail: "Built in workspace.grain_dev_gr_7" }]);
    const spec = f.pipelines.get("p1") as ReturnType<typeof pipelineSpec>;
    expect(spec).toMatchObject({
      name: "grain-dev-gr-7",
      serverless: true,
      catalog: "workspace",
      schema: "grain_dev_gr_7",
      continuous: false,
    });
    expect(spec.libraries).toHaveLength(1);
    expect(spec.libraries[0]!.file.path).toMatch(
      /^\/Workspace\/Users\/sp-123\/\.grain\/builds\/gr-7\/[0-9a-f]{16}\/mart_a\.sql$/,
    );
    expect(calls.filter((c) => c === "POST /api/2.0/workspace/import")).toHaveLength(1);
    expect(progress).toEqual([
      "Copying the branch's pipeline SQL for GR-7",
      "Building in workspace.grain_dev_gr_7 with pipeline grain-dev-gr-7",
      "Build waiting for resources",
      "Build running",
      "Build completed",
    ]);
  });

  it("reuses the issue's pipeline on the next build and waits out an update already running", async () => {
    const f = fake({ conflictsLeft: 2 });
    f.pipelines.set("p9", { name: devPipelineName("GR-7") });
    const { ctx, calls } = context(f, SOURCES);
    await lakeflowEngine.build(ctx, TARGET, [MART]);
    expect(calls).toContain("PUT /api/2.0/pipelines/p9");
    expect(calls).not.toContain("POST /api/2.0/pipelines");
    expect(calls.filter((c) => c === "POST /api/2.0/pipelines/p9/updates")).toHaveLength(3);
  });

  it("names the error for each model when the update fails", async () => {
    const f = fake({
      events: [
        {
          level: "ERROR",
          origin: { update_id: "u1", flow_name: "workspace.grain_dev_gr_7.mart_a" },
          error: { exceptions: [{ message: "[UNRESOLVED_COLUMN] no_such_column\nstack" }] },
        },
        { level: "ERROR", origin: { update_id: "u0", flow_name: "mart_a" }, message: "an older update" },
      ],
    });
    f.updateStates = ["RUNNING", "FAILED"];
    const { ctx } = context(f, SOURCES);
    const results = await lakeflowEngine.build(ctx, TARGET, [
      MART,
      { kind: "model", name: "mart_b", path: "pipelines/mart_b.sql" },
    ]);
    expect(results).toEqual([
      { asset: MART, ok: false, detail: "[UNRESOLVED_COLUMN] no_such_column" },
      {
        asset: { kind: "model", name: "mart_b", path: "pipelines/mart_b.sql" },
        ok: false,
        detail: "The build failed: [UNRESOLVED_COLUMN] no_such_column.",
      },
    ]);
  });

  it("refuses to build a branch with no pipeline SQL", async () => {
    const { ctx } = context(fake(), {});
    await expect(lakeflowEngine.build(ctx, TARGET, [MART])).rejects.toThrow(
      "There is no pipeline SQL in pipelines/",
    );
  });
});

describe("test", () => {
  const TESTS = [
    "-- test: mart_a__ok",
    "-- requirement: R1",
    "-- checks: fine",
    "SELECT * FROM mart_a WHERE false;",
    "",
    "-- test: mart_a__reconciles",
    "-- requirement: R4",
    "-- checks: totals match.",
    "SELECT expected, actual FROM totals WHERE expected <> actual;",
    "",
    "-- test: mart_a__broken",
    "-- requirement: R2",
    "-- checks: runs",
    "SELECT * FROM missing_table;",
    "",
    "-- test: mart_a__todo",
    "-- requirement: R3",
    "-- checks: later",
    "-- grain:todo The build agent writes this query.",
  ].join("\n");

  it("runs each test wrapped in a count on the named warehouse, in the target schema, and shows rows that break it", async () => {
    const f = fake({ failing: { "FROM totals": 1 }, failStatement: "missing_table" });
    const { ctx } = context(f, { "tests/models/mart_a.sql": TESTS });
    const results = await lakeflowEngine.test(ctx, { catalog: "workspace", schema: "grain_dev_gr_7" }, [
      MART,
    ]);
    expect(results.map((r) => [r.name, r.requirementId, r.passed])).toEqual([
      ["mart_a__ok", "R1", true],
      ["mart_a__reconciles", "R4", false],
      ["mart_a__broken", "R2", false],
      ["mart_a__todo", "R3", false],
    ]);
    expect(results[1]!.detail).toBe("1 row breaks it: totals match. It is: expected=10, actual=9");
    expect(results[2]!.detail).toBe("The test could not run: TABLE_OR_VIEW_NOT_FOUND mart_a");
    expect(results[3]!.detail).toBe("Not written yet: later");
    expect(f.statements[0]).toBe(
      "SELECT COUNT(*) AS failing_rows FROM (\nSELECT * FROM mart_a WHERE false\n) AS grain_test",
    );
  });

  it("reports a missing tests file and a warehouse it cannot find", async () => {
    const { ctx } = context(fake(), {});
    expect(await lakeflowEngine.test(ctx, TARGET, [MART])).toEqual([
      {
        name: "mart_a__tests_file",
        asset: MART,
        requirementId: "",
        passed: false,
        detail: "tests/models/mart_a.sql is not in the analytics repo.",
      },
    ]);
    const { ctx: noWarehouse } = context(fake({ warehouses: [] }), {});
    await expect(lakeflowEngine.test(noWarehouse, TARGET, [MART])).rejects.toThrow(
      'No SQL warehouse named "Serverless Starter Warehouse"',
    );
  });
});
