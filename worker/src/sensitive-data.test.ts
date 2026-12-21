import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { createEngineRegistry, parseModelLayout, type DiffResult } from "@grain/core";
import { carryCriteria, emptyTrd, layoutBlock, parsePrd, renderTrd } from "@grain/core/documents";
import {
  approveGate,
  createIssue,
  evidenceReady,
  latestFindings,
  sensitiveScanRefusal,
  MIGRATIONS,
  recordDiffResults,
  recordTestResults,
  requestRun,
  runFinished,
  runMigrations,
  runStarted,
  saveDraft,
  type SqlClient,
} from "@grain/db";
import { lakeflowEngine, QUERY_END, QUERY_START } from "@grain/engine-lakeflow";
import type { SpecRepo } from "@grain/github";
import { parse } from "yaml";
import { beforeEach, describe, expect, it } from "vitest";
import { sensitiveDataAgent } from "./agents/sensitive-data.ts";
import { runAgent, type RunnerDeps } from "./runner.ts";

const ANA = "ana@example.com";
const root = join(import.meta.dirname, "../..");
const examples = join(root, "examples/sample-issue");
const LAYOUT = parseModelLayout(parse(readFileSync(join(examples, "layout.yml"), "utf8"))).layout!;
const PRD = parsePrd(readFileSync(join(examples, "prd.md"), "utf8")).prd;
const QUERY = readFileSync(join(examples, "query.sql"), "utf8")
  .split("\n")
  .filter((l) => !l.startsWith("--"))
  .join("\n")
  .trim();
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
const DEFINITION = readFileSync(
  join(root, "examples/analytics-repo/.grain/agents/sensitive-data.md"),
  "utf8",
);
const BRANCH = "grain/gr-1";
const PIPELINE = `pipelines/${LAYOUT.name}.sql`;
const TESTS = `tests/models/${LAYOUT.name}.sql`;

let client: SqlClient;
let issueId: number;
let files: Map<string, { content: string; sha: string }>;
let defaultBranch: Record<string, string>;
// The counts the warehouse answers for the value scan, by column position after `scanned`.
let counts: number[];
let statements: string[];

const repo: SpecRepo = {
  readFile: async (p, branch) => files.get(`${branch}:${p}`) ?? null,
  listFiles: async () => [],
  ensureBranch: async () => ({ created: false }),
  writeFile: async () => {
    throw new Error("The scan never writes to the repo.");
  },
};

const deps = (): RunnerDeps => ({
  db: client,
  repo: {
    label: "acme/analytics@main",
    readFile: async (p: string) => defaultBranch[p] ?? null,
    listFolders: async (dir: string) => [
      ...new Set(
        Object.keys(defaultBranch)
          .filter((k) => k.startsWith(`${dir}/`))
          .map((k) => `${dir}/${k.slice(dir.length + 1).split("/")[0]}`)
          .filter((p) => !p.endsWith(".md")),
      ),
    ],
  },
  workspace: {
    call: async <T>(_m: string, path: string, body?: unknown): Promise<T> => {
      if (path === "/api/2.0/sql/warehouses")
        return { warehouses: [{ id: "1807b65354242948", name: "serverless-starter" }] } as T;
      if (path === "/api/2.0/sql/statements") {
        statements.push(String((body as { statement: string }).statement));
        return {
          statement_id: "s",
          status: { state: "SUCCEEDED" },
          result: { data_array: [[500, ...counts]] },
        } as T;
      }
      throw new Error(`unexpected ${path}`);
    },
  },
  model: null,
  specs: repo,
  agents: new Map([["sensitive-data", sensitiveDataAgent]]),
  engines: createEngineRegistry([lakeflowEngine]),
});

/** The files the build agent would have committed for the sample layout. */
async function committed(): Promise<{ pipeline: string; tests: string }> {
  const paths = { pipelines: "pipelines", modelTests: "tests/models", resources: "resources" };
  const scaffolded = await lakeflowEngine.scaffold(
    { paths, files: { readFile: async () => null, listFiles: async () => [] } },
    LAYOUT,
  );
  const pipeline = scaffolded
    .find((f) => f.path === PIPELINE)!
    .content.replace(
      new RegExp(`${QUERY_START}[\\s\\S]*${QUERY_END}`),
      () => `${QUERY_START}\n${QUERY}\n${QUERY_END}`,
    );
  return { pipeline, tests: scaffolded.find((f) => f.path === TESTS)!.content };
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
  const { pipeline, tests } = await committed();
  files = new Map([
    [`${BRANCH}:${PIPELINE}`, { content: pipeline, sha: "p1" }],
    [`${BRANCH}:${TESTS}`, { content: tests, sha: "t1" }],
  ]);
  defaultBranch = {
    ".grain/grain.yml": GRAIN_YML,
    ".grain/agents/sensitive-data.md": DEFINITION,
  };
  counts = [];
  statements = [];
});

const asset = { kind: "model" as const, name: LAYOUT.name, path: PIPELINE };
const finished = async (agent: string) => {
  const run = await requestRun(client, { issueId, agent, requestedBy: ANA });
  await runStarted(client, run.id, agent);
  if (agent === "test")
    await recordTestResults(client, {
      agentRunId: run.id,
      issueId,
      agent,
      target: "workspace.grain_dev_gr_1",
      results: PRD.requirements.map((r) => ({ name: `t_${r.id}`, asset, requirementId: r.id, passed: true })),
      outcome: {},
    });
  if (agent === "data-diff")
    await recordDiffResults(client, {
      agentRunId: run.id,
      issueId,
      agent,
      baseTarget: "workspace.grain_dev_gr_1_base",
      target: "workspace.grain_dev_gr_1",
      results: [{ asset, status: "new" } as DiffResult],
      outcome: {},
    });
  await runFinished(client, run.id, agent, { ok: true, summary: "Done" });
};
const ready = async () => {
  await approveGate(client, issueId, "prd_signoff", ANA, "", {
    requirements: carryCriteria(PRD.requirements),
  });
  await approveGate(client, issueId, "approve_design", ANA, "", {});
  await finished("build");
  await finished("test");
  await finished("data-diff");
};
const start = async () =>
  (await requestRun(client, { issueId, agent: "sensitive-data", requestedBy: ANA })).id;

describe("the sensitive data agent (M5 task 7)", () => {
  it("scans each changed model's columns and first rows, and lets the evidence through when clean", async () => {
    await ready();
    expect(await sensitiveScanRefusal(client, issueId)).toContain("Scan for sensitive data");
    expect((await evidenceReady(client, issueId)).ok).toBe(false);
    const result = await runAgent(deps(), await start());
    expect(result).toEqual({
      ok: true,
      message: `No column in 1 model (${LAYOUT.name}) looks like personal data that is not marked sensitive.`,
    });
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain(
      `FROM (SELECT * FROM \`workspace\`.\`grain_dev_gr_1\`.\`${LAYOUT.name}\` LIMIT 10000)`,
    );
    expect(await sensitiveScanRefusal(client, issueId)).toBeNull();
    expect((await evidenceReady(client, issueId)).ok).toBe(true);

    // A new build makes the scan stale.
    await finished("build");
    expect(await sensitiveScanRefusal(client, issueId)).toContain("has run on the latest build");
  });

  it("records a finding for values that look like personal data, and holds the evidence back", async () => {
    await ready();
    const text = LAYOUT.columns.filter((c) => c.type === "STRING");
    // The second rule (email) of the first text column matches 12 values.
    counts = text.flatMap(() => [0, 0, 0]);
    counts[1] = 12;
    const result = await runAgent(deps(), await start());
    expect(result).toMatchObject({
      ok: true,
      message: expect.stringContaining("1 column looks like personal data"),
    });
    const scan = await latestFindings(client, issueId, "sensitive-data", "sensitive_data");
    expect(scan!.findings).toEqual([
      expect.objectContaining({
        path: PIPELINE,
        rule: "sensitive-data/email",
        message: `${text[0]!.name} has 12 of 500 values scanned that look like an email address, but ${LAYOUT.name}'s sensitivity is ${LAYOUT.sensitivity}.`,
      }),
    ]);
    expect(await sensitiveScanRefusal(client, issueId)).toContain(
      "found a column that looks like personal data",
    );
  });

  it("does not flag a model marked restricted, and waits for the data diff", async () => {
    const restricted = files
      .get(`${BRANCH}:${PIPELINE}`)!
      .content.replace(`'grain.sensitivity' = '${LAYOUT.sensitivity}'`, "'grain.sensitivity' = 'restricted'");
    files.set(`${BRANCH}:${PIPELINE}`, { content: restricted, sha: "p2" });
    expect(await runAgent(deps(), await start())).toMatchObject({ ok: false });
    await ready();
    counts = LAYOUT.columns.flatMap(() => [9, 9, 9]);
    expect(await runAgent(deps(), await start())).toMatchObject({ ok: true });
    expect((await latestFindings(client, issueId, "sensitive-data", "sensitive_data"))!.findings).toEqual([]);
  });
});
