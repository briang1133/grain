// The data diff agent (issue #31, decision 56): shows what an issue's change does to its models'
// data. It reruns the issue's dev pipeline, builds main's version of the same models into a second
// dev schema straight after, from the same sources, and compares the two by each model's keys with
// the engine. Comparing with prod instead would mix new source data into the change. It uses no
// language model, and writes only to the issue's two dev schemas.
//
// Metric views (M3) are compared the same way: main's version of each is created in the same second
// schema from main's file, and each measure is compared between the two views, grouped by the TRD's
// compare_by dimensions. Both views read the same sources at query time.
//
// Dashboards (M4) have no rows of their own: for each, the agent records what the file on the issue
// branch changes compared with main's, in plain language, and what the spec asks for that it does
// not do. Their queries read the models and metric views, which are compared above.
//
// A difference is the agent's finding, not its failure: the run succeeds and its summary says what
// changed. The run fails only when it cannot compare at all.
import type { AssetRef, DiffModel, DiffResult, EngineContext } from "@grain/core";
import { describeDiff, devSchemaFor } from "@grain/core";
import {
  dashboardChanges,
  describeDashboardDiff,
  parseDashboard,
  unmetSpec,
  type DashboardDiff,
  type DashboardSpec,
} from "@grain/core/dashboards";
import { dashboardBlocks, layoutBlocks, metricViewBlocks, parseTrd } from "@grain/core/documents";
import { issueBranch } from "@grain/core/issues";
import {
  createMetricViewStatement,
  describeMetricViewDiff,
  layoutFromMetricView,
  measureDiffStatement,
  metricViewPath,
  readMeasureDiff,
  type MeasureDiff,
  type MetricViewDiff,
  type MetricViewLayout,
} from "@grain/core/metric-views";
import { runStatement, warehouseId } from "@grain/engine-lakeflow";
import { gateApproved, latestRun, recordDiffResults, testsGateRefusal } from "@grain/db";
import { currentDocument, ensureDevSchema, sleep } from "./shared.ts";
import type { AgentCode } from "./types.ts";

/** The issue key the baseline is built under: its pipeline and schema names end in `-base` / `_base`. */
const where = (t: { catalog: string; schema: string }) => `${t.catalog}.${t.schema}`;

/** A measure with nothing to compare. */
const NO_VALUES = { groups: null, changed: null, baseTotal: null, issueTotal: null, rows: [] };

export const baselineKey = (issueKey: string) => `${issueKey}-base`;

export const dataDiffAgent: AgentCode = async (ctx) => {
  const { issue, config, db, progress, definition, workspace } = ctx;
  await progress(`Loaded the ${definition.name} agent's definition from the analytics repo`);
  if (!(await gateApproved(db, issue.id, "approve_design")))
    throw new Error(
      "The design is not approved. The data diff compares what was built from an approved design.",
    );
  const build = await latestRun(db, issue.id, "build");
  if (build?.status !== "succeeded")
    throw new Error("Nothing has been built successfully for this issue. Build with the agent first.");
  const refusal = await testsGateRefusal(db, issue.id);
  if (refusal) throw new Error(refusal);

  const trdDoc = await currentDocument(ctx, "trd");
  const changes = parseTrd(trdDoc.markdown).trd.changes;
  const blocks = layoutBlocks(changes);
  const viewBlocks = metricViewBlocks(changes);
  const dashBlocks = dashboardBlocks(changes);
  if (blocks.length === 0 && viewBlocks.length === 0 && dashBlocks.length === 0)
    throw new Error(
      "The approved TRD has no model layouts, metric view layouts or dashboard specs to compare.",
    );
  const broken = [
    ...[...blocks, ...viewBlocks].map((b) => ({ ok: !!b.layout, index: b.index, problems: b.problems })),
    ...dashBlocks.map((b) => ({ ok: !!b.spec, index: b.index, problems: b.problems })),
  ].filter((b) => !b.ok);
  if (broken.length > 0)
    throw new Error(
      `A layout in the TRD is not valid (${broken.map((b) => b.index).join(", ")}): ${broken[0]!.problems.join(" ")}`,
    );
  const specs = dashBlocks.map((b) => b.spec!);
  const layouts = blocks.map((b) => b.layout!);
  const views = viewBlocks.map((b) => b.layout!);

  const paths = {
    pipelines: config.paths.pipelines,
    modelTests: config.paths.model_tests,
    resources: config.paths.resources,
  };
  const on = (branch: string): EngineContext => ({
    paths,
    files: {
      readFile: async (p) => (await ctx.specs.readFile(p, branch))?.content ?? null,
      listFiles: (dir) => ctx.specs.listFiles(dir, branch),
    },
    workspace,
    warehouse: config.analytical.warehouse,
    progress: (m) => progress(m),
  });
  const branch = issue.branch ?? issueBranch(issue.key);
  const main = config.git.default_branch;
  const dev = devSchemaFor(config.analytical.environments, issue.key);
  const baseKey = baselineKey(issue.key);
  const base = devSchemaFor(config.analytical.environments, baseKey);
  const assets: AssetRef[] = layouts.map((l) => ({
    kind: "model",
    name: l.name,
    path: `${paths.pipelines}/${l.name}.sql`,
  }));

  /** The issue's models, then main's, back to back from the same sources, compared by their keys. */
  const diffModels = async (): Promise<DiffResult[]> => {
    // The issue's version, then main's, back to back from the same sources.
    await progress(`Refreshing ${assets.map((a) => a.name).join(", ")} in ${where(dev)} from ${branch}`);
    const refreshed = await ctx.engine.build(on(branch), { issueKey: issue.key, ...dev }, assets);
    const stale = refreshed.filter((r) => !r.ok);
    if (stale.length > 0)
      throw new Error(
        `Refreshing the issue's models failed, so nothing was compared: ${stale.map((r) => `${r.asset.name}: ${r.detail ?? "no reason given"}`).join(" ")}`,
      );

    const onMain: AssetRef[] = [];
    for (const a of assets) if (await ctx.specs.readFile(a.path, main)) onMain.push(a);
    if (onMain.length > 0) {
      await progress(
        `Building main's ${onMain.map((a) => a.name).join(", ")} in ${where(base)} to compare with`,
      );
      await ensureDevSchema(
        workspace,
        base,
        `Grain baseline for ${issue.key}: main's version of its models, for the data diff. Dropped when the issue closes.`,
      );
      const baseline = await ctx.engine.build(on(main), { issueKey: baseKey, ...base }, onMain);
      const failed = baseline.filter((r) => !r.ok);
      if (failed.length > 0)
        throw new Error(
          `Building main's version failed, so nothing was compared: ${failed.map((r) => `${r.asset.name}: ${r.detail ?? "no reason given"}`).join(" ")}`,
        );
    } else {
      await progress(`None of ${assets.map((a) => a.name).join(", ")} is on ${main} yet: each is new`);
    }

    const models: DiffModel[] = layouts.map((l, n) => ({
      asset: assets[n]!,
      keys: l.keys.primary,
      columns: l.columns.map((c) => ({ name: c.name, type: c.type })),
    }));
    return ctx.engine.diff(on(branch), base, dev, models);
  };

  /** Main's version of each metric view, created beside main's models, compared measure by measure. */
  const diffViews = async (list: MetricViewLayout[]): Promise<MetricViewDiff[]> => {
    const warehouse = await warehouseId(workspace, config.analytical.warehouse);
    const run = (sql: string) => runStatement(workspace, sleep, warehouse, dev, sql, 10 * 60_000);
    const out: MetricViewDiff[] = [];
    let baseReady = false;
    for (const view of list) {
      const path = metricViewPath(config.paths.metric_views, view.name);
      const asset = { kind: "metric_view" as const, name: view.name, path };
      const empty = { asset, compareBy: view.compare_by, measures: [] };
      const file = await ctx.specs.readFile(path, main);
      if (!file) {
        out.push({ ...empty, status: "new" });
        continue;
      }
      const before = layoutFromMetricView(view.name, file.content);
      if (!before.layout) {
        const why = before.problems.map((p) => `${p.at} ${p.message}`).join("; ");
        out.push({ ...empty, status: "failed", detail: `main's ${path} ${why}` });
        continue;
      }
      try {
        if (!baseReady) {
          await ensureDevSchema(
            workspace,
            base,
            `Grain baseline for ${issue.key}: main's version of its models and metric views, for the data diff. Dropped when the issue closes.`,
          );
          baseReady = true;
        }
        await run(createMetricViewStatement(base, before.layout));
      } catch (err) {
        out.push({
          ...empty,
          status: "failed",
          detail: `main's version could not be created: ${(err as Error).message.split("\n")[0]}`,
        });
        continue;
      }
      // Group by the dimensions the TRD names that main's version also has.
      const shared = new Set(before.layout.dimensions.map((d) => d.name));
      const compareBy = view.compare_by.filter((d) => shared.has(d));
      const mains = new Set(before.layout.measures.map((m) => m.name));
      const measures: MeasureDiff[] = [];
      for (const m of view.measures) {
        if (!mains.has(m.name)) {
          measures.push({ measure: m.name, status: "new", ...NO_VALUES });
          continue;
        }
        try {
          const res = await run(measureDiffStatement(base, dev, view.name, m.name, compareBy));
          measures.push(readMeasureDiff(m.name, compareBy, res));
        } catch (err) {
          measures.push({
            measure: m.name,
            status: "failed",
            ...NO_VALUES,
            detail: (err as Error).message.split("\n")[0],
          });
        }
      }
      const kept = new Set(view.measures.map((m) => m.name));
      for (const m of before.layout.measures)
        if (!kept.has(m.name)) measures.push({ measure: m.name, status: "removed", ...NO_VALUES });
      out.push({ asset, status: "compared", compareBy, measures });
    }
    return out;
  };

  /** Each dashboard's change list: the file on the branch compared with main's. */
  const diffDashboards = async (list: DashboardSpec[]): Promise<DashboardDiff[]> => {
    const out: DashboardDiff[] = [];
    for (const spec of list) {
      const path = `${config.paths.dashboards}/${spec.name}.lvdash.json`;
      const asset = { kind: "dashboard" as const, name: spec.name, path };
      const onBranch = (await ctx.specs.readFile(path, branch))?.content ?? null;
      const parsed = onBranch === null ? null : parseDashboard(onBranch);
      if (!parsed?.dashboard) {
        out.push({
          asset,
          status: "failed",
          changes: [],
          unmet: [],
          detail: parsed
            ? `${path} ${parsed.problems.map((p) => p.message).join("; ")}`
            : `${path} is not on ${branch}.`,
        });
        continue;
      }
      const onMain = (await ctx.specs.readFile(path, main))?.content ?? null;
      const before = onMain === null ? null : parseDashboard(onMain).dashboard;
      const found = dashboardChanges(before, parsed.dashboard);
      out.push({
        asset,
        status: onMain === null ? "new" : "compared",
        changes: found,
        unmet: unmetSpec(spec, found),
      });
    }
    return out;
  };

  const results = layouts.length > 0 ? await diffModels() : [];
  if (views.length > 0)
    await progress(
      `Comparing the measures of ${views.map((v) => v.name).join(", ")} with ${main}'s version in ${where(base)}`,
    );
  const measures = views.length > 0 ? await diffViews(views) : [];
  if (specs.length > 0)
    await progress(
      `Listing what ${branch} changes in ${specs.map((s) => s.name).join(", ")} compared with ${main}`,
    );
  const dashboards = await diffDashboards(specs);
  const lines = [
    ...results.map(describeDiff),
    ...measures.map(describeMetricViewDiff),
    ...dashboards.map(describeDashboardDiff),
  ];
  await recordDiffResults(db, {
    agentRunId: ctx.run.id,
    issueId: issue.id,
    agent: definition.name,
    baseTarget: where(base),
    target: where(dev),
    results,
    measures,
    dashboards,
    outcome: {
      summary: lines,
      statuses: [...results, ...measures, ...dashboards].map((r) => ({
        model: r.asset.name,
        status: r.status,
      })),
    },
  });
  const summary = lines.join(" ");
  if ([...results, ...measures, ...dashboards].every((r) => r.status === "failed")) throw new Error(summary);
  await progress(summary);
  return { summary };
};
