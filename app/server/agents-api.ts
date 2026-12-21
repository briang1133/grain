// Agent runs on an issue (issue #24). A signed-in person starts a run; the run, and who asked for
// it, is recorded in Lakebase before its job starts.
import type { Application, NextFunction, Request, Response } from "express";
import { AGENT_NAME, describeDiff, testCoverage, type TestResult } from "@grain/core";
import { parseIssueKey } from "@grain/core/issues";
import { describeDashboardDiff } from "@grain/core/dashboards";
import { describeMetricViewDiff } from "@grain/core/metric-views";
import {
  activeRuns,
  answerQuestion,
  gateApproved,
  getIssue,
  issuePullRequest,
  lastPrdSignOff,
  latestDiffRun,
  latestFindings,
  latestRun,
  latestTestRun,
  testsGateRefusal,
  standardsGateRefusal,
  evidenceRuns,
  SENSITIVE_AGENT,
  fixGateRefusal,
  listQuestions,
  listRuns,
  type SqlClient,
} from "@grain/db";
import { startAgentRun, type Api } from "./agent-jobs.ts";
import { BodyError, requestJson, signedInUser } from "./identity.ts";

export type RunnerState =
  | { state: "starting" }
  | { state: "ready"; jobId: number }
  | { state: "unavailable"; reason: string };

export interface AgentApiDeps {
  db: SqlClient;
  databaseReady: () => boolean;
  runner: () => RunnerState;
  api: Api;
}

/** What a person sees about the runner; the job id is the workspace's business. */
const publicRunner = (r: RunnerState) => (r.state === "ready" ? { state: "ready" as const } : r);

/** Why an agent cannot start on an issue now, or null when it can. */
async function preconditions(db: SqlClient, agent: string, issueId: number): Promise<string | null> {
  if (agent === "requirements" && (await gateApproved(db, issueId, "prd_signoff"))) {
    return "The PRD is signed off, so the agent will not redraft it. Withdraw the sign-off first.";
  }
  if (agent === "build" && !(await gateApproved(db, issueId, "approve_design"))) {
    return "Approve the design first: the build agent builds from an approved design.";
  }
  if (agent === "test") {
    if (!(await gateApproved(db, issueId, "approve_design"))) {
      return "Approve the design first: the test agent tests what was built from an approved design.";
    }
    const build = await latestRun(db, issueId, "build");
    if (build?.status !== "succeeded") {
      return build
        ? "The latest build did not succeed. Build with the agent first; the test agent tests a successful build."
        : "Nothing has been built for this issue yet. Build with the agent first.";
    }
  }
  if (agent === "data-diff") {
    if (!(await gateApproved(db, issueId, "approve_design"))) {
      return "Approve the design first: the data diff compares what was built from an approved design.";
    }
    return testsGateRefusal(db, issueId);
  }
  if (agent === SENSITIVE_AGENT) {
    if (!(await gateApproved(db, issueId, "approve_design"))) {
      return "Approve the design first: the scan checks what was built from an approved design.";
    }
    const ready = await evidenceRuns(db, issueId, "the sensitive data is scanned");
    return ready.ok ? null : ready.reason;
  }
  if (agent === "standards") {
    if (!(await gateApproved(db, issueId, "approve_design"))) {
      return "Approve the design first: the standards agent checks what was built from an approved design.";
    }
    return standardsGateRefusal(db, issueId);
  }
  if (agent === "reviewer" && !(await issuePullRequest(db, issueId))) {
    return "The issue has no pull request yet: accept the evidence and open it from Verify first.";
  }
  if (agent === "cleanup" && (await getIssue(db, issueId))?.stage !== "done") {
    return "The issue is not done: its dev schemas are removed when it closes.";
  }
  if (agent === "fix") {
    if (!(await gateApproved(db, issueId, "approve_design"))) {
      return "Approve the design first: the fix agent changes what was built from an approved design.";
    }
    return fixGateRefusal(db, issueId);
  }
  if (agent === "design") {
    if (!(await gateApproved(db, issueId, "prd_signoff"))) {
      return "Sign off the PRD first: the design agent starts from a signed-off PRD.";
    }
    if (await gateApproved(db, issueId, "approve_design")) {
      return "The design is approved, so the agent will not redraft it. Clear the design approval first.";
    }
  }
  return null;
}

/**
 * Start an agent that Grain starts itself after a person's action, such as the cleanup agent when an
 * issue closes (decision 64) or the reviewer when its pull request opens (decision 66), or say why
 * it did not start. The person's action never waits for it or fails because of it: the Agents panel
 * offers it again.
 */
export async function startFollowUp(
  deps: AgentApiDeps,
  issueId: number,
  user: string,
  agent: string,
): Promise<string | null> {
  const runner = deps.runner();
  if (runner.state !== "ready") return "The agent runner is not ready.";
  const refusal = await preconditions(deps.db, agent, issueId);
  if (refusal) return refusal;
  const active = (await activeRuns(deps.db)).get(issueId);
  if (active) return `The ${active.agent} agent is still working on this issue.`;
  await startAgentRun(deps.db, deps.api, runner.jobId, { issueId, agent, requestedBy: user });
  return null;
}

export const startCleanup = (deps: AgentApiDeps, issueId: number, user: string) =>
  startFollowUp(deps, issueId, user, "cleanup");

export function registerAgentRoutes(app: Application, deps: AgentApiDeps): void {
  const route =
    (handler: (req: Request, res: Response, user: string, issueId: number) => Promise<void>) =>
    (req: Request, res: Response, next: NextFunction): void => {
      const user = signedInUser(req.headers);
      if (!user) {
        res.status(401).json({ error: "Not signed in through the workspace." });
        return;
      }
      if (!deps.databaseReady()) {
        res.status(503).json({ error: "The app database is not ready. Setup shows why." });
        return;
      }
      const id = parseIssueKey(String(req.params.key ?? ""));
      if (id === null) {
        res.status(404).json({ error: "No such issue." });
        return;
      }
      getIssue(deps.db, id)
        .then((issue) => {
          if (!issue) {
            res.status(404).json({ error: "No such issue." });
            return;
          }
          return handler(req, res, user, id);
        })
        .catch((err: unknown) => {
          if (err instanceof BodyError) res.status(err.status).json({ error: err.message });
          else next(err);
        });
    };

  app.get(
    "/api/issues/:key/agents",
    route(async (_req, res, _user, issueId) => {
      res.json({ runner: publicRunner(deps.runner()), runs: await listRuns(deps.db, issueId) });
    }),
  );

  app.post(
    "/api/issues/:key/agents/:agent/runs",
    route(async (req, res, user, issueId) => {
      const agent = String(req.params.agent ?? "");
      if (!AGENT_NAME.test(agent)) {
        res.status(404).json({ error: "No such agent." });
        return;
      }
      const runner = deps.runner();
      if (runner.state !== "ready") {
        res.status(503).json({
          error:
            runner.state === "starting"
              ? "The agent runner is still starting. Try again in a minute."
              : `The agent runner is not available: ${runner.reason}`,
        });
        return;
      }
      // Checks an agent would fail on anyway, made before a job starts so the answer is immediate.
      const refusal = await preconditions(deps.db, agent, issueId);
      if (refusal) {
        res.status(409).json({ error: refusal });
        return;
      }
      // One agent at a time on an issue, so the board shows one thing happening.
      const active = (await activeRuns(deps.db)).get(issueId);
      if (active) {
        res
          .status(409)
          .json({ error: `The ${active.agent} agent is already working on this issue.`, run: active });
        return;
      }
      const run = await startAgentRun(deps.db, deps.api, runner.jobId, { issueId, agent, requestedBy: user });
      res
        .status(run.status === "failed" ? 502 : 202)
        .json(run.status === "failed" ? { error: run.error, run } : run);
    }),
  );

  // The newest test run's results, and how they cover the signed-off requirements (issue #30).
  app.get(
    "/api/issues/:key/tests",
    route(async (_req, res, _user, issueId) => {
      const [run, signOff] = await Promise.all([
        latestTestRun(deps.db, issueId),
        lastPrdSignOff(deps.db, issueId),
      ]);
      if (!run) {
        res.json({ run: null, coverage: null });
        return;
      }
      const results: TestResult[] = run.results.map((r) => ({
        name: r.name,
        asset: { kind: r.assetKind, name: r.assetName, path: "" },
        requirementId: r.requirementId,
        passed: r.passed,
      }));
      res.json({ run, coverage: testCoverage(signOff?.requirements.map((r) => r.id) ?? [], results) });
    }),
  );

  // The newest data diff, each model and metric view with its one-line summary, and why a diff cannot start yet
  // (null when it can), so the Agents panel and the agent use the same check (issue #31).
  app.get(
    "/api/issues/:key/diff",
    route(async (_req, res, _user, issueId) => {
      const [run, blocked] = await Promise.all([
        latestDiffRun(deps.db, issueId),
        preconditions(deps.db, "data-diff", issueId),
      ]);
      res.json({
        blocked,
        run: run && {
          ...run,
          results: run.results.map((r) => ({ ...r, summary: describeDiff(r) })),
          measures: run.measures.map((m) => ({ ...m, summary: describeMetricViewDiff(m) })),
          dashboards: run.dashboards.map((d) => ({ ...d, summary: describeDashboardDiff(d) })),
        },
      });
    }),
  );

  // The newest standards findings (issue #32) with what the fix agent did with each, why a new check
  // cannot start, and why the fix agent cannot (each null when it can).
  app.get(
    "/api/issues/:key/standards",
    route(async (_req, res, _user, issueId) => {
      const [run, blocked, fixBlocked] = await Promise.all([
        latestFindings(deps.db, issueId, "standards", "standards"),
        preconditions(deps.db, "standards", issueId),
        preconditions(deps.db, "fix", issueId),
      ]);
      res.json({ blocked, fixBlocked, run });
    }),
  );

  // The newest sensitive data scan (M5 task 7) with what the fix agent did with each finding, why a new
  // scan cannot start, and why the fix agent cannot (each null when it can).
  app.get(
    "/api/issues/:key/sensitive-data",
    route(async (_req, res, _user, issueId) => {
      const [run, blocked, fixBlocked] = await Promise.all([
        latestFindings(deps.db, issueId, SENSITIVE_AGENT, "sensitive_data"),
        preconditions(deps.db, SENSITIVE_AGENT, issueId),
        preconditions(deps.db, "fix", issueId),
      ]);
      res.json({ blocked, fixBlocked, run });
    }),
  );

  // Questions agents asked on the issue, and their answers (issue #26).
  app.get(
    "/api/issues/:key/questions",
    route(async (_req, res, _user, issueId) => {
      res.json({ questions: await listQuestions(deps.db, issueId) });
    }),
  );

  app.put(
    "/api/issues/:key/questions/:id",
    route(async (req, res, user, issueId) => {
      const id = Number(req.params.id);
      const body = (await requestJson(req, 8 * 1024)) as { answer?: unknown } | null;
      const answer = typeof body?.answer === "string" ? body.answer.trim() : "";
      if (!Number.isSafeInteger(id) || id < 1) {
        res.status(404).json({ error: "No such question." });
        return;
      }
      if (answer.length < 1 || answer.length > 4000) {
        res.status(400).json({ error: "An answer is 1 to 4000 characters.", field: "answer" });
        return;
      }
      const result = await answerQuestion(deps.db, user, issueId, id, answer);
      if (result.state === "not_found") res.status(404).json({ error: "No such question." });
      else if (result.state === "settled")
        res.status(409).json({
          error:
            "This question is already recorded in the PRD. Change the PRD's Questions settled section instead.",
          question: result.question,
        });
      else res.json(result.question);
    }),
  );
}
