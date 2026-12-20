// The test agent (issue #30): runs each model's tests in the issue's dev schema with the engine and
// checks the results against the signed-off PRD: every test names one of its requirements, and every
// requirement has at least one test (M2 criterion 3). It uses no language model.
//
// It first reruns the issue's dev pipeline from the branch as it stands (decision 55), so the models
// it tests match the branch and today's sources. Tests that compare a model with its sources would
// otherwise fail whenever a source changes after the build: on the dev workspace `fact_claim` is
// rebuilt every morning. The refresh writes only to the issue's own dev schema.
//
// A failing test is the agent's finding, not its failure: the run succeeds and its summary leads
// with what failed. The run fails only when the agent cannot test at all.
//
// Each measure of each metric view in the TRD (M3) is tested in the dev schema too: it must return
// a value, and match the same expressions in plain SQL over the source, grouped by the layout's
// compare_by dimensions. A measure's test counts for each requirement the measure lists.
//
// Each dashboard in the TRD (M4) is tested in the dev schema as well: see dashboard-tests.ts.
import type { AssetRef, EngineContext, TestResult } from "@grain/core";
import { describeCoverage, devSchemaFor, testCoverage } from "@grain/core";
import { dashboardBlocks, layoutBlocks, metricViewBlocks, parseTrd } from "@grain/core/documents";
import { issueBranch } from "@grain/core/issues";
import {
  metricViewPath,
  metricViewTestStatement,
  readMetricViewTest,
  type MetricViewLayout,
} from "@grain/core/metric-views";
import { runStatement, warehouseId } from "@grain/engine-lakeflow";
import { gateApproved, lastPrdSignOff, latestRun, recordTestResults } from "@grain/db";
import { testDashboards } from "./dashboard-tests.ts";
import { currentDocument, sleep } from "./shared.ts";
import type { AgentCode } from "./types.ts";

export const testAgent: AgentCode = async (ctx) => {
  const { issue, config, db, progress, definition, workspace } = ctx;
  await progress(`Loaded the ${definition.name} agent's definition from the analytics repo`);
  if (!(await gateApproved(db, issue.id, "approve_design"))) {
    throw new Error(
      "The design is not approved. The test agent tests what was built from an approved design.",
    );
  }
  const build = await latestRun(db, issue.id, "build");
  if (build?.status !== "succeeded") {
    throw new Error(
      build
        ? `The latest build ${build.status === "failed" ? "failed" : `is ${build.status}`}. Build with the agent first; the test agent tests a successful build.`
        : "Nothing has been built for this issue yet. Build with the agent first.",
    );
  }
  const signOff = await lastPrdSignOff(db, issue.id);
  if (!signOff || signOff.requirements.length === 0) {
    throw new Error("The PRD has no signed-off requirements to test against.");
  }

  const trdDoc = await currentDocument(ctx, "trd");
  const changes = parseTrd(trdDoc.markdown).trd.changes;
  const blocks = layoutBlocks(changes);
  const viewBlocks = metricViewBlocks(changes);
  const dashBlocks = dashboardBlocks(changes);
  if (blocks.length === 0 && viewBlocks.length === 0 && dashBlocks.length === 0)
    throw new Error("The approved TRD has no model layouts, metric view layouts or dashboard specs to test.");
  const broken = [
    ...[...blocks, ...viewBlocks].map((b) => ({ ok: !!b.layout, index: b.index, problems: b.problems })),
    ...dashBlocks.map((b) => ({ ok: !!b.spec, index: b.index, problems: b.problems })),
  ].filter((b) => !b.ok);
  if (broken.length > 0) {
    throw new Error(
      `A layout in the TRD is not valid (${broken.map((b) => b.index).join(", ")}): ${broken[0]!.problems.join(" ")}`,
    );
  }
  const specs = dashBlocks.map((b) => b.spec!);
  const layouts = blocks.map((b) => b.layout!);
  const views = viewBlocks.map((b) => b.layout!);

  const branch = issue.branch ?? issueBranch(issue.key);
  const paths = {
    pipelines: config.paths.pipelines,
    modelTests: config.paths.model_tests,
    resources: config.paths.resources,
  };
  const engine: EngineContext = {
    paths,
    files: {
      readFile: async (p) => (await ctx.specs.readFile(p, branch))?.content ?? null,
      listFiles: (dir) => ctx.specs.listFiles(dir, branch),
    },
    workspace,
    warehouse: config.analytical.warehouse,
    progress: (m) => progress(m),
  };
  const dev = devSchemaFor(config.analytical.environments, issue.key);
  const where = `${dev.catalog}.${dev.schema}`;
  const assets: AssetRef[] = layouts.map((l) => ({
    kind: "model",
    name: l.name,
    path: `${paths.pipelines}/${l.name}.sql`,
  }));
  /** One result per measure and requirement; a measure that names none still reports, unmapped. */
  const testMetricViews = async (list: MetricViewLayout[]): Promise<TestResult[]> => {
    const warehouse = await warehouseId(workspace, config.analytical.warehouse);
    const out: TestResult[] = [];
    for (const view of list) {
      const asset: AssetRef = {
        kind: "metric_view",
        name: view.name,
        path: metricViewPath(config.paths.metric_views, view.name),
      };
      for (const m of view.measures) {
        let outcome: { passed: boolean; detail: string };
        try {
          const res = await runStatement(
            workspace,
            sleep,
            warehouse,
            dev,
            metricViewTestStatement(dev, view, m.name),
            10 * 60_000,
          );
          outcome = readMetricViewTest(view, m.name, res.rows[0]);
        } catch (err) {
          outcome = {
            passed: false,
            detail: `${m.name} could not be tested: ${(err as Error).message.split("\n")[0]}`,
          };
        }
        for (const requirementId of m.requirements.length > 0 ? m.requirements : [""])
          out.push({ name: `${view.name}.${m.name}`, asset, requirementId, ...outcome });
      }
    }
    return out;
  };

  const results: TestResult[] = [];
  if (assets.length > 0) {
    await progress(
      `Refreshing ${assets.map((a) => a.name).join(", ")} in ${where} from ${branch} before testing`,
    );
    const refreshed = await ctx.engine.build(engine, { issueKey: issue.key, ...dev }, assets);
    const stale = refreshed.filter((r) => !r.ok);
    if (stale.length > 0) {
      throw new Error(
        `Refreshing the models before testing failed, so nothing was tested: ${stale.map((r) => `${r.asset.name}: ${r.detail ?? "no reason given"}`).join(" ")} Build with the agent again.`,
      );
    }
    await progress(
      `Testing ${assets.map((a) => a.name).join(", ")} in ${where}, from the tests on ${branch}, against requirements ${signOff.requirements.map((r) => r.id).join(", ")}`,
    );

    results.push(...(await ctx.engine.test(engine, dev, assets)));
  }
  if (views.length > 0) {
    await progress(
      `Testing the measures of ${views.map((v) => v.name).join(", ")} in ${where} against plain SQL over their sources`,
    );
    results.push(...(await testMetricViews(views)));
  }
  if (specs.length > 0) {
    await progress(
      `Testing the dashboards ${specs.map((s) => s.name).join(", ")} from ${branch}: every dataset and widget query in ${where}`,
    );
    const warehouse = await warehouseId(workspace, config.analytical.warehouse);
    results.push(...(await testDashboards(ctx, specs, { branch, dev, warehouseId: warehouse })));
  }
  const requirementIds = signOff.requirements.map((r) => r.id);
  const coverage = testCoverage(requirementIds, results);
  const summary = describeCoverage(coverage, results, where);
  await recordTestResults(db, {
    agentRunId: ctx.run.id,
    issueId: issue.id,
    agent: definition.name,
    target: where,
    results,
    outcome: {
      ok: coverage.ok,
      passed: coverage.passed,
      failed: results.filter((r) => !r.passed).map((r) => r.name),
      requirements: coverage.requirements,
      uncovered: coverage.uncovered,
      unmapped: coverage.unmapped,
    },
  });
  await progress(summary, { ok: coverage.ok, requirements: coverage.requirements });
  return { summary };
};
