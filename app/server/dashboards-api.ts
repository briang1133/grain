// The dashboards on the Verify page (M4 tasks 6 and 7): for each dashboard spec in the issue's TRD,
// what the file on the issue branch changes compared with the default branch, in plain language,
// what the spec asks for that the file does not do, and a link to the issue's dev dashboard. The
// change list is worked out from the two files each time, so it always matches the branch; the dev
// dashboard is found by name as the app's service principal (decision 80). Nothing here writes.
import type { Application, NextFunction, Request, Response } from "express";
import type { EngineWorkspace, GrainConfig } from "@grain/core";
import { dashboardBlocks, parseTrd, specPath } from "@grain/core/documents";
import {
  dashboardChanges,
  dashboardProblems,
  dashboardUrl,
  devDashboardName,
  listDashboards,
  parseDashboard,
  unmetSpec,
  type DashboardChange,
  type DashboardSpec,
} from "@grain/core/dashboards";
import { issueBranch, parseIssueKey } from "@grain/core/issues";
import { getDraft, getIssue, type SqlClient } from "@grain/db";
import type { SpecRepo } from "@grain/github";
import { signedInUser } from "./identity.ts";

export interface DashboardsApiDeps {
  db: SqlClient;
  databaseReady: () => boolean;
  config: () => Promise<{ ok: true; config: GrainConfig } | { ok: false; reason: string }>;
  specRepo: () => SpecRepo | null;
  /** The workspace API as the app's service principal, to find the dev dashboards. */
  workspace: EngineWorkspace;
  /** The workspace's URL, for links; null when the app does not know it. */
  workspaceUrl: string | null;
}

export interface DashboardView {
  name: string;
  title: string;
  path: string;
  /** Whether the file is on the issue branch yet, and whether the default branch has it. */
  onBranch: boolean;
  onMain: boolean;
  changes: DashboardChange[];
  /** What the spec asks for that the change list does not show. */
  unmet: string[];
  /** Grain's checks on the file. */
  problems: string[];
  dev: { id: string; name: string; url: string | null } | null;
}

export interface DashboardsView {
  dashboards: DashboardView[];
  /** Why part of the view could not be worked out, when it could not. */
  warning: string | null;
}

/** The workspace URL from the host Databricks Apps sets, with a scheme and without a final slash. */
export function workspaceUrlFrom(host: string | undefined): string | null {
  if (!host?.trim()) return null;
  const url = /^https?:\/\//.test(host.trim()) ? host.trim() : `https://${host.trim()}`;
  return url.replace(/\/+$/, "");
}

/** One dashboard's view from its spec and its file on each branch. Pure, for tests. */
export function dashboardView(
  spec: DashboardSpec,
  path: string,
  branchText: string | null,
  mainText: string | null,
  dev: { id: string; name: string } | null,
  workspaceUrl: string | null,
): DashboardView {
  const view: DashboardView = {
    name: spec.name,
    title: spec.title,
    path,
    onBranch: branchText !== null,
    onMain: mainText !== null,
    changes: [],
    unmet: [],
    problems: [],
    dev: dev && { ...dev, url: workspaceUrl ? dashboardUrl(workspaceUrl, dev.id) : null },
  };
  if (branchText === null) return view;
  const { dashboard, problems } = parseDashboard(branchText);
  if (!dashboard) return { ...view, problems: problems.map((p) => `${path} ${p.message}`) };
  const main = mainText === null ? null : parseDashboard(mainText).dashboard;
  view.changes = dashboardChanges(main, dashboard);
  view.unmet = unmetSpec(spec, view.changes);
  view.problems = dashboardProblems(dashboard).map((p) => `${p.at} ${p.message}`);
  return view;
}

const empty = (warning: string | null): DashboardsView => ({ dashboards: [], warning });

export function registerDashboardRoutes(app: Application, deps: DashboardsApiDeps): void {
  app.get("/api/issues/:key/dashboards", (req: Request, res: Response, next: NextFunction) => {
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
      const status = await deps.config();
      if (!status.ok) {
        res.json(
          empty(`The analytics repo's config is ${status.reason}, so Grain cannot read the dashboards.`),
        );
        return;
      }
      const repo = deps.specRepo();
      if (!repo) {
        res.json(empty("The analytics repo is not configured for the app. Setup shows why."));
        return;
      }
      const { config } = status;
      const branch = issue.branch ?? issueBranch(issue.key);
      const draft = await getDraft(deps.db, id, "trd");
      const trd =
        draft?.content ??
        (await repo.readFile(specPath(config.paths.specs, issue.key, "trd"), branch))?.content ??
        "";
      const specs = dashboardBlocks(parseTrd(trd).trd.changes)
        .map((b) => b.spec)
        .filter((s): s is DashboardSpec => s !== null);
      if (specs.length === 0) {
        res.json(empty(null));
        return;
      }

      let warning: string | null = null;
      let devDashboards: { id: string; name: string }[] = [];
      try {
        devDashboards = await listDashboards(deps.workspace, (n) => n.startsWith(`[${issue.key}] `));
      } catch (err) {
        warning = `The workspace did not list the dev dashboards: ${(err as Error).message.split("\n")[0]}`;
      }
      const dashboards = await Promise.all(
        specs.map(async (spec) => {
          const path = `${config.paths.dashboards}/${spec.name}.lvdash.json`;
          const [onBranch, onMain] = await Promise.all([
            repo.readFile(path, branch),
            repo.readFile(path, config.git.default_branch),
          ]);
          const name = devDashboardName(issue.key, spec.title);
          return dashboardView(
            spec,
            path,
            onBranch?.content ?? null,
            onMain?.content ?? null,
            devDashboards.find((d) => d.name === name) ?? null,
            deps.workspaceUrl,
          );
        }),
      );
      res.json({ dashboards, warning } satisfies DashboardsView);
    })().catch(next);
  });
}
