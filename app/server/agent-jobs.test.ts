import type { AddressInfo } from "node:net";
import {
  approveGate,
  askQuestions,
  createIssue,
  getRun,
  recordDiffResults,
  recordFindingFix,
  recordFindings,
  recordTestResults,
  requestRun,
  runFinished,
  runStarted,
  settleQuestions,
  type SqlClient,
} from "@grain/db";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ApiError,
  ensureAgentJob,
  jobSettings,
  readRunnerSettings,
  reconcileRuns,
  startAgentRun,
  workerVersion,
  workspaceApi,
  type Api,
} from "./agent-jobs.ts";
import { registerAgentRoutes, type RunnerState } from "./agents-api.ts";
import { memoryDatabase } from "./testing.ts";

const ANA = "ana@example.com";
const SP = "2b3e3624-app";
const SETTINGS = {
  lakebaseEndpoint: "projects/grain/branches/production/endpoints/primary",
  pgHost: "instance.database.cloud.databricks.com",
  pgDatabase: "databricks_postgres",
  analyticsRepo: "acme/analytics",
  githubClientId: "Iv23liABCDEFGH",
  githubInstallationId: "123",
  secretScope: "grain",
  githubKeySecret: "github-app-private-key",
  modelEndpoint: "databricks-gpt-oss-120b",
};
const FILES = [
  { name: "run.py", content: Buffer.from("print(1)\n") },
  { name: "worker.js", content: Buffer.from("console.log(1)\n") },
];

/** A fake workspace that records calls and answers the few the runner makes. */
function fakeWorkspace() {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const jobs = new Map<number, unknown>();
  const jobRuns = new Map<
    number,
    { status: { state: string; termination_details?: { code: string; message: string } } }
  >();
  let nextRun = 900;
  let failRunNow = false;
  const api: Api = async <T>(method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body });
    if (path === "/api/2.0/preview/scim/v2/Me") return { userName: SP } as T;
    if (path === "/api/2.0/workspace/mkdirs" || path === "/api/2.0/workspace/import") return {} as T;
    if (path.startsWith("/api/2.2/jobs/list"))
      return { jobs: [...jobs.keys()].map((job_id) => ({ job_id })) } as T;
    if (path === "/api/2.2/jobs/create") {
      jobs.set(77, body);
      return { job_id: 77 } as T;
    }
    if (path === "/api/2.2/jobs/reset") {
      const b = body as { job_id: number; new_settings: unknown };
      jobs.set(b.job_id, b.new_settings);
      return {} as T;
    }
    if (path === "/api/2.2/jobs/run-now") {
      if (failRunNow)
        throw new ApiError(400, "QUOTA_EXCEEDED", "POST /api/2.2/jobs/run-now: HTTP 400 too many runs");
      const id = nextRun++;
      jobRuns.set(id, { status: { state: "QUEUED" } });
      return { run_id: id } as T;
    }
    const get = /^\/api\/2\.2\/jobs\/runs\/get\?run_id=(\d+)$/.exec(path);
    if (get) {
      const run = jobRuns.get(Number(get[1]));
      if (!run) throw new ApiError(400, "INVALID_PARAMETER_VALUE", `Run ${get[1]} does not exist.`);
      return run as T;
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { api, calls, jobs, jobRuns, failRunNow: (v: boolean) => (failRunNow = v) };
}

let client: SqlClient;
let issueId: number;
beforeEach(async () => {
  ({ client } = await memoryDatabase());
  issueId = (await createIssue(client, ANA, "acme/analytics", { title: "Mart", kind: "model" })).id;
});

describe("the agent runner's job", () => {
  it("uploads the worker to a folder named by its contents and creates the job once, then updates it", async () => {
    const ws = fakeWorkspace();
    const first = await ensureAgentJob(ws.api, FILES, SETTINGS);
    expect(first.workerDir).toBe(`/Workspace/Users/${SP}/.grain/worker/${workerVersion(FILES)}`);
    expect(ws.calls.filter((c) => c.path === "/api/2.0/workspace/import").map((c) => c.body)).toEqual([
      {
        path: `${first.workerDir}/run.py`,
        format: "RAW",
        overwrite: true,
        content: Buffer.from("print(1)\n").toString("base64"),
      },
      {
        path: `${first.workerDir}/worker.js`,
        format: "RAW",
        overwrite: true,
        content: Buffer.from("console.log(1)\n").toString("base64"),
      },
    ]);
    expect(ws.jobs.get(77)).toEqual(jobSettings({ ...SETTINGS, workerDir: first.workerDir }));

    const changed = [FILES[0]!, { name: "worker.js", content: Buffer.from("console.log(2)\n") }];
    const second = await ensureAgentJob(ws.api, changed, SETTINGS);
    expect(second.jobId).toBe(77);
    expect(second.workerDir).not.toBe(first.workerDir);
    expect(ws.calls.filter((c) => c.path === "/api/2.2/jobs/create")).toHaveLength(1);
    expect(ws.jobs.get(77)).toEqual(jobSettings({ ...SETTINGS, workerDir: second.workerDir }));
  });

  it("passes only the run id as a job parameter and names the key rather than including it", () => {
    const s = jobSettings({ ...SETTINGS, workerDir: "/w" });
    expect(s.parameters).toEqual([{ name: "run_id", default: "0" }]);
    expect(s.tasks[0]!.spark_python_task).toEqual({
      python_file: "/w/run.py",
      parameters: [
        "{{job.parameters.run_id}}",
        SETTINGS.lakebaseEndpoint,
        SETTINGS.pgHost,
        SETTINGS.pgDatabase,
        "acme/analytics",
        "Iv23liABCDEFGH",
        "123",
        "grain",
        "github-app-private-key",
        "databricks-gpt-oss-120b",
      ],
    });
  });

  it("reads its settings from the app's environment and names what is missing", () => {
    expect(readRunnerSettings({ PGHOST: "h" })).toEqual({
      ok: false,
      missing: [
        "LAKEBASE_ENDPOINT",
        "PGDATABASE",
        "GRAIN_ANALYTICS_REPO",
        "GRAIN_GITHUB_APP_CLIENT_ID",
        "GRAIN_GITHUB_APP_INSTALLATION_ID",
      ],
    });
    const env = {
      LAKEBASE_ENDPOINT: SETTINGS.lakebaseEndpoint,
      PGHOST: SETTINGS.pgHost,
      PGDATABASE: SETTINGS.pgDatabase,
      GRAIN_ANALYTICS_REPO: "acme/analytics",
      GRAIN_GITHUB_APP_CLIENT_ID: "Iv23liABCDEFGH",
      GRAIN_GITHUB_APP_INSTALLATION_ID: "123",
      GRAIN_MODEL_ENDPOINT: "databricks-gpt-oss-120b",
    };
    expect(readRunnerSettings(env)).toEqual({ ok: true, settings: SETTINGS });
    expect(readRunnerSettings({ ...env, GRAIN_SECRET_SCOPE: "other" })).toMatchObject({
      settings: { secretScope: "other" },
    });
  });

  it("starts a run: records it, starts the job with the run id, and records the job run", async () => {
    const ws = fakeWorkspace();
    const run = await startAgentRun(client, ws.api, 77, { issueId, agent: "smoke", requestedBy: ANA });
    expect(run).toMatchObject({ status: "queued", jobRunId: 900, requestedBy: ANA });
    expect(ws.calls.at(-1)).toEqual({
      method: "POST",
      path: "/api/2.2/jobs/run-now",
      body: { job_id: 77, job_parameters: { run_id: String(run.id) } },
    });
  });

  it("fails the run with the reason when its job cannot start", async () => {
    const ws = fakeWorkspace();
    ws.failRunNow(true);
    const run = await startAgentRun(client, ws.api, 77, { issueId, agent: "smoke", requestedBy: ANA });
    expect(run).toMatchObject({ status: "failed", error: expect.stringContaining("too many runs") });
  });

  it("fails runs whose job ended or vanished without a result, and leaves the rest", async () => {
    const ws = fakeWorkspace();
    const ended = await startAgentRun(client, ws.api, 77, { issueId, agent: "smoke", requestedBy: ANA });
    const waiting = await startAgentRun(client, ws.api, 77, { issueId, agent: "smoke", requestedBy: ANA });
    ws.jobRuns.set(ended.jobRunId!, {
      status: {
        state: "TERMINATED",
        termination_details: { code: "RUN_EXECUTION_ERROR", message: "Task agent failed" },
      },
    });
    expect(await reconcileRuns(client, ws.api)).toEqual([ended.id]);
    expect((await getRun(client, ended.id))!.error).toContain(
      "ended (RUN_EXECUTION_ERROR: Task agent failed)",
    );
    expect((await getRun(client, waiting.id))!.status).toBe("queued");

    ws.jobRuns.delete(waiting.jobRunId!);
    expect(await reconcileRuns(client, ws.api)).toEqual([waiting.id]);
    expect((await getRun(client, waiting.id))!.error).toContain("no longer exists");
  });

  it("fails a run that never reached its job after five minutes", async () => {
    const run = await requestRun(client, { issueId, agent: "smoke", requestedBy: ANA });
    const ws = fakeWorkspace();
    expect(await reconcileRuns(client, ws.api, Date.now() + 60_000)).toEqual([]);
    expect(await reconcileRuns(client, ws.api, Date.now() + 6 * 60_000)).toEqual([run.id]);
  });

  it("turns the workspace's error answers into ApiErrors with the code", async () => {
    const api = workspaceApi(
      async () =>
        new Response(JSON.stringify({ error_code: "PERMISSION_DENIED", message: "no" }), { status: 403 }),
    );
    await expect(api("GET", "/x")).rejects.toMatchObject({ status: 403, code: "PERMISSION_DENIED" });
    const thrown = workspaceApi(async () => {
      throw Object.assign(new Error("boom"), { statusCode: 500 });
    });
    await expect(thrown("GET", "/x")).rejects.toMatchObject({ status: 500 });
  });
});

describe("agent runs API", () => {
  let base: string;
  let close: () => void;
  let runner: RunnerState;
  let ws: ReturnType<typeof fakeWorkspace>;

  beforeEach(async () => {
    runner = { state: "ready", jobId: 77 };
    ws = fakeWorkspace();
    const app = express();
    app.use(express.json());
    registerAgentRoutes(app, { db: client, databaseReady: () => true, runner: () => runner, api: ws.api });
    const server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterEach(() => close());

  const call = async (method: string, path: string, user: string | null = ANA, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(user ? { "x-forwarded-email": user } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  it("starts a run as the signed-in person and lists it", async () => {
    expect(await call("POST", "/api/issues/GR-1/agents/smoke/runs")).toMatchObject({
      status: 202,
      body: { agent: "smoke", status: "queued", requestedBy: ANA },
    });
    expect((await call("GET", "/api/issues/GR-1/agents")).body).toMatchObject({
      runner: { state: "ready" },
      runs: [{ agent: "smoke", status: "queued" }],
    });
  });

  it("runs one agent at a time on an issue", async () => {
    await call("POST", "/api/issues/GR-1/agents/smoke/runs");
    expect(await call("POST", "/api/issues/GR-1/agents/smoke/runs")).toMatchObject({ status: 409 });
  });

  it("refuses when signed out, for unknown issues and agent names, and while the runner is not ready", async () => {
    expect((await call("POST", "/api/issues/GR-1/agents/smoke/runs", null)).status).toBe(401);
    expect((await call("POST", "/api/issues/GR-9/agents/smoke/runs")).status).toBe(404);
    expect((await call("POST", "/api/issues/GR-1/agents/Smoke!/runs")).status).toBe(404);
    runner = { state: "unavailable", reason: "PGHOST is not set" };
    expect(await call("POST", "/api/issues/GR-1/agents/smoke/runs")).toMatchObject({
      status: 503,
      body: { error: expect.stringContaining("PGHOST is not set") },
    });
    expect((await call("GET", "/api/issues/GR-1/agents")).body.runner).toEqual(runner);
  });

  it("reports a job that could not start as a failed run", async () => {
    ws.failRunNow(true);
    expect(await call("POST", "/api/issues/GR-1/agents/smoke/runs")).toMatchObject({
      status: 502,
      body: { run: { status: "failed" } },
    });
  });

  it("will not start the requirements agent on a signed-off PRD", async () => {
    await approveGate(client, issueId, "prd_signoff", ANA, "", { requirements: [] });
    expect(await call("POST", "/api/issues/GR-1/agents/requirements/runs")).toMatchObject({
      status: 409,
      body: { error: expect.stringContaining("The PRD is signed off") },
    });
    expect((await call("POST", "/api/issues/GR-1/agents/smoke/runs")).status).toBe(202);
  });

  it("starts the design agent only on a signed-off PRD whose design is not approved", async () => {
    expect(await call("POST", "/api/issues/GR-1/agents/design/runs")).toMatchObject({
      status: 409,
      body: { error: "Sign off the PRD first: the design agent starts from a signed-off PRD." },
    });
    await approveGate(client, issueId, "prd_signoff", ANA, "", { requirements: [] });
    await approveGate(client, issueId, "approve_design", ANA, "", {});
    expect((await call("POST", "/api/issues/GR-1/agents/design/runs")).body.error).toContain(
      "The design is approved",
    );
  });

  it("starts the build agent only once the design is approved", async () => {
    expect(await call("POST", "/api/issues/GR-1/agents/build/runs")).toMatchObject({
      status: 409,
      body: { error: "Approve the design first: the build agent builds from an approved design." },
    });
    await approveGate(client, issueId, "approve_design", ANA, "", {});
    expect((await call("POST", "/api/issues/GR-1/agents/build/runs")).status).toBe(202);
  });

  it("starts the test agent only once the design is approved and the latest build succeeded", async () => {
    expect((await call("POST", "/api/issues/GR-1/agents/test/runs")).body.error).toBe(
      "Approve the design first: the test agent tests what was built from an approved design.",
    );
    await approveGate(client, issueId, "approve_design", ANA, "", {});
    expect((await call("POST", "/api/issues/GR-1/agents/test/runs")).body.error).toBe(
      "Nothing has been built for this issue yet. Build with the agent first.",
    );
    const build = await requestRun(client, { issueId, agent: "build", requestedBy: ANA });
    await runStarted(client, build.id, "build");
    await runFinished(client, build.id, "build", { ok: false, error: "No" });
    expect((await call("POST", "/api/issues/GR-1/agents/test/runs")).body.error).toBe(
      "The latest build did not succeed. Build with the agent first; the test agent tests a successful build.",
    );
    const again = await requestRun(client, { issueId, agent: "build", requestedBy: ANA });
    await runStarted(client, again.id, "build");
    await runFinished(client, again.id, "build", { ok: true, summary: "Built" });
    expect((await call("POST", "/api/issues/GR-1/agents/test/runs")).status).toBe(202);
  });

  it("shows the newest test run's results and how they cover the signed-off requirements", async () => {
    expect((await call("GET", "/api/issues/GR-1/tests")).body).toEqual({ run: null, coverage: null });
    await approveGate(client, issueId, "prd_signoff", ANA, "", {
      requirements: [
        { id: "R1", text: "Keys", acceptance: "" },
        { id: "R2", text: "Counts", acceptance: "" },
      ],
    });
    const run = await requestRun(client, { issueId, agent: "test", requestedBy: ANA });
    const asset = { kind: "model" as const, name: "mart_x", path: "pipelines/mart_x.sql" };
    await recordTestResults(client, {
      agentRunId: run.id,
      issueId,
      agent: "test",
      target: "workspace.grain_dev_gr_1",
      results: [
        { name: "pk", asset, requirementId: "R1", passed: true, failingRows: 0, detail: "keys" },
        { name: "odd", asset, requirementId: "R7", passed: false, failingRows: 2, detail: "2 rows" },
      ],
      outcome: {},
    });
    const { status, body } = await call("GET", "/api/issues/GR-1/tests");
    expect(status).toBe(200);
    expect(body).toMatchObject({
      run: {
        agentRunId: run.id,
        target: "workspace.grain_dev_gr_1",
        results: [{ name: "pk" }, { name: "odd" }],
      },
      coverage: {
        total: 2,
        passed: 1,
        uncovered: ["R2"],
        unmapped: [{ name: "odd", requirementId: "R7" }],
        ok: false,
      },
    });
    expect((await call("GET", "/api/issues/GR-1/tests", null)).status).toBe(401);
  });

  it("starts the data diff only once the design is approved and the latest tests passed", async () => {
    expect((await call("POST", "/api/issues/GR-1/agents/data-diff/runs")).body.error).toBe(
      "Approve the design first: the data diff compares what was built from an approved design.",
    );
    await approveGate(client, issueId, "approve_design", ANA, "", {});
    await approveGate(client, issueId, "prd_signoff", ANA, "", {
      requirements: [{ id: "R1", text: "Keys", acceptance: "" }],
    });
    expect((await call("POST", "/api/issues/GR-1/agents/data-diff/runs")).body.error).toBe(
      "Run the tests first: the data diff runs once the tests pass.",
    );
    const run = await requestRun(client, { issueId, agent: "test", requestedBy: ANA });
    await runStarted(client, run.id, "test");
    await recordTestResults(client, {
      agentRunId: run.id,
      issueId,
      agent: "test",
      target: "workspace.grain_dev_gr_1",
      results: [
        {
          name: "pk",
          asset: { kind: "model", name: "mart_x", path: "pipelines/mart_x.sql" },
          requirementId: "R1",
          passed: true,
        },
      ],
      outcome: {},
    });
    await runFinished(client, run.id, "test", { ok: true, summary: "All passed" });
    expect((await call("GET", "/api/issues/GR-1/diff")).body).toEqual({ blocked: null, run: null });
    expect((await call("POST", "/api/issues/GR-1/agents/data-diff/runs")).status).toBe(202);
  });

  it("starts the standards agent only once the design is approved and the data diff has run", async () => {
    expect((await call("POST", "/api/issues/GR-1/agents/standards/runs")).body.error).toBe(
      "Approve the design first: the standards agent checks what was built from an approved design.",
    );
    await approveGate(client, issueId, "approve_design", ANA, "", {});
    expect((await call("POST", "/api/issues/GR-1/agents/standards/runs")).body.error).toBe(
      "Build with the agent first: the standards are checked once a build succeeds.",
    );
  });

  it("starts the fix agent only once the design is approved and a check has left findings open", async () => {
    expect((await call("POST", "/api/issues/GR-1/agents/fix/runs")).body.error).toBe(
      "Approve the design first: the fix agent changes what was built from an approved design.",
    );
    await approveGate(client, issueId, "approve_design", ANA, "", {});
    expect((await call("POST", "/api/issues/GR-1/agents/fix/runs")).body.error).toBe(
      "There is nothing to fix: no check since the latest build has findings left open. Check the standards first.",
    );
    const run = await requestRun(client, { issueId, agent: "standards", requestedBy: ANA });
    await runStarted(client, run.id, "standards");
    await recordFindings(client, {
      agentRunId: run.id,
      issueId,
      agent: "standards",
      gate: "standards",
      findings: [
        {
          assetKind: "model",
          assetName: "mart_x",
          path: "pipelines/mart_x.sql",
          line: 12,
          rule: "sql-style/keywords-upper",
          quote: "select a,",
          message: "select is lower case.",
          fix: "",
        },
      ],
      outcome: {},
    });
    await runFinished(client, run.id, "standards", { ok: true, summary: "1 finding" });
    expect((await call("POST", "/api/issues/GR-1/agents/fix/runs")).status).toBe(202);
  });

  it("removes an issue's dev build only once the issue is done", async () => {
    expect((await call("POST", "/api/issues/GR-1/agents/cleanup/runs")).body.error).toBe(
      "The issue is not done: its dev schemas are removed when it closes.",
    );
    await client.query("update grain.issue set stage = 'done' where id = $1", [issueId]);
    expect((await call("POST", "/api/issues/GR-1/agents/cleanup/runs")).status).toBe(202);
  });

  it("reviews only an issue with a pull request", async () => {
    expect((await call("POST", "/api/issues/GR-1/agents/reviewer/runs")).body.error).toBe(
      "The issue has no pull request yet: accept the evidence and open it from Verify first.",
    );
  });

  it("shows the newest data diff with a summary of each model", async () => {
    expect((await call("GET", "/api/issues/GR-1/diff")).body).toEqual({
      blocked: "Approve the design first: the data diff compares what was built from an approved design.",
      run: null,
    });
    const run = await requestRun(client, { issueId, agent: "data-diff", requestedBy: ANA });
    await recordDiffResults(client, {
      agentRunId: run.id,
      issueId,
      agent: "data-diff",
      baseTarget: "workspace.grain_dev_gr_1_base",
      target: "workspace.grain_dev_gr_1",
      results: [
        {
          asset: { kind: "model", name: "mart_x", path: "pipelines/mart_x.sql" },
          status: "compared",
          keys: ["k"],
          baseRows: 3,
          issueRows: 3,
          added: 0,
          removed: 0,
          changed: 1,
          unchanged: 2,
          duplicateKeys: { base: 0, issue: 0 },
          columns: [{ name: "n", changed: 1, baseTotal: 5, issueTotal: 7, on: "both" }],
          periodColumn: null,
          periods: [],
          examples: { added: [], removed: [], changed: ["k=1"], duplicate: [] },
        },
      ],
      outcome: {},
    });
    expect((await call("GET", "/api/issues/GR-1/diff")).body.run).toMatchObject({
      agentRunId: run.id,
      baseTarget: "workspace.grain_dev_gr_1_base",
      results: [
        { changed: 1, summary: "mart_x: 3 rows on both sides; 1 changed, all in n, total 5 → 7 (+2)." },
      ],
    });
  });

  it("shows the newest successful standards check's findings, and why a new one cannot start", async () => {
    expect((await call("GET", "/api/issues/GR-1/standards")).body).toEqual({
      blocked: "Approve the design first: the standards agent checks what was built from an approved design.",
      fixBlocked: "Approve the design first: the fix agent changes what was built from an approved design.",
      run: null,
    });
    const run = await requestRun(client, { issueId, agent: "standards", requestedBy: ANA });
    await runStarted(client, run.id, "standards");
    await recordFindings(client, {
      agentRunId: run.id,
      issueId,
      agent: "standards",
      gate: "standards",
      findings: [
        {
          assetKind: "model",
          assetName: "mart_x",
          path: "pipelines/mart_x.sql",
          line: 12,
          rule: "sql-style/keywords-upper",
          quote: "select a,",
          message: "select is lower case.",
          fix: "Write SELECT.",
        },
      ],
      outcome: {},
    });
    // A run counts once it has succeeded.
    expect((await call("GET", "/api/issues/GR-1/standards")).body.run).toBeNull();
    await runFinished(client, run.id, "standards", { ok: true, summary: "1 finding" });
    expect((await call("GET", "/api/issues/GR-1/standards")).body.run).toMatchObject({
      agentRunId: run.id,
      gate: "standards",
      findings: [
        {
          path: "pipelines/mart_x.sql",
          line: 12,
          rule: "sql-style/keywords-upper",
          fix: "Write SELECT.",
          handled: null,
        },
      ],
    });
    // Once the fix agent has handled a finding, the panel shows what it did.
    type Body = { run: { findings: { id: number; handled: unknown }[] } };
    const standards = async () => (await call("GET", "/api/issues/GR-1/standards")).body as Body;
    const findingId = (await standards()).run.findings[0]!.id;
    const fix = await requestRun(client, { issueId, agent: "fix", requestedBy: ANA });
    await recordFindingFix(client, {
      findingId,
      agentRunId: fix.id,
      issueId,
      agent: "fix",
      outcome: "applied",
      commitSha: "abc1234def",
      detail: "Replaced line 12.",
    });
    expect((await standards()).run.findings[0]!.handled).toEqual({
      outcome: "applied",
      commitSha: "abc1234def",
      detail: "Replaced line 12.",
      agentRunId: fix.id,
    });
  });

  it("lists an agent's questions and takes answers from the signed-in person until a run settles them", async () => {
    const run = await requestRun(client, { issueId, agent: "requirements", requestedBy: ANA });
    const [q] = await askQuestions(client, run, ["Median or average?"]);
    expect((await call("GET", "/api/issues/GR-1/questions")).body).toMatchObject({
      questions: [{ question: "Median or average?", answer: null }],
    });
    expect(
      await call("PUT", `/api/issues/GR-1/questions/${q!.id}`, ANA, { answer: " Median " }),
    ).toMatchObject({
      status: 200,
      body: { answer: "Median", answeredBy: ANA },
    });
    expect((await call("PUT", `/api/issues/GR-1/questions/${q!.id}`, ANA, { answer: "" })).status).toBe(400);
    expect((await call("PUT", `/api/issues/GR-1/questions/999`, ANA, { answer: "x" })).status).toBe(404);
    expect((await call("PUT", `/api/issues/GR-1/questions/${q!.id}`, null, { answer: "x" })).status).toBe(
      401,
    );
    await settleQuestions(client, run.id, [q!.id]);
    expect(
      (await call("PUT", `/api/issues/GR-1/questions/${q!.id}`, ANA, { answer: "Average" })).status,
    ).toBe(409);
  });
});
