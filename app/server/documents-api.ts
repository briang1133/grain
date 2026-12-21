// Spec documents API: PRD (issue #16) and TRD (issue #17) drafts, committing them to the issue's
// branch in the analytics repo (issue #18), and revising one section with the model (issue #19).
import { randomBytes } from "node:crypto";
import type { Application, NextFunction, Request, Response } from "express";
import { gitPerson, ModelError, type ModelProvider } from "@grain/core";
import {
  changedRequirements,
  checkReviseInput,
  checkTrd,
  cleanRevision,
  coverage,
  emptyPrd,
  emptyTrd,
  parsePrd,
  parseTrd,
  readPrdInput,
  readTrdInput,
  renderPrd,
  renderTrd,
  revisePrompt,
  PRD_SECTIONS,
  specPath,
  TRD_SECTIONS,
  type Criterion,
  type Prd,
  type PrdProblem,
  type Trd,
} from "@grain/core/documents";
import { issueBranch, parseIssueKey } from "@grain/core/issues";
import {
  clearGates,
  getDraft,
  lastPrdSignOff,
  getIssue,
  rebaseDraft,
  recordCommit,
  recordEvent,
  saveDraft,
  type DocType,
  type Draft,
  type Issue,
  type SqlClient,
} from "@grain/db";
import { GitHubError, type SpecFile, type SpecRepo } from "@grain/github";
import { BodyError, requestJson, signedInUser } from "./identity.ts";

export interface DocumentApiDeps {
  db: SqlClient;
  databaseReady: () => boolean;
  /** The analytics repo's specs folder, from `.grain/grain.yml` (`paths.specs`). */
  specsDir: () => Promise<string>;
  /** The analytics repo through the GitHub App, or null when it is not configured. */
  specRepo: () => SpecRepo | null;
  /** The model that revises sections, or null when none is configured. */
  model: () => ModelProvider | null;
  /** Called after a document is committed, for example to score the issue's risk from its TRD. */
  onCommitted?: (issue: Issue, doc: DocType, user: string) => void;
}

/** The agent's name in the audit log. */
export const REVISE_AGENT = "revise-agent";

/** A draft is at most 200 KB of Markdown; the JSON form is a little larger. */
const MAX_BODY = 256 * 1024;

type Problem = PrdProblem;

export interface CommitState {
  branch: string;
  /** The draft has changes that are not in Git. */
  uncommitted: boolean;
  lastCommit: { sha: string; by: string; at: string } | null;
}

interface ViewBase {
  path: string;
  /** Where the content came from: a saved draft, the file in Git, or a new empty document. */
  source: "draft" | "git" | "new";
  markdown: string;
  problems: Problem[];
  draft: { version: number; updatedBy: string; updatedAt: string } | null;
  /** The Git blob the content is based on; a new draft sends it back as `base`. */
  baseBlobSha: string | null;
  commit: CommitState;
}

export interface PrdView extends ViewBase {
  prd: Prd;
}

export interface TrdView extends ViewBase {
  trd: Trd;
  /** The PRD's requirements, to carry into the TRD and to check the carried criteria against. */
  prdRequirements: Criterion[];
}

const unique = (problems: Problem[]) =>
  problems.filter((p, i) => problems.findIndex((q) => q.at === p.at && q.message === p.message) === i);

/** The file on the issue's branch, or null when Git is not configured or has no such file. */
async function readGit(deps: DocumentApiDeps, issue: Issue, path: string): Promise<SpecFile | null> {
  const repo = deps.specRepo();
  if (!repo) return null;
  return repo.readFile(path, issue.branch ?? issueBranch(issue.key));
}

export interface Source {
  path: string;
  source: ViewBase["source"];
  markdown: string;
  baseBlobSha: string | null;
  draft: Draft | null;
}

/** The document as it stands: the saved draft, else the file on the issue's branch, else empty. */
export async function resolve(
  deps: DocumentApiDeps,
  issue: Issue,
  type: DocType,
  draft: Draft | null,
  empty: string,
): Promise<Source> {
  const path = specPath(await deps.specsDir(), issue.key, type);
  if (draft) return { path, source: "draft", markdown: draft.content, baseBlobSha: draft.baseBlobSha, draft };
  const git = await readGit(deps, issue, path);
  if (git) return { path, source: "git", markdown: git.content, baseBlobSha: git.sha, draft: null };
  return { path, source: "new", markdown: empty, baseBlobSha: null, draft: null };
}

function base(issue: Issue, s: Source): Omit<ViewBase, "problems"> {
  const d = s.draft;
  return {
    path: s.path,
    source: s.source,
    markdown: s.markdown,
    baseBlobSha: s.baseBlobSha,
    draft: d ? { version: d.version, updatedBy: d.updatedBy, updatedAt: d.updatedAt } : null,
    commit: {
      branch: issue.branch ?? issueBranch(issue.key),
      uncommitted: Boolean(d && d.committedVersion !== d.version),
      lastCommit:
        d?.committedCommitSha && d.committedBy && d.committedAt
          ? { sha: d.committedCommitSha, by: d.committedBy, at: d.committedAt }
          : null,
    },
  };
}

interface DocKind<V> {
  type: DocType;
  /** The request body field holding the document. */
  field: "prd" | "trd";
  label: string;
  /** Prose sections the agent may revise, by key, with their headings. */
  prose: Map<string, string>;
  read: (value: unknown) => unknown;
  render: (doc: never, key: string, title: string) => string;
  view: (deps: DocumentApiDeps, issue: Issue, draft: Draft | null) => Promise<V>;
}

const prdKind: DocKind<PrdView> = {
  type: "prd",
  field: "prd",
  label: "PRD",
  prose: new Map(PRD_SECTIONS.filter((x) => x.key !== "requirements").map((x) => [x.key, x.heading])),
  read: readPrdInput,
  render: renderPrd as (doc: never, key: string, title: string) => string,
  async view(deps, issue, draft) {
    const s = await resolve(deps, issue, "prd", draft, renderPrd(emptyPrd(), issue.key, issue.title));
    const { prd, problems } = parsePrd(s.markdown);
    return { ...base(issue, s), prd, problems };
  },
};

const trdKind: DocKind<TrdView> = {
  type: "trd",
  field: "trd",
  label: "TRD",
  prose: new Map(TRD_SECTIONS.filter((x) => x.key !== "criteria").map((x) => [x.key, x.heading])),
  read: readTrdInput,
  render: renderTrd as (doc: never, key: string, title: string) => string,
  async view(deps, issue, draft) {
    const prdSource = await resolve(deps, issue, "prd", await getDraft(deps.db, issue.id, "prd"), "");
    const prdRequirements = parsePrd(prdSource.markdown).prd.requirements.map(({ id, text, acceptance }) => ({
      id,
      text,
      acceptance,
    }));
    const s = await resolve(deps, issue, "trd", draft, renderTrd(emptyTrd(), issue.key, issue.title));
    const { trd, problems } = parseTrd(s.markdown);
    return {
      ...base(issue, s),
      trd,
      prdRequirements,
      problems: unique([...problems, ...checkTrd(trd, prdRequirements)]),
    };
  },
};

const isVersion = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** Requirements of a document's current text, as they would be carried into the TRD. */
export const requirementsOf = (markdown: string): Criterion[] =>
  parsePrd(markdown).prd.requirements.map(({ id, text, acceptance }) => ({ id, text, acceptance }));

/**
 * After a PRD save: if a requirement differs from the last sign-off, clear the design approval, so
 * the design must be approved again against the changed requirement. The PRD sign-off stands
 * (decision 37). Returns the gates cleared.
 */
async function clearIfRequirementsChanged(
  deps: DocumentApiDeps,
  issue: Issue,
  user: string,
  markdown: string,
) {
  const signOff = await lastPrdSignOff(deps.db, issue.id);
  if (!signOff) return [];
  const changed = changedRequirements(signOff.requirements, requirementsOf(markdown));
  if (changed.length === 0) return [];
  return clearGates(
    deps.db,
    issue.id,
    ["approve_design"],
    user,
    `${changed.join(", ")} changed after the PRD was signed off`,
    { changed },
  );
}

export function registerDocumentRoutes(app: Application, deps: DocumentApiDeps): void {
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
        // GitHub's own response is never passed on; the message names the step and the status.
        else if (err instanceof GitHubError || err instanceof ModelError)
          res.status(502).json({ error: err.message });
        else next(err);
      });
    };

  // Requirement coverage: each PRD requirement, where the TRD covers it, and whether that is stale.
  app.get(
    "/api/issues/:key/coverage",
    route(async (_req, res, _user, issue) => {
      const prd = await resolve(deps, issue, "prd", await getDraft(deps.db, issue.id, "prd"), "");
      const trd = await resolve(deps, issue, "trd", await getDraft(deps.db, issue.id, "trd"), "");
      const signOff = await lastPrdSignOff(deps.db, issue.id);
      res.json({
        signedOff: signOff ? { by: signOff.decidedBy, at: signOff.decidedAt } : null,
        requirements: coverage(
          requirementsOf(prd.markdown),
          parseTrd(trd.markdown).trd,
          signOff?.requirements ?? null,
        ),
      });
    }),
  );

  for (const kind of [prdKind, trdKind] as DocKind<PrdView | TrdView>[]) {
    const path = `/api/issues/:key/${kind.type}`;

    app.get(
      path,
      route(async (_req, res, _user, issue) => {
        res.json(await kind.view(deps, issue, await getDraft(deps.db, issue.id, kind.type)));
      }),
    );

    app.put(
      path,
      route(async (req, res, user, issue) => {
        const body = (await requestJson(req, MAX_BODY)) as Record<string, unknown> | null;
        const version = body?.version;
        if (!isVersion(version)) {
          res.status(400).json({
            error: "version: the draft version the edit was made against (0 for a new draft)",
            field: "version",
          });
          return;
        }
        const baseSha = body?.base;
        if (
          baseSha !== undefined &&
          baseSha !== null &&
          (typeof baseSha !== "string" || !/^[0-9a-f]{40,64}$/.test(baseSha))
        ) {
          res.status(400).json({ error: "base: the Git blob the new draft started from", field: "base" });
          return;
        }
        let doc: unknown;
        try {
          doc = kind.read(body?.[kind.field]);
        } catch (err) {
          res.status(400).json({ error: (err as Error).message, field: kind.field });
          return;
        }
        const markdown = kind.render(doc as never, issue.key, issue.title);
        const result = await saveDraft(
          deps.db,
          user,
          issue.id,
          kind.type,
          version,
          markdown,
          baseSha ?? null,
        );
        if (result.state === "conflict") {
          res.status(409).json({
            error: `Someone else saved this ${kind.label} since you opened it.`,
            current: await kind.view(deps, issue, result.draft),
          });
          return;
        }
        // Changing a signed-off requirement reopens the design (decision 37).
        const cleared =
          kind.type === "prd" ? await clearIfRequirementsChanged(deps, issue, user, markdown) : [];
        res.json({ ...(await kind.view(deps, issue, result.draft)), cleared });
      }),
    );

    // Commit the saved draft to the issue's branch, with the signed-in engineer as author.
    app.post(
      `${path}/commit`,
      route(async (req, res, user, issue) => {
        const body = (await requestJson(req)) as { version?: unknown } | null;
        if (!isVersion(body?.version)) {
          res.status(400).json({ error: "version: the draft version to commit", field: "version" });
          return;
        }
        const repo = deps.specRepo();
        if (!repo) {
          res.status(409).json({ error: "Configure the analytics repo before committing. See Setup." });
          return;
        }
        const draft = await getDraft(deps.db, issue.id, kind.type);
        if (!draft) {
          res.status(409).json({ error: `Nothing to commit: the ${kind.label} has no saved draft.` });
          return;
        }
        if (draft.version !== body.version) {
          res.status(409).json({
            error: `The ${kind.label} changed since you asked to commit it. Review it and commit again.`,
            current: await kind.view(deps, issue, draft),
          });
          return;
        }
        if (draft.committedVersion === draft.version) {
          res.json(await kind.view(deps, issue, draft));
          return;
        }
        const filePath = specPath(await deps.specsDir(), issue.key, kind.type);
        const branch = issue.branch ?? issueBranch(issue.key);
        const { created } = await repo.ensureBranch(branch);
        const written = await repo.writeFile({
          path: filePath,
          branch,
          content: draft.content,
          message: `${issue.key}: update the ${kind.label}\n\nCommitted from Grain.`,
          author: gitPerson(user),
          sha: draft.baseBlobSha,
        });
        if (written.state === "conflict") {
          const git = await repo.readFile(filePath, branch);
          res.status(409).json({
            error: `${filePath} changed in Git since this draft began. Choose which version to keep.`,
            gitChanged: true,
            git: git ? { markdown: git.content } : null,
            current: await kind.view(deps, issue, draft),
          });
          return;
        }
        const saved = await recordCommit(deps.db, user, issue.id, kind.type, {
          version: draft.version,
          commitSha: written.commitSha,
          blobSha: written.blobSha,
          branch,
          path: filePath,
          branchCreated: created,
        });
        const fresh = (await getIssue(deps.db, issue.id)) ?? issue;
        deps.onCommitted?.(fresh, kind.type, user);
        res.json({ ...(await kind.view(deps, fresh, saved)), commitUrl: written.commitUrl });
      }),
    );

    // Revise one prose section with the model. The result goes back to the editor, which puts it in
    // the section as a draft; nothing is saved or committed here.
    app.post(
      `${path}/revise`,
      route(async (req, res, user, issue) => {
        const body = (await requestJson(req, 64 * 1024)) as Record<string, unknown> | null;
        const section = typeof body?.section === "string" ? body.section : "";
        const heading = kind.prose.get(section);
        if (!heading) {
          res
            .status(400)
            .json({ error: `section: one of ${[...kind.prose.keys()].join(", ")}`, field: "section" });
          return;
        }
        const problem = checkReviseInput({ instruction: body?.instruction, text: body?.text });
        if (problem) {
          res.status(400).json({ error: problem });
          return;
        }
        const model = deps.model();
        if (!model) {
          res.status(409).json({ error: "No model is configured for Grain. See Setup." });
          return;
        }
        const instruction = String(body!.instruction).trim();
        const text = String(body!.text);
        const audit = {
          doc: kind.type,
          section,
          instruction,
          requested_by: user,
          model: model.id,
          chars_before: text.length,
        };
        const prompt = revisePrompt(
          { document: kind.label, heading, instruction, text },
          randomBytes(6).toString("hex"),
        );
        let revised: string;
        try {
          revised = cleanRevision((await model.complete(prompt)).text, heading);
        } catch (err) {
          await recordEvent(deps.db, {
            issueId: issue.id,
            actorType: "agent",
            actor: REVISE_AGENT,
            type: "agent.revise_failed",
            payload: { ...audit, error: (err as Error).message },
          });
          throw err;
        }
        await recordEvent(deps.db, {
          issueId: issue.id,
          actorType: "agent",
          actor: REVISE_AGENT,
          type: "agent.revised_section",
          payload: { ...audit, chars_after: revised.length },
        });
        res.json({ section, text: revised, model: model.id });
      }),
    );

    // Settle a clash with Git: keep the Git file, or keep the draft and replace the Git file next commit.
    app.post(
      `${path}/rebase`,
      route(async (req, res, user, issue) => {
        const body = (await requestJson(req)) as { version?: unknown; keep?: unknown } | null;
        if (!isVersion(body?.version) || (body.keep !== "git" && body.keep !== "mine")) {
          res.status(400).json({ error: "version and keep (git or mine) are required" });
          return;
        }
        const repo = deps.specRepo();
        if (!repo) {
          res.status(409).json({ error: "Configure the analytics repo first. See Setup." });
          return;
        }
        const filePath = specPath(await deps.specsDir(), issue.key, kind.type);
        const git = await repo.readFile(filePath, issue.branch ?? issueBranch(issue.key));
        if (body.keep === "git" && !git) {
          res.status(409).json({ error: `${filePath} is not in Git any more; keep your version instead.` });
          return;
        }
        const result = await rebaseDraft(deps.db, user, issue.id, kind.type, body.version, body.keep, git);
        if (result.state === "conflict") {
          res.status(409).json({
            error: `Someone else saved this ${kind.label} since you opened it.`,
            current: await kind.view(deps, issue, result.draft),
          });
          return;
        }
        res.json(await kind.view(deps, issue, result.draft));
      }),
    );
  }
}
