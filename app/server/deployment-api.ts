// The prod deployment of an issue's merged pull request (M2, decision 69). Grain never deploys and
// never merges: a person merges, and the analytics repo's workflow deploys the bundle's prod target
// as the deploy principal. Grain reads the merge and that workflow's check run on the merge commit
// from GitHub (with read permissions only) and records them on the issue, with audit events.
import type { Application, NextFunction, Request, Response } from "express";
import { parseIssueKey } from "@grain/core/issues";
import {
  getIssue,
  issueDeployment,
  issuePullRequest,
  recordDeployment,
  type Deployment,
  type DeploymentStatus,
  type SqlClient,
} from "@grain/db";
import type { CheckRun, PullRequests } from "@grain/github";
import { signedInUser } from "./identity.ts";

/** The name of the deploy workflow's job in the analytics repo, as its check run shows it. */
export const DEPLOY_CHECK = "Deploy to prod";
/** How long GitHub's answer is reused for an issue before asking again. */
export const SYNC_EVERY_MS = 15_000;

export interface DeploymentApiDeps {
  db: SqlClient;
  databaseReady: () => boolean;
  pullRequests: () => PullRequests | null;
  now?: () => number;
}

export interface DeploymentView {
  pullRequest: { number: number; url: string } | null;
  /** Whether the pull request is merged, as GitHub last said; null when GitHub could not be asked. */
  merged: boolean | null;
  deployment: Deployment | null;
  check: string;
  /** Why GitHub could not be asked, when it could not. */
  warning: string | null;
}

/** What a check run says about the deploy. */
export function deployStatus(run: CheckRun | null): { status: DeploymentStatus; conclusion: string | null } {
  if (!run) return { status: "waiting", conclusion: null };
  if (run.status !== "completed") return { status: "running", conclusion: null };
  return { status: run.conclusion === "success" ? "succeeded" : "failed", conclusion: run.conclusion };
}

export function registerDeploymentRoutes(app: Application, deps: DeploymentApiDeps): void {
  const now = deps.now ?? Date.now;
  const synced = new Map<number, { at: number; merged: boolean }>();

  app.get("/api/issues/:key/deployment", (req: Request, res: Response, next: NextFunction) => {
    if (!signedInUser(req.headers)) {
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
    void (async () => {
      const issue = await getIssue(deps.db, id);
      if (!issue) {
        res.status(404).json({ error: "No such issue." });
        return;
      }
      const pr = await issuePullRequest(deps.db, id);
      let deployment = await issueDeployment(deps.db, id);
      const view: DeploymentView = {
        pullRequest: pr && { number: pr.number, url: pr.url },
        merged: deployment ? true : null,
        deployment,
        check: DEPLOY_CHECK,
        warning: null,
      };
      const finished = deployment && (deployment.status === "succeeded" || deployment.status === "failed");
      const last = synced.get(id);
      const pulls = deps.pullRequests();
      if (pr && !finished) {
        if (last && now() - last.at < SYNC_EVERY_MS) {
          view.merged = last.merged;
        } else if (!pulls) {
          view.warning =
            "The analytics repo is not configured for the app, so Grain cannot ask GitHub. Setup shows why.";
        } else {
          try {
            const merge = await pulls.merge(pr.number);
            view.merged = merge.merged;
            if (merge.merged && merge.commit) {
              const run = await pulls.checkRun(merge.commit, DEPLOY_CHECK);
              const { status, conclusion } = deployStatus(run);
              deployment = await recordDeployment(deps.db, {
                issueId: id,
                pullRequest: pr.number,
                mergeCommit: merge.commit,
                mergedBy: merge.by ?? "unknown",
                mergedAt: merge.at ?? new Date(now()).toISOString(),
                status,
                conclusion,
                url: run?.url ?? null,
              });
              view.deployment = deployment;
            }
            synced.set(id, { at: now(), merged: merge.merged });
          } catch (err) {
            view.warning = `GitHub did not answer: ${(err as Error).message}`;
          }
        }
      }
      res.json(view);
    })().catch(next);
  });
}
