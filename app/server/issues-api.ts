// Issues, epics and stage moves API (issues #13 and #15). Identity comes only from the workspace's forwarded header;
// every write records that identity in the audit log.
import type { Application, NextFunction, Request, Response } from "express";
import { parseIssueKey } from "@grain/core/issues";
import {
  createEpic,
  createIssue,
  getIssue,
  InputError,
  listEpics,
  activeRuns,
  latestPolicyVersions,
  listIssues,
  moveIssue,
  parseIssueChanges,
  parseNewEpic,
  parseNewIssue,
  parseStageMove,
  stageMoves,
  updateIssue,
  type SqlClient,
} from "@grain/db";
import { BodyError, requestJson, signedInUser } from "./identity.ts";

export interface IssueApiDeps {
  db: SqlClient;
  /** True once migrations have run. */
  databaseReady: () => boolean;
  /** `owner/name` of the configured analytics repo, or null when it is not configured. */
  analyticsRepo: string | null;
  /** Called after a person moves an issue to done, to remove its dev build; never fails the move. */
  onClosed?: (issueId: number, user: string) => Promise<unknown>;
}

/** Issue descriptions can be long; nothing else in this API is. */
const MAX_BODY = 32 * 1024;

function issueId(req: Request, res: Response): number | null {
  const id = parseIssueKey(String(req.params.key ?? ""));
  if (id === null) res.status(404).json({ error: "No such issue." });
  return id;
}

const STATUS_TEXT: Record<string, string> = {
  requested: "starting",
  queued: "waiting for compute",
  running: "working",
};

/** What the board says an agent is doing: "build agent: Building task 2 of 5". */
export const agentActivity = (agent: string, status: string, summary: string) =>
  `${agent} agent: ${summary || STATUS_TEXT[status] || status}`;

type Handler = (req: Request, res: Response, user: string) => Promise<void>;

export function registerIssueRoutes(app: Application, deps: IssueApiDeps): void {
  const route =
    (handler: Handler) =>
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
      handler(req, res, user).catch((err: unknown) => {
        if (err instanceof InputError) res.status(400).json({ error: err.message, field: err.field });
        else if (err instanceof BodyError) res.status(err.status).json({ error: err.message });
        else next(err);
      });
    };

  app.get(
    "/api/issues",
    route(async (_req, res) => {
      // An issue with an active agent run shows the agent at work on the board (blue).
      // Each card also names the policy version its risk was scored with (M5 task 9).
      const [issues, active, policies] = await Promise.all([
        listIssues(deps.db),
        activeRuns(deps.db),
        latestPolicyVersions(deps.db),
      ]);
      res.json({
        issues: issues.map((issue) => {
          const run = active.get(issue.id);
          return {
            ...issue,
            agentActivity: run ? agentActivity(run.agent, run.status, run.summary) : null,
            riskPolicy: policies.get(issue.id) ?? null,
          };
        }),
      });
    }),
  );

  app.post(
    "/api/issues",
    route(async (req, res, user) => {
      if (!deps.analyticsRepo) {
        res.status(409).json({ error: "Configure the analytics repo before creating issues. See Setup." });
        return;
      }
      const input = parseNewIssue(await requestJson(req, MAX_BODY));
      res.status(201).json(await createIssue(deps.db, user, deps.analyticsRepo, input));
    }),
  );

  app.get(
    "/api/issues/:key",
    route(async (req, res) => {
      const id = issueId(req, res);
      if (id === null) return;
      const issue = await getIssue(deps.db, id);
      if (!issue) res.status(404).json({ error: "No such issue." });
      else res.json(issue);
    }),
  );

  app.patch(
    "/api/issues/:key",
    route(async (req, res, user) => {
      const id = issueId(req, res);
      if (id === null) return;
      const { version, changes } = parseIssueChanges(await requestJson(req, MAX_BODY));
      const result = await updateIssue(deps.db, user, id, version, changes);
      if (result.state === "not_found") res.status(404).json({ error: "No such issue." });
      else if (result.state === "conflict")
        res.status(409).json({
          error: "Someone else changed this issue since you opened it. Review their change and try again.",
          issue: result.issue,
        });
      else res.json(result.issue);
    }),
  );

  // The moves a person can make from the issue's stage, each with whether the rules allow it.
  app.get(
    "/api/issues/:key/moves",
    route(async (req, res) => {
      const id = issueId(req, res);
      if (id === null) return;
      const issue = await getIssue(deps.db, id);
      if (!issue) res.status(404).json({ error: "No such issue." });
      else res.json({ version: issue.version, stage: issue.stage, moves: await stageMoves(deps.db, issue) });
    }),
  );

  app.post(
    "/api/issues/:key/stage",
    route(async (req, res, user) => {
      const id = issueId(req, res);
      if (id === null) return;
      const { version, to } = parseStageMove(await requestJson(req));
      const result = await moveIssue(deps.db, user, id, version, to);
      if (result.state === "not_found") res.status(404).json({ error: "No such issue." });
      else if (result.state === "conflict")
        res.status(409).json({
          error: "Someone else changed this issue since you opened it. Review their change and try again.",
          issue: result.issue,
        });
      else if (result.state === "blocked")
        res
          .status(422)
          .json({ error: result.reasons.join(" "), reasons: result.reasons, issue: result.issue });
      else {
        if (to === "done")
          await deps
            .onClosed?.(id, user)
            .catch((err: unknown) => console.error(`Cleaning up after closing issue ${id} failed:`, err));
        res.json(result.issue);
      }
    }),
  );

  app.get(
    "/api/epics",
    route(async (_req, res) => {
      res.json({ epics: await listEpics(deps.db) });
    }),
  );

  app.post(
    "/api/epics",
    route(async (req, res, user) => {
      const { title } = parseNewEpic(await requestJson(req));
      res.status(201).json(await createEpic(deps.db, user, title));
    }),
  );
}
