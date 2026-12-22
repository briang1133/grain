// Sign-offs and approvals (issue #21). A person gives or withdraws a gate; each decision is kept in
// grain.gate with what was approved and goes to the audit log. Stage rules (#15) and coverage
// (#20) read these records.
import type { Application, NextFunction, Request, Response } from "express";
import { changedRequirements, checkPrd, checkTrd, coverage, parsePrd, parseTrd } from "@grain/core/documents";
import { GATE_LABELS, GATE_TYPES, isGateType, parseIssueKey, type GateType } from "@grain/core/issues";
import {
  approveGate,
  GRAIN,
  approvedGates,
  acceptsRuns,
  clearGates,
  evidenceReady,
  gateHistory,
  getDraft,
  getIssue,
  lastPrdSignOff,
  listQuestions,
  requiredGates,
  runIds,
  type GateRecord,
  type Issue,
} from "@grain/db";
import { checkApprovers, type ApproverCheck, type GateApprovers } from "./approvers.ts";
import { requirementsOf, resolve, type DocumentApiDeps, type Source } from "./documents-api.ts";
import { BodyError, forwardedToken, requestJson, signedInUser } from "./identity.ts";

export interface GateView {
  gate: GateType;
  label: string;
  /** Whether policy requires a person to give this gate for the issue's risk tier. */
  required: boolean;
  /** The groups the policy lets give this gate, or null when anyone signed in may (M5 task 5). */
  approvers: readonly string[] | null;
  state: "approved" | "cleared" | "none";
  /** The newest decision on this gate. */
  current: GateRecord | null;
  /** What must happen before the gate can be given. Empty when it can be given now. */
  blockers: string[];
  /** For a given PRD sign-off: requirements changed since, so it can be signed off again. */
  changedSince: string[];
  /** For given evidence acceptance: why the evidence accepted is no longer the latest, or null. */
  stale: string | null;
}

const MAX_REASON = 500;

/** Content problems, then whether the document is committed: the version approved must be in Git. */
function documentBlockers(name: string, source: Source, errors: string[]): string[] {
  if (source.source === "new") return [`Write the ${name} first.`];
  const blockers = errors.slice(0, 5);
  if (errors.length > 5) blockers.push(`and ${errors.length - 5} more problems in the ${name}`);
  const d = source.draft;
  if (d && d.committedVersion !== d.version)
    blockers.push(`Commit the ${name} first, so the version approved is in Git.`);
  return blockers;
}

/** What a gate's record keeps about the document approved. */
const committed = (source: Source) => ({
  path: source.path,
  commit: source.draft?.committedCommitSha ?? null,
  blob: source.draft?.baseBlobSha ?? source.baseBlobSha,
});

interface Assessment {
  views: GateView[];
  prd: Source;
  trd: Source;
}

async function assess(deps: DocumentApiDeps, issue: Issue): Promise<Assessment> {
  const prd = await resolve(deps, issue, "prd", await getDraft(deps.db, issue.id, "prd"), "");
  const trd = await resolve(deps, issue, "trd", await getDraft(deps.db, issue.id, "trd"), "");
  const approved = await approvedGates(deps.db, issue.id);
  const history = await gateHistory(deps.db, issue.id);
  const requirements = requirementsOf(prd.markdown);
  const signOff = await lastPrdSignOff(deps.db, issue.id);
  const policy = await requiredGates(deps.db, issue);
  const evidence = await evidenceReady(deps.db, issue.id);
  // A decision an agent could not make alone stops design approval until a person answers it (M5 task 6).
  const decisions = (await listQuestions(deps.db, issue.id)).filter(
    (q) => q.recommendation !== null && q.answer === null && q.settledByRunId === null,
  );

  const blockersFor = (gate: GateType): string[] => {
    if (gate === "prd_signoff") {
      const errors = checkPrd(parsePrd(prd.markdown).prd)
        .filter((p) => p.severity === "error")
        .map((p) => p.message);
      return documentBlockers("PRD", prd, errors);
    }
    if (gate === "approve_design") {
      const blockers: string[] = [];
      if (!approved.has("prd_signoff")) blockers.push("Sign off the PRD first.");
      const parsed = parseTrd(trd.markdown).trd;
      const errors = checkTrd(parsed, requirements)
        .filter((p) => p.severity === "error")
        .map((p) => p.message);
      blockers.push(...documentBlockers("TRD", trd, errors));
      for (const q of decisions) blockers.push(`Answer the ${q.agent} agent's decision: ${q.question}`);
      for (const r of coverage(requirements, parsed, signOff?.requirements ?? null)) {
        if (r.state === "open") blockers.push(`${r.id} is not covered by the TRD.`);
        if (r.state === "decision") blockers.push(`${r.id} has an open decision in the TRD.`);
        if (r.state === "stale") blockers.push(`${r.id} is stale: ${r.staleReasons.join(" ")}`);
      }
      return [...new Set(blockers)];
    }
    if (gate === "accept_evidence") return evidence.ok ? [] : [evidence.reason];
    return ["Arrives with the reviewer agent in M2."];
  };

  const changedSince = signOff ? changedRequirements(signOff.requirements, requirements) : [];
  const views = GATE_TYPES.map((gate): GateView => {
    const current = history.find((h) => h.gate === gate) ?? null;
    const given = current?.decision === "approved";
    const again = gate === "prd_signoff" && given ? changedSince : [];
    // Accepted evidence goes stale when a later build, test run or data diff replaces it.
    const stale =
      gate === "accept_evidence" && given && evidence.ok && !acceptsRuns(current, runIds(evidence.runs))
        ? "The build, tests or data diff ran again after the evidence was accepted. Accept it again."
        : null;
    return {
      gate,
      label: GATE_LABELS[gate],
      required: gate === "prd_signoff" || policy.includes(gate),
      approvers: null,
      state: current ? current.decision : "none",
      current,
      blockers: given && again.length === 0 && !stale ? [] : blockersFor(gate),
      changedSince: again,
      stale,
    };
  });
  return { views, prd, trd };
}

/**
 * Give a gate as Grain itself when the policy does not ask a person for it (M5 task 4, decision 88),
 * with the same checks as a person's approval. Returns why it was not given; empty when it was given
 * or already is.
 */
export async function giveGateAsGrain(
  deps: DocumentApiDeps,
  issue: Issue,
  gate: Exclude<GateType, "prd_signoff">,
  reason: string,
): Promise<string[]> {
  const { views, trd } = await assess(deps, issue);
  const view = views.find((v) => v.gate === gate)!;
  if (view.state === "approved" && view.stale === null) return [];
  if (view.required)
    return [`${view.label} is for a person to give: the policy requires it at this risk tier.`];
  if (view.blockers.length > 0) return view.blockers;
  const evidence = gate === "accept_evidence" ? await evidenceReady(deps.db, issue.id) : null;
  const snapshot = evidence?.ok
    ? { runs: runIds(evidence.runs), required: false }
    : { ...committed(trd), required: false };
  await approveGate(deps.db, issue.id, gate, GRAIN, reason, snapshot, view.state === "approved");
  return [];
}

const gateParam = (req: Request, res: Response): GateType | null => {
  const gate = String(req.params.gate ?? "");
  if (!isGateType(gate)) {
    res.status(404).json({ error: "No such gate." });
    return null;
  }
  return gate;
};

const reasonOf = (body: unknown, required: boolean): string | null => {
  const reason = (body as { reason?: unknown } | null)?.reason ?? "";
  if (typeof reason !== "string" || reason.length > MAX_REASON) return null;
  if (required && !reason.trim()) return null;
  return reason.trim();
};

/** Whether a gate can be given now, or given again. */
const givable = (view: GateView) =>
  view.state !== "approved" || view.changedSince.length > 0 || view.stale !== null;

/** The views as one person sees them: who may give each gate, and why they may not. */
function forPerson(views: GateView[], check: (gate: GateType) => ApproverCheck): GateView[] {
  return views.map((view) => {
    const { groups, refusal } = check(view.gate);
    const blockers = refusal && givable(view) ? [refusal, ...view.blockers] : view.blockers;
    return { ...view, approvers: groups, blockers };
  });
}

/**
 * Sign-off and approval routes. With `approvers`, a gate the policy names approver groups for may be
 * given only by their members (decision 89); withdrawing a gate stays open to anyone signed in.
 */
export function registerGateRoutes(app: Application, deps: DocumentApiDeps, approvers?: GateApprovers): void {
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
        if (err instanceof BodyError) res.status(err.status).json({ error: err.message });
        else next(err);
      });
    };

  app.get(
    "/api/issues/:key/gates",
    route(async (req, res, user, issue) => {
      const check = await checkApprovers(approvers, user, forwardedToken(req.headers));
      res.json({
        gates: forPerson((await assess(deps, issue)).views, check),
        history: await gateHistory(deps.db, issue.id),
      });
    }),
  );

  app.post(
    "/api/issues/:key/gates/:gate/approve",
    route(async (req, res, user, issue) => {
      const gate = gateParam(req, res);
      if (!gate) return;
      const reason = reasonOf(await requestJson(req), false);
      if (reason === null) {
        res
          .status(400)
          .json({ error: `reason: optional text of at most ${MAX_REASON} characters`, field: "reason" });
        return;
      }
      const { views, prd, trd } = await assess(deps, issue);
      const view = views.find((v) => v.gate === gate)!;
      const again = view.state === "approved" && (view.changedSince.length > 0 || view.stale !== null);
      if (view.state === "approved" && !again) {
        res.status(409).json({ error: `${view.label} is already given.` });
        return;
      }
      const check = await checkApprovers(approvers, user, forwardedToken(req.headers));
      const who = check(gate);
      if (who.refusal) {
        res.status(403).json({ error: who.refusal, approvers: who.groups });
        return;
      }
      if (view.blockers.length > 0) {
        res.status(422).json({ error: `${view.label} cannot be given yet.`, blockers: view.blockers });
        return;
      }
      const evidence = gate === "accept_evidence" ? await evidenceReady(deps.db, issue.id) : null;
      const snapshot =
        gate === "prd_signoff"
          ? { ...committed(prd), requirements: requirementsOf(prd.markdown), required: view.required }
          : evidence?.ok
            ? { runs: runIds(evidence.runs), required: view.required }
            : { ...committed(trd), required: view.required };
      // The approver group the person gave it as, so the audit log shows why they could.
      const record = who.via ? { ...snapshot, approverGroup: who.via } : snapshot;
      await approveGate(deps.db, issue.id, gate, user, reason, record, again);
      res.json({
        gates: forPerson((await assess(deps, issue)).views, check),
        history: await gateHistory(deps.db, issue.id),
      });
    }),
  );

  app.post(
    "/api/issues/:key/gates/:gate/withdraw",
    route(async (req, res, user, issue) => {
      const gate = gateParam(req, res);
      if (!gate) return;
      const reason = reasonOf(await requestJson(req), true);
      if (reason === null) {
        res
          .status(400)
          .json({ error: `reason: say why, in at most ${MAX_REASON} characters`, field: "reason" });
        return;
      }
      const cleared = await clearGates(deps.db, issue.id, [gate], user, reason);
      if (cleared.length === 0) {
        res
          .status(409)
          .json({ error: `${GATE_LABELS[gate]} is not given, so there is nothing to withdraw.` });
        return;
      }
      res.json({
        gates: forPerson(
          (await assess(deps, issue)).views,
          await checkApprovers(approvers, user, forwardedToken(req.headers)),
        ),
        history: await gateHistory(deps.db, issue.id),
      });
    }),
  );
}
