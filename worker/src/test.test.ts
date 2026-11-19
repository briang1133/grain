import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { createEngineRegistry, parseModelLayout, type Engine } from "@grain/core";
import { carryCriteria, emptyTrd, layoutBlock, parsePrd, renderTrd } from "@grain/core/documents";
import {
  approveGate,
  createIssue,
  latestTestRun,
  MIGRATIONS,
  requestRun,
  runFinished,
  runMigrations,
  runStarted,
  saveDraft,
  type SqlClient,
} from "@grain/db";
import { lakeflowEngine } from "@grain/engine-lakeflow";
import type { SpecRepo } from "@grain/github";
import { parse } from "yaml";
import { beforeEach, describe, expect, it } from "vitest";
import { testAgent } from "./agents/test.ts";
import { runAgent, type RunnerDeps } from "./runner.ts";

const ANA = "ana@example.com";
const examples = join(import.meta.dirname, "../../examples/sample-issue");
const LAYOUT = parseModelLayout(parse(readFileSync(join(examples, "layout.yml"), "utf8"))).layout!;
const PRD = parsePrd(readFileSync(join(examples, "prd.md"), "utf8")).prd;
const GRAIN_YML = `platform: databricks
analytical:
  warehouse: serverless-starter
  environments:
    dev: { catalog: workspace }
    prod: { catalog: workspace, schema: dental_claims }
engine: lakeflow
git:
  provider: github
  repo: acme/analytics
secrets:
  scope: grain
  github_app_key: github-app-private-key
`;
const DEFINITION =
  "# Test agent\n\n## Trigger\nAsked.\n\n## Input\nThe tests.\n\n## Action\nRuns them.\n\n## Output\nResults.\n\n## Handoff\nData diff.\n";
const TESTS_PATH = `tests/models/${LAYOUT.name}.sql`;

let client: SqlClient;
let issueId: number;
let files: Map<string, { content: string; sha: string }>;
let statements: { sql: string; schema: string }[];
/** What reached the platform, in order: "build <schema>" for a refresh, "sql" for each statement. */
let calls: string[];
let refreshFails: boolean;

// The warehouse: a test whose SQL mentions `broken_rows` finds two rows that break it; any other passes.
const workspace = {
  call: async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    if (path === "/api/2.0/sql/warehouses")
      return { warehouses: [{ id: "1807b65354242948", name: "serverless-starter" }] } as T;
    if (path === "/api/2.0/sql/statements") {
      const { statement, catalog, schema } = body as { statement: string; catalog: string; schema: string };
      statements.push({ sql: statement, schema: `${catalog}.${schema}` });
      calls.push("sql");
      const broken = statement.includes("broken_rows");
      const counting = statement.startsWith("SELECT COUNT(*)");
      return {
        statement_id: "s",
        status: { state: "SUCCEEDED" },
        manifest: { schema: { columns: [{ name: counting ? "failing_rows" : "payer_organization_id" }] } },
        result: { data_array: counting ? [[broken ? "2" : "0"]] : [["P1"], ["P2"]] },
      } as T;
    }
    throw new Error(`unexpected ${method} ${path}`);
  },
};

const repo: SpecRepo = {
  readFile: async (p, branch) => files.get(`${branch}:${p}`) ?? null,
  listFiles: async (dir, branch) =>
    [...files.keys()].filter((k) => k.startsWith(`${branch}:${dir}/`)).map((k) => k.slice(branch.length + 1)),
  ensureBranch: async () => ({ created: false }),
  writeFile: async () => {
    throw new Error("The test agent never writes to the repo.");
  },
};

// The real engine's tests; its build (a pipeline update) is faked and recorded.
const engine: Engine = {
  ...lakeflowEngine,
  build: async (_ctx, target, assets) => {
    calls.push(`build ${target.catalog}.${target.schema}`);
    return assets.map((asset) =>
      refreshFails
        ? { asset, ok: false, detail: "[TABLE_OR_VIEW_NOT_FOUND] fact_claim" }
        : { asset, ok: true },
    );
  },
};

const deps = (): RunnerDeps => ({
  db: client,
  repo: {
    label: "acme/analytics@main",
    readFile: async (p: string) =>
      ({ ".grain/grain.yml": GRAIN_YML, ".grain/agents/test.md": DEFINITION })[p] ?? null,
  },
  workspace,
  model: null,
  specs: repo,
  agents: new Map([["test", testAgent]]),
  engines: createEngineRegistry([engine]),
});

/** The tests file the build agent would have committed for the sample layout. */
async function committedTests(): Promise<string> {
  const paths = { pipelines: "pipelines", modelTests: "tests/models", resources: "resources" };
  const scaffolded = await lakeflowEngine.scaffold(
    { paths, files: { readFile: async () => null, listFiles: async () => [] } },
    LAYOUT,
  );
  return scaffolded.find((f) => f.path === TESTS_PATH)!.content;
}

beforeEach(async () => {
  const db = new PGlite();
  client = {
    query: async <T>(text: string, params?: unknown[]) => {
      if (params === undefined && text.includes(";")) {
        await db.exec(text);
        return { rows: [] as T[] };
      }
      return { rows: (await db.query<T>(text, params)).rows };
    },
  };
  await runMigrations(client, MIGRATIONS);
  issueId = (await createIssue(client, ANA, "acme/analytics", { title: "Payer mart", kind: "model" })).id;
  const trd = {
    ...emptyTrd(),
    criteria: carryCriteria(PRD.requirements),
    changes: `Add the mart.\n\n${layoutBlock(LAYOUT)}`,
  };
  await saveDraft(client, ANA, issueId, "trd", 0, renderTrd(trd, "GR-1", "Payer mart"));
  files = new Map([[`grain/gr-1:${TESTS_PATH}`, { content: await committedTests(), sha: "t1" }]]);
  statements = [];
  calls = [];
  refreshFails = false;
});

const signOff = (ids = PRD.requirements.map((r) => r.id)) =>
  approveGate(client, issueId, "prd_signoff", ANA, "", {
    requirements: carryCriteria(PRD.requirements.filter((r) => ids.includes(r.id))),
  });
const approveDesign = () => approveGate(client, issueId, "approve_design", ANA, "", {});
const built = async (ok = true) => {
  const run = await requestRun(client, { issueId, agent: "build", requestedBy: ANA });
  await runStarted(client, run.id, "build");
  await runFinished(
    client,
    run.id,
    "build",
    ok ? { ok: true, summary: "Built" } : { ok: false, error: "No" },
  );
};
const start = async () => (await requestRun(client, { issueId, agent: "test", requestedBy: ANA })).id;
const ready = async () => {
  await signOff();
  await approveDesign();
  await built();
};

describe("the test agent", () => {
  it("runs every test in the issue's dev schema and records each with its requirement", async () => {
    await ready();
    const runId = await start();
    const result = await runAgent(deps(), runId);
    const ids = PRD.requirements.map((r) => r.id);
    expect(result).toEqual({
      ok: true,
      message: expect.stringMatching(
        new RegExp(
          `^All \\d+ tests passed in workspace\\.grain_dev_gr_1, and every requirement \\(${ids.join(", ")}\\) has at least one\\.$`,
        ),
      ),
    });
    expect(statements.length).toBeGreaterThan(0);
    expect(new Set(statements.map((s) => s.schema))).toEqual(new Set(["workspace.grain_dev_gr_1"]));
    const stored = await latestTestRun(client, issueId);
    expect(stored?.agentRunId).toBe(runId);
    expect(stored?.target).toBe("workspace.grain_dev_gr_1");
    expect(stored?.results.every((r) => r.passed && ids.includes(r.requirementId))).toBe(true);
    expect(new Set(stored?.results.map((r) => r.requirementId))).toEqual(new Set(ids));
  });

  it("refreshes the issue's dev pipeline from the branch before it runs any test", async () => {
    await ready();
    expect((await runAgent(deps(), await start())).ok).toBe(true);
    expect(calls[0]).toBe("build workspace.grain_dev_gr_1");
    expect(calls.filter((c) => c.startsWith("build"))).toHaveLength(1);
    expect(calls.slice(1).every((c) => c === "sql")).toBe(true);
  });

  it("tests nothing when the refresh fails, and says why", async () => {
    await ready();
    refreshFails = true;
    const result = await runAgent(deps(), await start());
    expect(result).toEqual({
      ok: false,
      message:
        "Refreshing the models before testing failed, so nothing was tested: mart_payer_adjudication_monthly: [TABLE_OR_VIEW_NOT_FOUND] fact_claim Build with the agent again.",
    });
    expect(statements).toEqual([]);
    expect(await latestTestRun(client, issueId)).toBeNull();
  });

  it("succeeds with the failures in its summary: a test that finds rows, a requirement without a test, and a test naming a requirement the PRD lacks", async () => {
    await ready();
    const text = await committedTests();
    // Break one test, and take away every test of R4 by pointing it at a requirement the PRD lacks.
    const broken = text.replace(
      /(-- test: [^\n]+\n-- requirement: R1\n-- checks: [^\n]*\n)/,
      "$1/* broken_rows */ ",
    );
    const moved = broken.replaceAll("-- requirement: R4", "-- requirement: R9");
    files.set(`grain/gr-1:${TESTS_PATH}`, { content: moved, sha: "t2" });
    const result = await runAgent(deps(), await start());
    expect(result.ok).toBe(true);
    expect(result.message).toMatch(
      /^1 of \d+ tests failed in workspace\.grain_dev_gr_1: \S+\. R4 has no test\. /,
    );
    expect(result.message).toMatch(/names R9, which the signed-off PRD does not have\.$/);
    const stored = await latestTestRun(client, issueId);
    const failed = stored!.results.filter((r) => !r.passed);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ requirementId: "R1", failingRows: 2 });
    expect(failed[0]!.detail).toContain("payer_organization_id=P1");
  });

  it("checks coverage against the requirements as signed off, not the draft", async () => {
    await signOff(["R1", "R2"]);
    await approveDesign();
    await built();
    const result = await runAgent(deps(), await start());
    expect(result.ok).toBe(true);
    expect(result.message).toContain("which the signed-off PRD does not have");
  });

  it("needs an approved design and a successful build", async () => {
    await signOff();
    expect((await runAgent(deps(), await start())).message).toBe(
      "The design is not approved. The test agent tests what was built from an approved design.",
    );
    await approveDesign();
    expect((await runAgent(deps(), await start())).message).toBe(
      "Nothing has been built for this issue yet. Build with the agent first.",
    );
    await built(false);
    expect((await runAgent(deps(), await start())).message).toBe(
      "The latest build failed. Build with the agent first; the test agent tests a successful build.",
    );
    expect(statements).toEqual([]);
    expect(await latestTestRun(client, issueId)).toBeNull();
  });

  it("reports a missing tests file as a failed test, not a crash", async () => {
    await ready();
    files.clear();
    const result = await runAgent(deps(), await start());
    expect(result.ok).toBe(true);
    expect(result.message).toContain(
      `1 of 1 tests failed in workspace.grain_dev_gr_1: ${LAYOUT.name}__tests_file.`,
    );
  });
});
