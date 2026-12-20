// The build agent's dashboards (M4 tasks 3 and 4, decisions 80 and 81). For each dashboard spec in
// the approved TRD: the model edits the `.lvdash.json` file until it passes Grain's checks, the file
// and (for a new dashboard) its prod bundle resource are committed, every object the dashboard
// reads by bare name is made to exist in the issue's dev schema, and one dev dashboard per issue
// and file is created or updated through the API, pointed at the dev schema, and published with
// the viewer's own credentials. The dev schema's readers can open and edit it.
import { randomBytes } from "node:crypto";
import { prodLocation } from "@grain/core";
import {
  applyDashboardEdit,
  checkDashboardFile,
  dashboardEditPrompt,
  readDashboardEdit,
} from "@grain/core/documents";
import {
  dashboardResource,
  dashboardResourcePath,
  datasetReads,
  existingDashboardResource,
  parseDashboard,
  warehouseVariable,
  type DashboardSpec,
} from "@grain/core/dashboards";
import { createMetricViewStatement, layoutFromMetricView, metricViewPath } from "@grain/core/metric-views";
import { WorkspaceError } from "../workspace.ts";
import type { AgentContext } from "./types.ts";

const ATTEMPTS = 3;
/** Where dev dashboards live: a shared folder, because a service principal's home is not documented. */
export const DEV_DASHBOARD_FOLDER = "/Shared/grain/dev-dashboards";
/** A dev dashboard's name: one per issue and dashboard file. */
export const devDashboardName = (issueKey: string, title: string) => `[${issueKey}] ${title}`;

export interface DashboardBuild {
  commit: (path: string, content: string, message: string) => Promise<string>;
  /** Run one statement on the warehouse, in the dev schema. */
  run: (sql: string) => Promise<unknown>;
  branch: string;
  dev: { catalog: string; schema: string };
  warehouseId: string;
}

const q = (s: string) => `\`${s.replaceAll("`", "``")}\``;

/** Whether a table or view exists, by its full name. */
async function exists(ctx: AgentContext, full: string): Promise<boolean> {
  try {
    await ctx.workspace.call("GET", `/api/2.1/unity-catalog/tables/${encodeURIComponent(full)}`);
    return true;
  } catch (err) {
    if (err instanceof WorkspaceError && (err.status === 404 || err.code === "TABLE_DOES_NOT_EXIST"))
      return false;
    throw err;
  }
}

/** Every dashboard in the workspace, not in the trash, whose display name passes `match`. */
export async function findDashboards(
  ctx: Pick<AgentContext, "workspace">,
  match: (displayName: string) => boolean,
): Promise<{ id: string; name: string }[]> {
  const found: { id: string; name: string }[] = [];
  let token = "";
  for (let page = 0; page < 50; page++) {
    const res = await ctx.workspace.call<{
      dashboards?: { dashboard_id: string; display_name?: string; lifecycle_state?: string }[];
      next_page_token?: string;
    }>(
      "GET",
      `/api/2.0/lakeview/dashboards?page_size=1000${token ? `&page_token=${encodeURIComponent(token)}` : ""}`,
    );
    for (const d of res.dashboards ?? [])
      if (d.display_name !== undefined && match(d.display_name) && d.lifecycle_state !== "TRASHED")
        found.push({ id: d.dashboard_id, name: d.display_name });
    if (!res.next_page_token) break;
    token = res.next_page_token;
  }
  return found;
}

/** A principal as the Permissions API names it. */
const principal = (name: string) =>
  name.includes("@")
    ? { user_name: name }
    : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(name)
      ? { service_principal_name: name }
      : { group_name: name };

/** Write the file from the spec with the model, until it passes the checks or the tries run out. */
async function editFile(
  ctx: AgentContext,
  spec: DashboardSpec,
  current: string | null,
  main: string | null,
  branch: string,
): Promise<string> {
  const { config, model, progress } = ctx;
  // The fields of each metric view the dashboard reads, so widgets use real names.
  const views = new Set(spec.datasets.flatMap((d) => (d.metric_view ? [d.metric_view] : [])));
  const now = current ? parseDashboard(current).dashboard : null;
  for (const v of now ? datasetReads(now).metricViews : []) views.add(v);
  const metricViewFields: Record<string, string[]> = {};
  for (const name of views) {
    const file = await ctx.specs.readFile(metricViewPath(config.paths.metric_views, name), branch);
    const layout = file ? layoutFromMetricView(name, file.content).layout : null;
    if (layout) metricViewFields[name] = [...layout.dimensions, ...layout.measures].map((f) => f.name);
  }
  const mainDashboard = main ? parseDashboard(main).dashboard : null;
  let feedback: string[] = [];
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const reply = await model!.complete(
      dashboardEditPrompt({ spec, current, metricViewFields, feedback }, randomBytes(9).toString("hex")),
    );
    const read = readDashboardEdit(reply.text);
    if (!read.ok) {
      feedback = [read.error];
      await progress(`${spec.name}: the model's reply could not be used: ${read.error}`, { attempt });
      continue;
    }
    const applied = applyDashboardEdit(current, read.edit);
    if (!applied.ok) throw new Error(`${spec.name}: ${applied.error}`);
    const problems = checkDashboardFile(applied.text, mainDashboard, spec);
    await progress(
      problems.length === 0
        ? `${spec.name}: the file does what the spec says and runs unchanged in dev and prod`
        : `${spec.name}: attempt ${attempt} has ${problems.length} ${problems.length === 1 ? "problem" : "problems"}: ${problems.slice(0, 2).join(" ")}`,
      { model: reply.model, attempt, problems },
    );
    if (problems.length === 0) return applied.text;
    feedback = problems;
  }
  throw new Error(`${spec.name}: no usable dashboard file after ${ATTEMPTS} tries: ${feedback.join(" ")}`);
}

/**
 * Make every object the dashboard reads by bare name exist in the dev schema (decision 80): a metric
 * view from its file on the branch, a table as a view over prod. What the issue built is left alone.
 */
async function shadow(ctx: AgentContext, text: string, b: DashboardBuild): Promise<string[]> {
  const d = parseDashboard(text).dashboard;
  if (!d) return [];
  const { metricViews, tables } = datasetReads(d);
  const prod = prodLocation(ctx.config.analytical.environments);
  const made: string[] = [];
  for (const name of metricViews) {
    if (await exists(ctx, `${b.dev.catalog}.${b.dev.schema}.${name}`)) continue;
    const file = await ctx.specs.readFile(metricViewPath(ctx.config.paths.metric_views, name), b.branch);
    const layout = file ? layoutFromMetricView(name, file.content).layout : null;
    if (!layout) {
      await ctx.progress(`${name}: no metric view file Grain can read, so the dev dashboard cannot use it`);
      continue;
    }
    await b.run(createMetricViewStatement(b.dev, layout));
    made.push(name);
  }
  for (const name of tables) {
    if (await exists(ctx, `${b.dev.catalog}.${b.dev.schema}.${name}`)) continue;
    if (!prod.schema || !(await exists(ctx, `${prod.catalog}.${prod.schema}.${name}`))) continue;
    await b.run(
      `CREATE VIEW IF NOT EXISTS ${q(b.dev.catalog)}.${q(b.dev.schema)}.${q(name)} AS SELECT * FROM ${q(prod.catalog)}.${q(prod.schema)}.${q(name)}`,
    );
    made.push(name);
  }
  return made;
}

/** Create or update the issue's dev dashboard from the file, publish it, and let the readers edit it. */
async function deployDev(ctx: AgentContext, spec: DashboardSpec, text: string, b: DashboardBuild) {
  const { workspace, issue, config } = ctx;
  const name = devDashboardName(issue.key, spec.title);
  const params = `dataset_catalog=${encodeURIComponent(b.dev.catalog)}&dataset_schema=${encodeURIComponent(b.dev.schema)}`;
  const body = { display_name: name, warehouse_id: b.warehouseId, serialized_dashboard: text };
  const [found] = await findDashboards(ctx, (n) => n === name);
  let dashboardId = found?.id;
  if (dashboardId) {
    await workspace.call("PATCH", `/api/2.0/lakeview/dashboards/${dashboardId}?${params}`, body);
  } else {
    await workspace.call("POST", "/api/2.0/workspace/mkdirs", { path: DEV_DASHBOARD_FOLDER });
    const made = await workspace.call<{ dashboard_id: string }>(
      "POST",
      `/api/2.0/lakeview/dashboards?${params}`,
      {
        ...body,
        parent_path: DEV_DASHBOARD_FOLDER,
      },
    );
    dashboardId = made.dashboard_id;
  }
  await workspace.call("POST", `/api/2.0/lakeview/dashboards/${dashboardId}/published`, {
    embed_credentials: false,
    warehouse_id: b.warehouseId,
  });
  const readers = config.analytical.environments.dev.readers;
  if (readers.length > 0)
    await workspace.call("PATCH", `/api/2.0/permissions/dashboards/${dashboardId}`, {
      access_control_list: readers.map((r) => ({ ...principal(r), permission_level: "CAN_EDIT" })),
    });
  return { name, id: dashboardId };
}

/** Build every dashboard spec: edit and commit the file, add a prod resource if needed, deploy to dev. */
export async function buildDashboards(ctx: AgentContext, specs: DashboardSpec[], b: DashboardBuild) {
  const { config, issue, progress } = ctx;
  const main = config.git.default_branch;
  const built: { name: string; title: string; id: string; path: string }[] = [];
  for (const spec of specs) {
    const path = `${config.paths.dashboards}/${spec.name}.lvdash.json`;
    const current = (await ctx.specs.readFile(path, b.branch))?.content ?? null;
    const onMain = (await ctx.specs.readFile(path, main))?.content ?? null;
    const text = await editFile(ctx, spec, current, onMain, b.branch);
    const sha = await b.commit(path, text, `Dashboard ${spec.name} for ${issue.key}`);
    await progress(`Committed ${path} to ${b.branch}`, { commit: sha });

    // A dashboard without a resource gets one for the prod target, so merging deploys it.
    const resourceFiles = await Promise.all(
      (await ctx.specs.listFiles(config.paths.resources, b.branch))
        .filter((p) => /\.ya?ml$/.test(p))
        .map(async (p) => ({ path: p, content: (await ctx.specs.readFile(p, b.branch))?.content ?? "" })),
    );
    const prod = prodLocation(config.analytical.environments);
    const existing = existingDashboardResource(resourceFiles, path);
    if (existing) {
      await progress(`${existing} already deploys ${path} to prod`);
    } else if (prod.schema) {
      const root = (await ctx.specs.readFile("databricks.yml", b.branch))?.content ?? "";
      const variable = warehouseVariable(root, config.analytical.warehouse);
      const resource = dashboardResourcePath(config.paths.resources, spec.name);
      const rsha = await b.commit(
        resource,
        dashboardResource({
          name: spec.name,
          title: spec.title,
          resourcesDir: config.paths.resources,
          dashboardFile: path,
          prod: { catalog: prod.catalog, schema: prod.schema },
          warehouse: variable ? { variable } : { id: b.warehouseId },
        }),
        `Deploy ${spec.name} to prod (${issue.key})`,
      );
      await progress(
        `Committed ${resource} to ${b.branch}: merging deploys the dashboard to prod${variable ? "" : `. databricks.yml has no variable that looks up ${config.analytical.warehouse}, so the warehouse's ID is written in`}`,
        { commit: rsha },
      );
    } else {
      await progress(
        "Prod has no single schema in .grain/grain.yml, so no prod resource was written; deploy this dashboard to prod yourself.",
      );
    }

    const made = await shadow(ctx, text, b);
    if (made.length > 0)
      await progress(
        `Made ${made.join(", ")} available in ${b.dev.catalog}.${b.dev.schema} for the dev dashboard`,
        { made },
      );
    const dev = await deployDev(ctx, spec, text, b);
    await progress(`Published the dev dashboard "${dev.name}" on ${b.dev.catalog}.${b.dev.schema}`, {
      dashboardId: dev.id,
      link: `/dashboardsv3/${dev.id}/published`,
    });
    built.push({ name: spec.name, title: spec.title, id: dev.id, path });
  }
  return built;
}

/** Give the dev schema's readers what they need to open the dev build (decision 81). */
export async function grantReaders(ctx: AgentContext, b: Pick<DashboardBuild, "run" | "dev">) {
  const readers = ctx.config.analytical.environments.dev.readers;
  for (const r of readers)
    await b.run(`GRANT USE SCHEMA, SELECT ON SCHEMA ${q(b.dev.catalog)}.${q(b.dev.schema)} TO ${q(r)}`);
  if (readers.length > 0)
    await ctx.progress(`Let ${readers.join(", ")} read ${b.dev.catalog}.${b.dev.schema}`, { readers });
}
