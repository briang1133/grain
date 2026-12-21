// Grain moving issues on by itself (M5 task 4, decision 88). When `.grain/policy.yml` sets
// `auto_advance: true`, Grain takes every step on an issue that the issue's risk score does not ask a
// person for: it runs the next agent, commits the TRD the design agent drafted, scores the risk,
// gives the design approval when the policy does not require a person, and publishes the evidence
// as the pull request. It stops at every gate a person must give, at a failed run, at an agent's
// question and at a person's uncommitted edit, and it never merges. Everything it does is in the
// audit log as the system actor "grain".
import type { Application, Request, Response } from "express";
import type { GrainConfig } from "@grain/core";
import { specPath } from "@grain/core/documents";
import {
  ADVANCE_AGENTS,
  issueBranch,
  nextStep,
  parseIssueKey,
  type AdvanceFacts,
  type AdvanceStep,
} from "@grain/core/issues";
import {
  activeRuns,
  approvedGates,
  evidenceReady,
  gateHistory,
  getDraft,
  getIssue,
  GRAIN,
  issuePullRequest,
  latestRiskScore,
  latestRun,
  listIssues,
  listQuestions,
  moveIssue,
  recordCommit,
  type Issue,
  type SqlClient,
} from "@grain/db";
import type { SpecRepo } from "@grain/github";
import { publishEvidence, GRAIN_PERSON, type EvidenceApiDeps } from "./evidence-api.ts";
import { giveGateAsGrain } from "./gates-api.ts";
import type { DocumentApiDeps } from "./documents-api.ts";
import { signedInUser } from "./identity.ts";
import { scoreIssue, type RiskApiDeps } from "./risk-api.ts";

export interface AdvanceDeps {
  db: SqlClient;
  /** The analytics repo's config and whether its policy turns auto_advance on. */
  settings: () => Promise<{ config: GrainConfig; autoAdvance: boolean } | null>;
  specRepo: () => SpecRepo | null;
  /** Start an agent as Grain, or say why it cannot start. */
  startAgent: (issueId: number, agent: string) => Promise<string | null>;
  documents: DocumentApiDeps;
  evidence: EvidenceApiDeps;
  risk: RiskApiDeps;
}

export async function advanceFacts(db: SqlClient, issue: Issue): Promise<AdvanceFacts> {
  const history = await gateHistory(db, issue.id);
  const design = history.find((h) => h.gate === "approve_design");
  const score = await latestRiskScore(db, issue.id);
  const draft = await getDraft(db, issue.id, "trd");
  const latest: AdvanceFacts["latest"] = {};
  for (const agent of ADVANCE_AGENTS) {
    const run = await latestRun(db, issue.id, agent);
    if (run) latest[agent] = { status: run.status, requestedAt: run.requestedAt };
  }
  const evidence = await evidenceReady(db, issue.id);
  const approved = await approvedGates(db, issue.id);
  const questions = (await listQuestions(db, issue.id)).filter((q) => q.settledByRunId === null);
  return {
    stage: issue.stage,
    approved,
    designApprovedAt: design?.decision === "approved" ? design.at : null,
    required: score?.gates ?? null,
    scoredAt: score?.at ?? null,
    trd: !draft
      ? { state: "none" }
      : draft.committedVersion === draft.version && draft.committedAt
        ? { state: "committed", at: draft.committedAt }
        : { state: "draft", by: draft.updatedBy },
    latest,
    active: (await activeRuns(db)).get(issue.id)?.agent ?? null,
    // The requirements agent's questions matter until the PRD is signed off; a decision always does.
    openQuestions: questions.filter(
      (q) => q.answer === null && (q.recommendation !== null || !approved.has("prd_signoff")),
    ).length,
    decisionsToApply: questions.filter((q) => q.answer !== null && q.agent === "design").length,
    evidence: evidence.ok ? { ready: true } : { ready: false, reason: evidence.reason },
    pullRequest: (await issuePullRequest(db, issue.id)) !== null,
  };
}

/** Commit the TRD the design agent drafted, as Grain. Returns why not, or null. */
async function commitTrd(deps: AdvanceDeps, issue: Issue): Promise<string | null> {
  const repo = deps.specRepo();
  const settings = await deps.settings();
  if (!repo || !settings) return "The analytics repo is not configured.";
  const draft = await getDraft(deps.db, issue.id, "trd");
  if (!draft) return "There is no TRD draft.";
  const path = specPath(settings.config.paths.specs, issue.key, "trd");
  const branch = issue.branch ?? issueBranch(issue.key);
  const { created } = await repo.ensureBranch(branch);
  const written = await repo.writeFile({
    path,
    branch,
    content: draft.content,
    message: `${issue.key}: the TRD the design agent drafted\n\nCommitted by Grain: the policy lets it move this issue on by itself.`,
    author: GRAIN_PERSON,
    sha: draft.baseBlobSha,
  });
  if (written.state === "conflict")
    return `${path} changed in Git since the draft began; a person settles it.`;
  await recordCommit(deps.db, GRAIN, issue.id, "trd", {
    version: draft.version,
    commitSha: written.commitSha,
    blobSha: written.blobSha,
    branch,
    path,
    branchCreated: created,
  });
  return null;
}

/** Take one step on an issue. Returns what was done, or why Grain is waiting. */
export async function takeStep(
  deps: AdvanceDeps,
  issue: Issue,
): Promise<{ step: AdvanceStep; waiting: string | null }> {
  const step = nextStep(await advanceFacts(deps.db, issue));
  if ("wait" in step) return { step, waiting: step.wait };
  switch (step.do) {
    case "move": {
      const moved = await moveIssue(deps.db, GRAIN, issue.id, issue.version, step.to);
      return { step, waiting: moved.state === "blocked" ? moved.reasons.join(" ") : null };
    }
    case "run":
      return { step, waiting: await deps.startAgent(issue.id, step.agent) };
    case "commit_trd":
      return { step, waiting: await commitTrd(deps, issue) };
    case "score":
      await scoreIssue(deps.risk, issue, "trd_committed", { actorType: "system", name: GRAIN });
      return { step, waiting: null };
    case "give_design": {
      const blockers = await giveGateAsGrain(
        deps.documents,
        issue,
        "approve_design",
        `Not required at ${issue.riskTier} risk; the TRD passes Grain's checks.`,
      );
      return { step, waiting: blockers.length > 0 ? `The TRD is not ready: ${blockers.join(" ")}` : null };
    }
    case "publish": {
      const result = await publishEvidence(deps.evidence, issue, GRAIN);
      return { step, waiting: result.ok ? null : result.error };
    }
  }
}

/**
 * One pass over the open issues, a step each, when the policy turns auto_advance on. A step that
 * failed is not tried again for a while, so a stuck issue does not repeat its error every pass.
 */
export async function advanceIssues(deps: AdvanceDeps, now = Date.now()): Promise<void> {
  const settings = await deps.settings();
  if (!settings?.autoAdvance) return;
  for (const issue of await listIssues(deps.db)) {
    if (issue.stage === "inbox" || issue.stage === "done") continue;
    const held = HELD.get(issue.id);
    if (held && held > now) continue;
    try {
      await takeStep(deps, issue);
      HELD.delete(issue.id);
    } catch (err) {
      HELD.set(issue.id, now + HOLD_MS);
      console.error(`[grain] moving ${issue.key} on failed:`, err);
    }
  }
}

const HOLD_MS = 10 * 60_000;
const HELD = new Map<number, number>();

/** What Grain would do next on the issue, for the issue page. */
export function registerAdvanceRoutes(app: Application, deps: AdvanceDeps): void {
  app.get("/api/issues/:key/advance", (req: Request, res: Response) => {
    void (async () => {
      if (!signedInUser(req.headers)) {
        res.status(401).json({ error: "Sign in through the workspace." });
        return;
      }
      const id = parseIssueKey(String(req.params.key ?? ""));
      const issue = id === null ? null : await getIssue(deps.db, id);
      if (!issue) {
        res.status(404).json({ error: "No such issue." });
        return;
      }
      const settings = await deps.settings();
      const step = nextStep(await advanceFacts(deps.db, issue));
      res.json({ on: settings?.autoAdvance ?? false, step });
    })().catch((err: unknown) => res.status(500).json({ error: (err as Error).message }));
  });
}
