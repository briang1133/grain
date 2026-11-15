// Spec documents API: read and save PRD (issue #16) and TRD (issue #17) drafts. Commit to Git
// arrives in issue #18.
import type { Application, NextFunction, Request, Response } from "express";
import {
  checkTrd,
  emptyPrd,
  emptyTrd,
  parsePrd,
  parseTrd,
  readPrdInput,
  readTrdInput,
  renderPrd,
  renderTrd,
  specPath,
  type Criterion,
  type Prd,
  type PrdProblem,
  type Trd,
} from "@grain/core/documents";
import { parseIssueKey } from "@grain/core/issues";
import {
  getDraft,
  getIssue,
  saveDraft,
  type DocType,
  type Draft,
  type Issue,
  type SqlClient,
} from "@grain/db";
import { BodyError, requestJson, signedInUser } from "./identity.ts";

export interface DocumentApiDeps {
  db: SqlClient;
  databaseReady: () => boolean;
  /** The analytics repo's specs folder, from `.grain/grain.yml` (`paths.specs`). */
  specsDir: () => Promise<string>;
}

/** A draft is at most 200 KB of Markdown; the JSON form is a little larger. */
const MAX_BODY = 256 * 1024;

type Problem = PrdProblem;

interface DraftInfo {
  version: number;
  updatedBy: string;
  updatedAt: string;
}

interface ViewBase {
  path: string;
  /** Where the content came from: a saved draft, or a new empty document. */
  source: "draft" | "new";
  markdown: string;
  problems: Problem[];
  draft: DraftInfo | null;
}

export interface PrdView extends ViewBase {
  prd: Prd;
}

export interface TrdView extends ViewBase {
  trd: Trd;
  /** The PRD's requirements, to carry into the TRD and to check the carried criteria against. */
  prdRequirements: Criterion[];
}

const draftInfo = (d: Draft | null): DraftInfo | null =>
  d ? { version: d.version, updatedBy: d.updatedBy, updatedAt: d.updatedAt } : null;

const unique = (problems: Problem[]) =>
  problems.filter((p, i) => problems.findIndex((q) => q.at === p.at && q.message === p.message) === i);

interface DocKind<V> {
  type: DocType;
  /** The request body field holding the document. */
  field: "prd" | "trd";
  read: (value: unknown) => unknown;
  render: (doc: never, key: string, title: string) => string;
  view: (deps: DocumentApiDeps, issue: Issue, draft: Draft | null) => Promise<V>;
}

const prdKind: DocKind<PrdView> = {
  type: "prd",
  field: "prd",
  read: readPrdInput,
  render: renderPrd as (doc: never, key: string, title: string) => string,
  async view(deps, issue, draft) {
    const markdown = draft?.content ?? renderPrd(emptyPrd(), issue.key, issue.title);
    const { prd, problems } = parsePrd(markdown);
    return {
      path: specPath(await deps.specsDir(), issue.key, "prd"),
      source: draft ? "draft" : "new",
      markdown,
      prd,
      problems,
      draft: draftInfo(draft),
    };
  },
};

const trdKind: DocKind<TrdView> = {
  type: "trd",
  field: "trd",
  read: readTrdInput,
  render: renderTrd as (doc: never, key: string, title: string) => string,
  async view(deps, issue, draft) {
    const prdDraft = await getDraft(deps.db, issue.id, "prd");
    const prdRequirements = prdDraft
      ? parsePrd(prdDraft.content).prd.requirements.map(({ id, text, acceptance }) => ({
          id,
          text,
          acceptance,
        }))
      : [];
    const markdown = draft?.content ?? renderTrd(emptyTrd(), issue.key, issue.title);
    const { trd, problems } = parseTrd(markdown);
    return {
      path: specPath(await deps.specsDir(), issue.key, "trd"),
      source: draft ? "draft" : "new",
      markdown,
      trd,
      prdRequirements,
      problems: unique([...problems, ...checkTrd(trd, prdRequirements)]),
      draft: draftInfo(draft),
    };
  },
};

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
        if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) {
          res.status(400).json({
            error: "version: the draft version the edit was made against (0 for a new draft)",
            field: "version",
          });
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
        const result = await saveDraft(deps.db, user, issue.id, kind.type, version, markdown);
        if (result.state === "conflict") {
          res.status(409).json({
            error: `Someone else saved this ${kind.type.toUpperCase()} since you opened it.`,
            current: await kind.view(deps, issue, result.draft),
          });
          return;
        }
        res.json(await kind.view(deps, issue, result.draft));
      }),
    );
  }
}
