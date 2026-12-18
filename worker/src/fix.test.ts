import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  createEngineRegistry,
  parseModelLayout,
  type CompletionRequest,
  type DiffResult,
  type ModelProvider,
} from "@grain/core";
import { carryCriteria, emptyTrd, layoutBlock, parsePrd, renderTrd } from "@grain/core/documents";
import {
  approveGate,
  createIssue,
  MIGRATIONS,
  openFindings,
  recordDiffResults,
  recordFindings,
  recordTestResults,
  requestRun,
  runFinished,
  runMigrations,
  runStarted,
  saveDraft,
  testsGateRefusal,
  type NewFinding,
  type SqlClient,
} from "@grain/db";
import { lakeflowEngine, QUERY_END, QUERY_START } from "@grain/engine-lakeflow";
import type { SpecRepo, WriteRequest } from "@grain/github";
import { parse } from "yaml";
import { beforeEach, describe, expect, it } from "vitest";
import { FIX_AUTHOR, fixAgent } from "./agents/fix.ts";
import { runAgent, type RunnerDeps } from "./runner.ts";

const ANA = "ana@example.com";
const root = join(import.meta.dirname, "../..");
const examples = join(root, "examples/sample-issue");
const LAYOUT = parseModelLayout(parse(readFileSync(join(examples, "layout.yml"), "utf8"))).layout!;
const PRD = parsePrd(readFileSync(join(examples, "prd.md"), "utf8")).prd;
const SKILL = readFileSync(join(root, "examples/analytics-repo/.grain/skills/sql-style/SKILL.md"), "utf8");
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
const DEFINITION =
  "# Fix agent\n\n## Trigger\nAsked.\n\n## Input\nFindings.\n\n## Action\nFixes them.\n\n## Output\nCommits.\n\n## Handoff\nTest agent.\n";
const BRANCH = "grain/gr-1";
const PIPELINE = `pipelines/${LAYOUT.name}.sql`;
const TESTS = `tests/models/${LAYOUT.name}.sql`;

let client: SqlClient;
let issueId: number;
let files: Map<string, { content: string; sha: string }>;
let commits: WriteRequest[];
let statements: string[];
let prompts: CompletionRequest[];
let replies: string[];

const model: ModelProvider = {
  id: "fake",
  async complete(req) {
    prompts.push(req);
    return { text: replies.shift() ?? "nothing", model: "fake-model" };
  },
};

// The warehouse: a query that names a column the layout lacks fails to compile; anything else
// returns the layout's columns.
const workspace = {
  call: async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    if (path === "/api/2.0/sql/warehouses")
      return { warehouses: [{ id: "1807b65354242948", name: "serverless-starter" }] } as T;
    if (path === "/api/2.0/sql/statements") {
      const sql = String((body as { statement: string }).statement);
      statements.push(sql);
      if (sql.includes("no_such_column"))
        return {
          statement_id: "s",
          status: { state: "FAILED", error: { message: "[UNRESOLVED_COLUMN] no_such_column" } },
        } as T;
      return {
        statement_id: "s",
        status: { state: "SUCCEEDED" },
        manifest: { schema: { columns: LAYOUT.columns.map((c) => ({ name: c.name, type_text: c.type })) } },
        result: { data_array: [] },
      } as T;
    }
    throw new Error(`unexpected ${method} ${path}`);
  },
};

const repo: SpecRepo = {
  readFile: async (p, branch) => files.get(`${branch}:${p}`) ?? null,
  listFiles: async () => [],
  ensureBranch: async () => ({ created: false }),
  writeFile: async (req) => {
    if (files.get(`${req.branch}:${req.path}`)?.sha !== req.sha) return { state: "conflict" };
    commits.push(req);
    const sha = `b${commits.length}`;
    files.set(`${req.branch}:${req.path}`, { content: req.content, sha });
    return {
      state: "committed",
      commitSha: `c${commits.length}000000`,
      blobSha: sha,
      commitUrl: "https://x",
    };
  },
};

const deps = (withModel = true): RunnerDeps => ({
  db: client,
  repo: {
    label: "acme/analytics@main",
    readFile: async (p: string) =>
      ({
        ".grain/grain.yml": GRAIN_YML,
        ".grain/agents/fix.md": DEFINITION,
        ".grain/skills/sql-style/SKILL.md": SKILL,
      })[p] ?? null,
    listFolders: async (dir: string) => (dir === ".grain/skills" ? [".grain/skills/sql-style"] : []),
  },
  workspace,
  model: withModel ? model : null,
  specs: repo,
  agents: new Map([["fix", fixAgent]]),
  engines: createEngineRegistry([lakeflowEngine]),
});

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
  files = new Map([
    [`${BRANCH}:${PIPELINE}`, { content: pipeline, sha: "p1" }],
    [`${BRANCH}:${TESTS}`, { content: scaffolded.find((f) => f.path === TESTS)!.content, sha: "t1" }],
  ]);
  commits = [];
  statements = [];
  prompts = [];
  replies = [];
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
  return run.id;
};

const pipeline = () => files.get(`${BRANCH}:${PIPELINE}`)!.content;
/** The line in the query (not the file's header comment, which repeats the layout) that holds the text. */
const lineOf = (text: string) => {
  const all = pipeline().split("\n");
  const from = all.findIndex((l) => l.trim() === QUERY_START);
  return text === QUERY_START ? from + 1 : all.findIndex((l, i) => i > from && l.includes(text)) + 1;
};
const finding = (text: string, over: Partial<NewFinding> = {}): NewFinding => ({
  assetKind: "model",
  assetName: LAYOUT.name,
  path: PIPELINE,
  line: lineOf(text),
  rule: "sql-style/keywords-upper",
  quote: text,
  message: "The function name is not upper case.",
  fix: "Write it in upper case.",
  ...over,
});

/** Design approved, built, tested, compared, and the standards checked with these findings. */
async function checked(findings: NewFinding[]) {
  await approveGate(client, issueId, "prd_signoff", ANA, "", {
    requirements: carryCriteria(PRD.requirements),
  });
  await approveGate(client, issueId, "approve_design", ANA, "", {});
  await finished("build");
  await finished("test");
  await finished("data-diff");
  const run = await requestRun(client, { issueId, agent: "standards", requestedBy: ANA });
  await runStarted(client, run.id, "standards");
  await recordFindings(client, {
    agentRunId: run.id,
    issueId,
    agent: "standards",
    gate: "standards",
    findings,
    outcome: {},
  });
  await runFinished(client, run.id, "standards", { ok: true, summary: "Done" });
}

/** A reply that replaces one line of the pipeline file. */
const edit = (text: string, replacement: string | string[]) => {
  const line = lineOf(text);
  return JSON.stringify({
    start: line,
    end: line,
    lines: Array.isArray(replacement)
      ? replacement
      : [pipeline().split("\n")[line - 1]!.replace(text, replacement)],
  });
};
const start = async () => (await requestRun(client, { issueId, agent: "fix", requestedBy: ANA })).id;
const fixes = async () =>
  (
    await client.query<{ finding_id: number; outcome: string; commit_sha: string | null; detail: string }>(
      "select finding_id, outcome, commit_sha, detail from grain.finding_fix order by id",
    )
  ).rows;

describe("the fix agent", () => {
  it("applies each finding in its own commit, checks the query on the warehouse first, and records it", async () => {
    await checked([finding("date_trunc("), finding("percentile(a.days_to_adjudication, 0.5)")]);
    replies = [
      edit("date_trunc(", "DATE_TRUNC("),
      edit("percentile(a.days_to_adjudication, 0.5)", "PERCENTILE(a.days_to_adjudication, 0.5)"),
    ];
    const runId = await start();
    const result = await runAgent(deps(), runId);
    expect(result).toEqual({
      ok: true,
      message:
        "Applied 2 of 2 findings on grain/gr-1, one commit each; run the tests again, then the gates after them.",
    });
    expect(commits.map((c) => [c.path, c.author, c.message])).toEqual([
      [PIPELINE, FIX_AUTHOR, expect.stringMatching(/^Fix sql-style\/keywords-upper at .+:\d+ \(GR-1\)$/)],
      [PIPELINE, FIX_AUTHOR, expect.any(String)],
    ]);
    expect(pipeline()).toContain("DATE_TRUNC('MONTH'");
    expect(pipeline()).toContain("PERCENTILE(a.days_to_adjudication, 0.5)");
    expect(pipeline()).toContain("percentile(a.days_to_adjudication, 0.9)");
    // Each change was compiled with the layout's columns before it was committed.
    expect(statements.filter((s) => s.includes("AS grain_check LIMIT 0"))).toHaveLength(2);
    // The rule's own words reached the model, fenced as data.
    expect(prompts[0]!.user).toContain(
      "Rule sql-style/keywords-upper: SQL keywords and functions are upper case",
    );
    expect((await fixes()).map((f) => [f.outcome, f.commit_sha])).toEqual([
      ["applied", "c1000000"],
      ["applied", "c2000000"],
    ]);
    const { rows } = await client.query<{ n: number }>(
      "select count(*)::int as n from grain.event where agent_run_id = $1 and type = 'finding.fixed'",
      [runId],
    );
    expect(rows[0]!.n).toBe(2);
    expect(await openFindings(client, issueId)).toEqual([]);
    // The tests ran before the fix, so the gates after them wait for a new test run.
    expect(await testsGateRefusal(client, issueId)).toMatch(
      /^Run the tests again: the fix agent changed the code/,
    );
  });

  it("finds a finding where an earlier fix moved it, and skips one whose text is gone", async () => {
    await checked([
      finding("date_trunc(", { quote: "date_trunc('MONTH', final_adjudication_date)" }),
      finding("percentile(a.days_to_adjudication, 0.5)"),
      finding("percentile(a.days_to_adjudication, 0.9)", { quote: "no longer here" }),
    ]);
    const dateLine = pipeline().split("\n")[lineOf("date_trunc(") - 1]!;
    replies = [
      // Two lines where there was one: every later line moves down by one.
      edit("date_trunc(", ["    -- month of adjudication", dateLine.replace("date_trunc(", "DATE_TRUNC(")]),
    ];
    const percentile = lineOf("percentile(a.days_to_adjudication, 0.5)");
    replies.push(
      JSON.stringify({
        start: percentile + 1,
        end: percentile + 1,
        lines: [pipeline().split("\n")[percentile - 1]!.replace("percentile(", "PERCENTILE(")],
      }),
    );
    const result = await runAgent(deps(), await start());
    expect(result.message).toMatch(/^Applied 2 of 3 findings .* Skipped 1: .*no longer in the file/);
    expect(pipeline()).toContain("PERCENTILE(a.days_to_adjudication, 0.5)");
    expect(prompts[1]!.user).toContain(`Line ${percentile + 1}: percentile(a.days_to_adjudication, 0.5)`);
    expect((await fixes()).map((f) => f.outcome)).toEqual(["applied", "applied", "skipped"]);
  });

  it("asks again when a change breaks the query, then skips the finding without committing", async () => {
    await checked([finding("date_trunc(")]);
    replies = [edit("date_trunc(", "no_such_column("), edit("date_trunc(", "no_such_column(")];
    const result = await runAgent(deps(), await start());
    expect(result.ok).toBe(true);
    expect(result.message).toMatch(/^Applied none of 1 finding .* Skipped 1: .*does not compile/);
    expect(prompts[1]!.user).toContain("The query does not compile: [UNRESOLVED_COLUMN] no_such_column");
    expect(commits).toEqual([]);
    expect((await fixes())[0]).toMatchObject({ outcome: "skipped", commit_sha: null });
    // Nothing changed, so the tests still stand.
    expect(await testsGateRefusal(client, issueId)).toBeNull();
  });

  it("refuses a change to Grain's marker lines, and records the model's reason when it changes nothing", async () => {
    await checked([finding("date_trunc("), finding("percentile(a.days_to_adjudication, 0.9)")]);
    const marker = lineOf(QUERY_START);
    replies = [
      JSON.stringify({ start: marker, end: lineOf("date_trunc("), lines: ["SELECT 1"] }),
      edit("date_trunc(", "DATE_TRUNC("),
      JSON.stringify({ skip: "PERCENTILE is already how the team writes it." }),
    ];
    const result = await runAgent(deps(), await start());
    expect(prompts[1]!.user).toContain("Leave those lines exactly as they are.");
    expect(result.message).toMatch(
      /Applied 1 of 2 findings .* Skipped 1: .*The model changed nothing: PERCENTILE/,
    );
  });

  it("does not start without open findings, or on findings from before the latest build", async () => {
    await checked([finding("date_trunc(")]);
    await finished("build");
    expect(await openFindings(client, issueId)).toEqual([]);
    const result = await runAgent(deps(), await start());
    expect(result).toEqual({ ok: false, message: expect.stringMatching(/^There is nothing to fix/) });
    expect(prompts).toEqual([]);
  });

  it("needs a model", async () => {
    await checked([finding("date_trunc(")]);
    expect((await runAgent(deps(false), await start())).message).toMatch(/^No model is configured/);
  });
});
