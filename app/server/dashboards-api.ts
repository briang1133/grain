// The dashboards on the Verify page (M4 tasks 6 and 7): for each dashboard spec in the issue's TRD,
// what the file on the issue branch changes compared with the default branch, in plain language,
// what the spec asks for that the file does not do, and a link to the issue's dev dashboard. The
// change list is worked out from the two files each time, so it always matches the branch; the dev
// dashboard is found by name as the app's service principal (decision 80).
//
// Pull-back (M4 task 9): when someone has edited the dev dashboard in the workspace's editor, the
// view lists what the edit changes compared with the branch, and a person can pull it into the
// branch: Grain cleans the editor's file (decision 80), refuses it if it fails Grain's checks, commits
// it to the issue branch in that person's name, and writes the decision to the audit log.
import type { Application, NextFunction, Request, Response } from "express";
import { gitPerson, type EngineWorkspace, type GrainConfig } from "@grain/core";
import { dashboardBlocks, parseTrd, specPath } from "@grain/core/documents";
import {
  cleanDashboardFile,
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
import { getDraft, getIssue, recordEvent, type Issue, type SqlClient } from "@grain/db";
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
  /**
   * What the dev dashboard, as edited in the workspace, changes compared with the file on the issue
   * branch; empty when they match or there is no dev dashboard. A person can pull these into the branch.
   */
  edited: DashboardChange[];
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

/**
 * What the dev dashboard's file, as the editor saved it, changes compared with the branch's file.
 * The API's per-dataset catalog and schema are removed first, so they never count as an edit.
 */
export function editorChanges(branchText: string | null, devText: string | null): DashboardChange[] {
  if (branchText === null || devText === null) return [];
  const branch = parseDashboard(branchText).dashboard;
  let cleaned: string;
  try {
    cleaned = cleanDashboardFile(devText);
  } catch {
    return [];
  }
  const dev = parseDashboard(cleaned).dashboard;
  return branch && dev ? dashboardChanges(branch, dev) : [];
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
    edited: [],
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

type Loaded =
  | { ok: false; status: number; error?: string; view?: DashboardsView }
  | {
      ok: true;
      issue: Issue;
      config: GrainConfig;
      repo: SpecRepo;
      branch: string;
      specs: DashboardSpec[];
      dev: { id: string; name: string }[];
      warning: string | null;
    };

/** The issue, its dashboard specs and its dev dashboards, or the answer to give instead. */
async function load(deps: DashboardsApiDeps, req: Request): Promise<Loaded> {
  if (!signedInUser(req.headers))
    return { ok: false, status: 401, error: "Not signed in through the workspace." };
  if (!deps.databaseReady())
    return { ok: false, status: 503, error: "The app database is not ready. Setup shows why." };
  const id = parseIssueKey(String(req.params.key ?? ""));
  const issue = id === null ? null : await getIssue(deps.db, id);
  if (!issue) return { ok: false, status: 404, error: "No such issue." };
  const status = await deps.config();
  if (!status.ok)
    return {
      ok: false,
      status: 200,
      view: empty(`The analytics repo's config is ${status.reason}, so Grain cannot read the dashboards.`),
    };
  const repo = deps.specRepo();
  if (!repo)
    return {
      ok: false,
      status: 200,
      view: empty("The analytics repo is not configured for the app. Setup shows why."),
    };
  const { config } = status;
  const branch = issue.branch ?? issueBranch(issue.key);
  const draft = await getDraft(deps.db, issue.id, "trd");
  const trd =
    draft?.content ??
    (await repo.readFile(specPath(config.paths.specs, issue.key, "trd"), branch))?.content ??
    "";
  const specs = dashboardBlocks(parseTrd(trd).trd.changes)
    .map((b) => b.spec)
    .filter((s): s is DashboardSpec => s !== null);
  if (specs.length === 0) return { ok: false, status: 200, view: empty(null) };
  let warning: string | null = null;
  let dev: { id: string; name: string }[] = [];
  try {
    dev = await listDashboards(deps.workspace, (n) => n.startsWith(`[${issue.key}] `));
  } catch (err) {
    warning = `The workspace did not list the dev dashboards: ${(err as Error).message.split("\n")[0]}`;
  }
  return { ok: true, issue, config, repo, branch, specs, dev, warning };
}

const answer = (res: Response, l: Extract<Loaded, { ok: false }>) =>
  l.view ? res.status(l.status).json(l.view) : res.status(l.status).json({ error: l.error });

const filePath = (config: GrainConfig, spec: DashboardSpec) =>
  `${config.paths.dashboards}/${spec.name}.lvdash.json`;

/** The dev dashboard's file as the editor last saved it (its draft). */
async function devFile(ws: EngineWorkspace, id: string): Promise<string | null> {
  const d = await ws.call<{ serialized_dashboard?: string }>(
    "GET",
    `/api/2.0/lakeview/dashboards/${encodeURIComponent(id)}`,
  );
  return d.serialized_dashboard ?? null;
}

export function registerDashboardRoutes(app: Application, deps: DashboardsApiDeps): void {
  app.get("/api/issues/:key/dashboards", (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const l = await load(deps, req);
      if (!l.ok) {
        answer(res, l);
        return;
      }
      let warning = l.warning;
      const dashboards = await Promise.all(
        l.specs.map(async (spec) => {
          const path = filePath(l.config, spec);
          const [onBranch, onMain] = await Promise.all([
            l.repo.readFile(path, l.branch),
            l.repo.readFile(path, l.config.git.default_branch),
          ]);
          const name = devDashboardName(l.issue.key, spec.title);
          const dev = l.dev.find((d) => d.name === name) ?? null;
          const view = dashboardView(
            spec,
            path,
            onBranch?.content ?? null,
            onMain?.content ?? null,
            dev,
            deps.workspaceUrl,
          );
          if (dev && onBranch)
            try {
              view.edited = editorChanges(onBranch.content, await devFile(deps.workspace, dev.id));
            } catch (err) {
              warning ??= `The workspace did not return the dev dashboard ${name}: ${(err as Error).message.split("\n")[0]}`;
            }
          return view;
        }),
      );
      res.json({ dashboards, warning } satisfies DashboardsView);
    })().catch(next);
  });

  // Pull an edit made in the workspace's editor into the issue branch (M4 task 9).
  app.post("/api/issues/:key/dashboards/:name/pull", (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const l = await load(deps, req);
      if (!l.ok) {
        if (l.view) res.status(409).json({ error: l.view.warning ?? "The TRD specifies no dashboard." });
        else answer(res, l);
        return;
      }
      const user = signedInUser(req.headers)!;
      const spec = l.specs.find((s) => s.name === String(req.params.name ?? ""));
      if (!spec) {
        res.status(404).json({ error: "The TRD specifies no dashboard by that name." });
        return;
      }
      const name = devDashboardName(l.issue.key, spec.title);
      const dev = l.dev.find((d) => d.name === name);
      if (!dev) {
        res.status(409).json({ error: l.warning ?? `There is no dev dashboard ${name} to pull from.` });
        return;
      }
      const path = filePath(l.config, spec);
      const current = await l.repo.readFile(path, l.branch);
      if (!current) {
        res.status(409).json({ error: `${path} is not on ${l.branch} yet. Build with the agent first.` });
        return;
      }
      const raw = await devFile(deps.workspace, dev.id);
      const edited = editorChanges(current.content, raw);
      if (!raw || edited.length === 0) {
        res
          .status(409)
          .json({ error: "The dev dashboard matches the file on the branch; there is nothing to pull." });
        return;
      }
      const content = cleanDashboardFile(raw);
      const problems = dashboardProblems(parseDashboard(content).dashboard!).map(
        (p) => `${p.at} ${p.message}`,
      );
      if (problems.length > 0) {
        res.status(422).json({
          error: `The edit cannot go into the branch as it is: ${problems.join("; ")}. Change it in the editor and pull again.`,
          problems,
        });
        return;
      }
      const written = await l.repo.writeFile({
        path,
        branch: l.branch,
        content,
        message: `${l.issue.key}: pull the dev dashboard edits into ${path}\n\n${edited.map((c) => `- ${c.text}`).join("\n")}\n\nPulled from the workspace editor through Grain.`,
        author: gitPerson(user),
        sha: current.sha,
      });
      if (written.state === "conflict") {
        res.status(409).json({ error: `${path} changed on ${l.branch} meanwhile. Reload and pull again.` });
        return;
      }
      await recordEvent(deps.db, {
        issueId: l.issue.id,
        actorType: "user",
        actor: user,
        type: "dashboard.pulled",
        payload: {
          dashboard: spec.name,
          path,
          dashboardId: dev.id,
          commit: written.commitSha,
          changes: edited,
        },
      });
      res.json({ commit: written.commitSha, url: written.commitUrl, changes: edited });
    })().catch(next);
  });
}
