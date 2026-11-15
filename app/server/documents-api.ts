// Spec documents API (issue #16): read and save PRD drafts. Commit to Git arrives in issue #18.
import type { Application, NextFunction, Request, Response } from "express";
import {
  emptyPrd,
  parsePrd,
  readPrdInput,
  renderPrd,
  specPath,
  type Prd,
  type PrdProblem,
} from "@grain/core/documents";
import { parseIssueKey } from "@grain/core/issues";
import { getDraft, getIssue, saveDraft, type Draft, type Issue, type SqlClient } from "@grain/db";
import { BodyError, requestJson, signedInUser } from "./identity.ts";

export interface DocumentApiDeps {
  db: SqlClient;
  databaseReady: () => boolean;
  /** The analytics repo's specs folder, from `.grain/grain.yml` (`paths.specs`). */
  specsDir: () => Promise<string>;
}

/** A PRD draft is at most 200 KB of Markdown; the JSON form is a little larger. */
const MAX_BODY = 256 * 1024;

export interface PrdView {
  path: string;
  /** Where the content came from: a saved draft, or a new empty PRD. */
  source: "draft" | "new";
  markdown: string;
  prd: Prd;
  problems: PrdProblem[];
  draft: Pick<Draft, "version" | "updatedBy" | "updatedAt"> | null;
}

async function view(deps: DocumentApiDeps, issue: Issue, draft: Draft | null): Promise<PrdView> {
  const markdown = draft?.content ?? renderPrd(emptyPrd(), issue.key, issue.title);
  const { prd, problems } = parsePrd(markdown);
  return {
    path: specPath(await deps.specsDir(), issue.key, "prd"),
    source: draft ? "draft" : "new",
    markdown,
    prd,
    problems,
    draft: draft ? { version: draft.version, updatedBy: draft.updatedBy, updatedAt: draft.updatedAt } : null,
  };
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
        else next(err);
      });
    };

  app.get(
    "/api/issues/:key/prd",
    route(async (_req, res, _user, issue) => {
      res.json(await view(deps, issue, await getDraft(deps.db, issue.id, "prd")));
    }),
  );

  app.put(
    "/api/issues/:key/prd",
    route(async (req, res, user, issue) => {
      const body = (await requestJson(req, MAX_BODY)) as { version?: unknown; prd?: unknown } | null;
      const version = body?.version;
      if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) {
        res.status(400).json({
          error: "version: the draft version the edit was made against (0 for a new draft)",
          field: "version",
        });
        return;
      }
      let prd: Prd;
      try {
        prd = readPrdInput(body?.prd);
      } catch (err) {
        res.status(400).json({ error: (err as Error).message, field: "prd" });
        return;
      }
      const markdown = renderPrd(prd, issue.key, issue.title);
      const result = await saveDraft(deps.db, user, issue.id, "prd", version, markdown);
      if (result.state === "conflict") {
        res.status(409).json({
          error:
            "Someone else saved this PRD since you opened it. Their version is shown; redo your change on it.",
          current: await view(deps, issue, result.draft),
        });
        return;
      }
      res.json(await view(deps, issue, result.draft));
    }),
  );
}
