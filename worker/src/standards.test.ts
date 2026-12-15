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
  latestFindings,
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
import { standardsAgent } from "./agents/standards.ts";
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
  "# Standards agent\n\n## Trigger\nAsked.\n\n## Input\nThe code.\n\n## Action\nChecks it.\n\n## Output\nFindings.\n\n## Handoff\nFix agent.\n";
const BRANCH = "grain/gr-1";
const PIPELINE = `pipelines/${LAYOUT.name}.sql`;
const TESTS = `tests/models/${LAYOUT.name}.sql`;

let client: SqlClient;
let issueId: number;
let files: Map<string, { content: string; sha: string }>;
let defaultBranch: Record<string, string>;
let prompts: CompletionRequest[];
let replies: string[];

const model: ModelProvider = {
  id: "fake",
  async complete(req) {
    prompts.push(req);
    return { text: replies.shift() ?? "nothing", model: "fake-model" };
  },
};

const repo: SpecRepo = {
  readFile: async (p, branch) => files.get(`${branch}:${p}`) ?? null,
  listFiles: async () => [],
  ensureBranch: async () => ({ created: false }),
  writeFile: async () => {
    throw new Error("The standards agent never writes to the repo.");
  },
};

const deps = (withModel = true): RunnerDeps => ({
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
    call: async () => {
      throw new Error("The standards agent never reaches the workspace.");
    },
  },
  model: withModel ? model : null,
  specs: repo,
  agents: new Map([["standards", standardsAgent]]),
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
    ".grain/agents/standards.md": DEFINITION,
    ".grain/skills/sql-style/SKILL.md": SKILL,
  };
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
const start = async () => (await requestRun(client, { issueId, agent: "standards", requestedBy: ANA })).id;

/** The line of the pipeline file that holds some text, for a finding the model would report. */
const lineOf = (content: string, text: string) => content.split("\n").findIndex((l) => l.includes(text)) + 1;
const finding = (over: Record<string, unknown> = {}) => ({
  file: PIPELINE,
  line: lineOf(files.get(`${BRANCH}:${PIPELINE}`)!.content, "SELECT"),
  quote: "SELECT",
  rule: "sql-style/table-aliases",
  message: "A table has no alias.",
  fix: "Add AS fc.",
  ...over,
});
const reply = (findings: unknown[]) => JSON.stringify({ findings });

describe("the standards agent", () => {
  it("checks each model's files against the skills on the default branch and records its findings", async () => {
    await ready();
    replies = [reply([finding()])];
    const runId = await start();
    const result = await runAgent(deps(), runId);
    expect(result).toEqual({
      ok: true,
      message: expect.stringMatching(
        /^1 finding against 1 rule \(sql-style\/table-aliases\) in 2 files on grain\/gr-1, checked against 9 rules in sql-style\. pipelines\/mart_payer_adjudication_monthly\.sql:\d+ \(sql-style\/table-aliases\) A table has no alias\.$/,
      ),
    });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.user).toContain("Rule sql-style/keywords-upper:");
    expect(prompts[0]!.user).toContain(`File ${PIPELINE}:`);
    expect(prompts[0]!.user).toContain(`File ${TESTS}:`);
    const stored = await latestFindings(client, issueId, "standards", "standards");
    expect(stored?.agentRunId).toBe(runId);
    expect(stored?.findings).toEqual([
      expect.objectContaining({
        assetName: LAYOUT.name,
        path: PIPELINE,
        rule: "sql-style/table-aliases",
        fix: "Add AS fc.",
      }),
    ]);
  });

  it("says so when the files meet every rule, and records that it found nothing", async () => {
    await ready();
    replies = [reply([])];
    const result = await runAgent(deps(), await start());
    expect(result).toEqual({ ok: true, message: "2 files on grain/gr-1 meet all 9 rules in sql-style." });
    expect((await latestFindings(client, issueId, "standards", "standards"))?.findings).toEqual([]);
  });

  it("asks again when a finding does not check out, and leaves out any that still do not", async () => {
    await ready();
    replies = [
      reply([finding({ quote: "not in the file" })]),
      reply([finding(), finding({ rule: "sql-style/made-up" })]),
    ];
    const runId = await start();
    expect((await runAgent(deps(), runId)).ok).toBe(true);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]!.user).toContain('"not in the file" is not on that line or anywhere in the file.');
    expect((await latestFindings(client, issueId, "standards", "standards"))?.findings).toHaveLength(1);
    const { rows } = await client.query<{ payload: { dropped: string[] } }>(
      "select payload from grain.event where agent_run_id = $1 and type = 'findings.recorded'",
      [runId],
    );
    expect(rows[0]!.payload.dropped).toEqual([
      expect.stringContaining("sql-style/made-up is not one of the rules."),
    ]);
  });

  it("fails when the model's replies cannot be used", async () => {
    await ready();
    replies = ["no", "still no"];
    const result = await runAgent(deps(), await start());
    expect(result).toEqual({
      ok: false,
      message: `${LAYOUT.name}: no usable reply after 2 tries: The model's reply was not JSON.`,
    });
    expect(await latestFindings(client, issueId, "standards", "standards")).toBeNull();
  });

  it("waits for the data diff, as Verify's gates run in order", async () => {
    await approveGate(client, issueId, "prd_signoff", ANA, "", {
      requirements: carryCriteria(PRD.requirements),
    });
    await approveGate(client, issueId, "approve_design", ANA, "", {});
    await finished("build");
    await finished("test");
    const result = await runAgent(deps(), await start());
    expect(result).toEqual({
      ok: false,
      message: "Compare with main first: the standards are checked once the data diff has run.",
    });
    expect(prompts).toHaveLength(0);
  });

  it("needs a skill with rules on the default branch, and a model", async () => {
    await ready();
    delete defaultBranch[".grain/skills/sql-style/SKILL.md"];
    const none = await runAgent(deps(), await start());
    expect(none.ok).toBe(false);
    expect(none.message).toContain("There are no standards to check against");
    expect(none.message).toContain(".grain/skills/");
    const noModel = await runAgent(deps(false), await start());
    expect(noModel.message).toBe(
      "No model is configured for the app, so the standards agent cannot read the code. See Setup.",
    );
  });

  it("reads the standards from the default branch, never from the issue's branch", async () => {
    await ready();
    files.set(`${BRANCH}:.grain/skills/sql-style/SKILL.md`, {
      content: "---\nname: sql-style\ndescription: Lax.\n---\n",
      sha: "s",
    });
    replies = [reply([])];
    expect((await runAgent(deps(), await start())).ok).toBe(true);
    expect(prompts[0]!.user).toContain("Rule sql-style/money-decimal:");
  });

  it("needs the model's pipeline file on the branch", async () => {
    await ready();
    files.delete(`${BRANCH}:${PIPELINE}`);
    const result = await runAgent(deps(), await start());
    expect(result).toEqual({
      ok: false,
      message: `${PIPELINE} is not on grain/gr-1. Build with the agent first.`,
    });
  });
});
