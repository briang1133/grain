// The evidence pack and the issue's pull request (issue #34). A signed-in person publishes the
// evidence once it is ready, and once accepted when the issue's risk tier asks for that. Grain then
// commits `specs/<ISSUE-ID>/evidence.md` to the issue's branch with that person as author, and, as
// the GitHub App, opens the pull request into the default branch with the evidence as its
// description, or updates the description of the one already open. Grain never merges.
import type { Application, NextFunction, Request, Response } from "express";
import { describeDiff, gitPerson, publicName } from "@grain/core";
import { describeDashboardDiff } from "@grain/core/dashboards";
import { describeMetricViewDiff } from "@grain/core/metric-views";
import { evidenceDescription, renderEvidence, specPath, type EvidenceInput } from "@grain/core/documents";
import { issueBranch, parseIssueKey } from "@grain/core/issues";
import {
  acceptsRuns,
  evidenceReady,
  GRAIN,
  gateHistory,
  getIssue,
  issuePullRequest,
  lastPrdSignOff,
  latestDiffRun,
  latestTestRun,
  recordPublishedEvidence,
  requiredGates,
  runIds,
  type EvidenceRuns,
  type IssuePullRequest,
  type Issue,
  type SqlClient,
} from "@grain/db";
import { GitHubError, type PullRequests, type SpecRepo } from "@grain/github";
import { signedInUser } from "./identity.ts";

export interface EvidenceApiDeps {
  db: SqlClient;
  databaseReady: () => boolean;
  specsDir: () => Promise<string>;
  specRepo: () => SpecRepo | null;
  pullRequests: () => PullRequests | null;
  /** The analytics repo's default branch, from `.grain/grain.yml` (`git.default_branch`). */
  defaultBranch: () => Promise<string>;
  /**
   * Called when Grain opens the pull request with the evidence, to start the reviewer agent
   * (decision 66); not when it only updates the description. Its failure is logged and never fails the publish.
   */
  onPublished?: (issueId: number, user: string) => Promise<string | null>;
}

/** The evidence pack for these runs, from what the agents stored. */
async function evidenceFor(db: SqlClient, issue: Issue, runs: EvidenceRuns): Promise<EvidenceInput> {
  const [signOff, tests, diff] = await Promise.all([
    lastPrdSignOff(db, issue.id),
    latestTestRun(db, issue.id),
    latestDiffRun(db, issue.id),
  ]);
  return {
    issue: { key: issue.key, title: issue.title, branch: issue.branch ?? issueBranch(issue.key) },
    requirements: signOff?.requirements ?? [],
    // Names, not email addresses: the pack goes into the analytics repo and its pull request (decision 59).
    signedOff: {
      by: signOff ? publicName(signOff.decidedBy) : "nobody",
      at: signOff?.decidedAt ?? new Date(0).toISOString(),
    },
    tests: {
      target: tests!.target,
      at: tests!.at,
      results: tests!.results.map((t) => ({
        model: t.assetName,
        name: t.name,
        requirementId: t.requirementId,
        passed: t.passed,
        failingRows: t.failingRows,
        detail: t.detail,
      })),
    },
    diff: diff && {
      target: diff.target,
      baseTarget: diff.baseTarget,
      at: diff.at,
      results: diff.results.map((r) => ({ ...r, summary: describeDiff(r) })),
      measures: diff.measures.map((m) => ({ ...m, summary: describeMetricViewDiff(m) })),
      dashboards: diff.dashboards.map((d) => ({ ...d, summary: describeDashboardDiff(d) })),
    },
    runs: [runs.build, runs.test, runs.diff].map((r) => ({
      agent: r.agent,
      id: r.id,
      requestedBy: publicName(r.requestedBy),
      requestedAt: r.requestedAt,
      finishedAt: r.finishedAt,
      status: r.status,
      summary: r.summary,
    })),
    // When the newest run finished, not now: publishing again with nothing new must not change the file.
    generatedAt: runs.diff.finishedAt ?? runs.diff.requestedAt,
  };
}

/** Whether the issue's tier asks for the evidence to be accepted, and whether it is, for these runs. */
async function acceptance(db: SqlClient, issue: Issue, runs: EvidenceRuns | null) {
  const required = (await requiredGates(db, issue)).includes("accept_evidence");
  const current = (await gateHistory(db, issue.id)).find((h) => h.gate === "accept_evidence");
  return { required, accepted: runs !== null && acceptsRuns(current, runIds(runs)) };
}

export function registerEvidenceRoutes(app: Application, deps: EvidenceApiDeps): void {
  const route =
    (handler: (req: Request, res: Response, user: string, issue: Issue) => Promise<void>) =>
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
      (async () => {
        const issue = id === null ? null : await getIssue(deps.db, id);
        if (!issue) {
          res.status(404).json({ error: "No such issue." });
          return;
        }
        await handler(req, res, user, issue);
      })().catch((err: unknown) => {
        if (err instanceof GitHubError) res.status(502).json({ error: err.message });
        else next(err);
      });
    };

  // The evidence as it would be published now, whether it can be, and the pull request so far.
  app.get(
    "/api/issues/:key/evidence",
    route(async (_req, res, _user, issue) => {
      const ready = await evidenceReady(deps.db, issue.id);
      const runs = ready.ok ? ready.runs : null;
      res.json({
        blocked: ready.ok ? null : ready.reason,
        acceptance: await acceptance(deps.db, issue, runs),
        runs: runs && runIds(runs),
        markdown: runs ? renderEvidence(await evidenceFor(deps.db, issue, runs)) : null,
        pullRequest: await issuePullRequest(deps.db, issue.id),
      });
    }),
  );

  // Commit the evidence and open or update the pull request.
  app.post(
    "/api/issues/:key/evidence/publish",
    route(async (_req, res, user, issue) => {
      const result = await publishEvidence(deps, issue, user);
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(result.opened ? 201 : 200).json({
        pullRequest: result.pullRequest,
        opened: result.opened,
        path: result.path,
        commit: result.commit,
      });
    }),
  );
}

/** Grain's name on commits it makes as itself (decision 88). */
export const GRAIN_PERSON = { name: "Grain", email: "grain@grain.invalid" };

export type PublishResult =
  | { ok: true; pullRequest: IssuePullRequest; opened: boolean; path: string; commit: string | null }
  | { ok: false; status: number; error: string };

/**
 * Commit the evidence to the issue's branch and open or update its pull request (decision 57), as a
 * person or as Grain itself when the policy asks no person to accept the evidence (decision 88).
 */
export async function publishEvidence(
  deps: EvidenceApiDeps,
  issue: Issue,
  user: string,
): Promise<PublishResult> {
  const ready = await evidenceReady(deps.db, issue.id);
  if (!ready.ok) return { ok: false, status: 409, error: ready.reason };
  const { required, accepted } = await acceptance(deps.db, issue, ready.runs);
  if (required && !accepted) {
    return {
      ok: false,
      status: 409,
      error:
        "Accept the evidence first: this issue's risk tier asks a person to accept it, for the latest build, tests and data diff.",
    };
  }
  const repo = deps.specRepo();
  const pulls = deps.pullRequests();
  if (!repo || !pulls) {
    return {
      ok: false,
      status: 503,
      error: "The analytics repo is not configured for the app. Setup shows why.",
    };
  }

  const branch = issue.branch ?? issueBranch(issue.key);
  const path = specPath(await deps.specsDir(), issue.key, "evidence");
  const markdown = renderEvidence(await evidenceFor(deps.db, issue, ready.runs));
  let commit: string | null = null;
  for (let attempt = 0; attempt < 2 && commit === null; attempt++) {
    const current = await repo.readFile(path, branch);
    if (current?.content === markdown) break;
    const written = await repo.writeFile({
      path,
      branch,
      content: markdown,
      message: `${issue.key}: evidence for runs ${ready.runs.build.id}, ${ready.runs.test.id} and ${ready.runs.diff.id}`,
      author: user === GRAIN ? GRAIN_PERSON : gitPerson(user),
      sha: current?.sha ?? null,
    });
    if (written.state === "committed") commit = written.commitSha;
  }
  const previous = await issuePullRequest(deps.db, issue.id);
  const evidenceCommit = commit ?? previous?.evidenceCommit ?? "unchanged";

  const body = evidenceDescription(markdown, path);
  const open = await pulls.findOpen(branch);
  const pr = open
    ? await pulls.update(open.number, { body })
    : await pulls.open({
        head: branch,
        base: await deps.defaultBranch(),
        title: `${issue.key}: ${issue.title}`,
        body,
      });
  const recorded = await recordPublishedEvidence(deps.db, {
    issueId: issue.id,
    by: user,
    pullRequest: { number: pr.number, url: pr.url, head: pr.head, base: pr.base },
    opened: !open,
    evidenceCommit,
    runs: runIds(ready.runs),
  });
  if (!open && deps.onPublished) {
    await deps.onPublished(issue.id, user).then(
      (refusal) => refusal && console.log(`[grain] reviewer not started for ${issue.key}: ${refusal}`),
      (err: unknown) => console.error(`[grain] starting the reviewer for ${issue.key} failed:`, err),
    );
  }
  return { ok: true, pullRequest: recorded, opened: !open, path, commit };
}
