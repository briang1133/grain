// Risk scores on the issue (M5 task 3). Grain scores an issue from its committed TRD and the
// default branch's policy when the TRD is committed, when the build agent finishes, and when a
// person asks; each score is kept with its reasons and goes to the audit log as `risk.scored`.
import type { Application, NextFunction, Request, Response } from "express";
import { assessRisk, type EngineRegistry, type GrainConfig } from "@grain/core";
import { specPath } from "@grain/core/documents";
import { issueBranch, parseIssueKey } from "@grain/core/issues";
import {
  getIssue,
  latestRiskScore,
  recordEvent,
  recordRiskScore,
  type Issue,
  type RiskScoreRecord,
  type RiskTrigger,
  type SqlClient,
} from "@grain/db";
import type { SpecRepo } from "@grain/github";
import { signedInUser } from "./identity.ts";

export interface RiskApiDeps {
  db: SqlClient;
  databaseReady: () => boolean;
  config: () => Promise<{ ok: true; config: GrainConfig } | { ok: false; reason: string }>;
  specRepo: () => SpecRepo | null;
  engines: EngineRegistry;
}

export class RiskError extends Error {}

/** Score an issue now and record it. Throws RiskError when it cannot be scored yet. */
export async function scoreIssue(
  deps: RiskApiDeps,
  issue: Issue,
  trigger: RiskTrigger,
  by: { actorType: "user" | "agent" | "system"; name: string },
): Promise<RiskScoreRecord> {
  const config = await deps.config();
  if (!config.ok)
    throw new RiskError(`The analytics repo's .grain/grain.yml is ${config.reason}. See Setup.`);
  const repo = deps.specRepo();
  if (!repo) throw new RiskError("Configure the analytics repo first. See Setup.");
  const branch = issue.branch ?? issueBranch(issue.key);
  const trd = await repo.readFile(specPath(config.config.paths.specs, issue.key, "trd"), branch);
  if (!trd) throw new RiskError("Commit a TRD first: Grain scores the changes it lists.");
  const result = await assessRisk({
    repo,
    config: config.config,
    engine: deps.engines.get(config.config.engine),
    branch,
    trdMarkdown: trd.content,
  });
  return recordRiskScore(deps.db, {
    issueId: issue.id,
    tier: result.tier,
    gates: result.gates,
    reasons: result.reasons,
    facts: { ...result.facts, policyProblems: result.policy.problems },
    policy: { path: result.policy.path, sha: result.policy.sha, state: result.policy.state },
    trigger,
    actorType: by.actorType,
    scoredBy: by.name,
  });
}

/**
 * Score in the background after something a person did, such as committing the TRD. A failure is
 * written to the audit log as `risk.failed` and the issue keeps its tier.
 */
export function scoreLater(deps: RiskApiDeps, issue: Issue, trigger: RiskTrigger, user: string): void {
  void scoreIssue(deps, issue, trigger, { actorType: "user", name: user }).catch(async (err: unknown) => {
    await recordEvent(deps.db, {
      issueId: issue.id,
      actorType: "system",
      actor: "grain",
      type: "risk.failed",
      payload: { trigger, error: (err as Error).message },
    }).catch(() => {});
  });
}

export function registerRiskRoutes(app: Application, deps: RiskApiDeps): void {
  const route =
    (handler: (req: Request, res: Response, issue: Issue, user: string) => Promise<void>) =>
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!deps.databaseReady()) {
          res.status(503).json({ error: "The app database is not ready yet." });
          return;
        }
        const user = signedInUser(req.headers);
        if (!user) {
          res.status(401).json({ error: "Sign in through the workspace." });
          return;
        }
        const id = parseIssueKey(String(req.params.key ?? ""));
        const issue = id === null ? null : await getIssue(deps.db, id);
        if (!issue) {
          res.status(404).json({ error: "No such issue." });
          return;
        }
        await handler(req, res, issue, user);
      } catch (err) {
        if (err instanceof RiskError) {
          res.status(409).json({ error: err.message });
          return;
        }
        next(err);
      }
    };

  // The issue's tier and why. Never scored: the issue is high risk with every gate (decision 84).
  app.get(
    "/api/issues/:key/risk",
    route(async (_req, res, issue) => {
      res.json({ tier: issue.riskTier, score: await latestRiskScore(deps.db, issue.id) });
    }),
  );

  // Score again now, for example after the policy changed.
  app.post(
    "/api/issues/:key/risk",
    route(async (_req, res, issue, user) => {
      const score = await scoreIssue(deps, issue, "asked", { actorType: "user", name: user });
      res.json({ tier: score.tier, score });
    }),
  );
}
