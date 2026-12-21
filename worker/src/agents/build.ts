// The build agent (issue #29, decision 53): turns each model layout in the approved TRD into
// pipeline SQL and tests, commits them to the issue's branch, and builds them in the issue's own
// dev schema with the engine. The model writes only each model's query (and any model test the
// design left without SQL); Grain scaffolds the rest, and checks every query on the warehouse
// before anything is committed: one read-only statement, compiled, with the layout's exact columns.
// Each metric view layout (M3) becomes its YAML file, committed, and is created in the dev schema
// with one statement; no model writes anything for it.
import { randomBytes } from "node:crypto";
import type { EngineContext, ModelLayout } from "@grain/core";
import { assessRisk, devSchemaFor, prodLocation } from "@grain/core";
import {
  buildQueryPrompt,
  checkColumns,
  checkQuery,
  compileTestStatement,
  dashboardBlocks,
  layoutBlocks,
  metricViewBlocks,
  parseTrd,
  readBuildReply,
} from "@grain/core/documents";
import { issueBranch } from "@grain/core/issues";
import {
  createMetricViewStatement,
  metricViewPath,
  metricViewYaml,
  type MetricViewLayout,
} from "@grain/core/metric-views";
import { gateApproved, recordRiskScore } from "@grain/db";
import { QUERY_END, QUERY_START, runStatement, warehouseId } from "@grain/engine-lakeflow";
import { WorkspaceError } from "../workspace.ts";
import { buildDashboards, grantReaders } from "./dashboards.ts";
import { currentDocument, sleep, tableFacts } from "./shared.ts";
import type { AgentCode, AgentContext } from "./types.ts";

/** Who the build agent's commits are by. The GitHub App commits them; this names the agent. */
export const BUILD_AUTHOR = { name: "Grain build agent", email: "build-agent@grain.invalid" };
const ATTEMPTS = 3;
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The query between a pipeline file's markers, or null for the scaffold's placeholder. */
export function queryIn(sql: string): string | null {
  const s = sql.indexOf(QUERY_START);
  const e = sql.indexOf(QUERY_END);
  if (s === -1 || e < s) return null;
  const query = sql.slice(s + QUERY_START.length, e).trim();
  return /^SELECT CAST\(NULL AS [\s\S]*WHERE false$/.test(query) ? null : query;
}

/** Write a file to the branch, replacing whatever is there. */
async function commit(ctx: AgentContext, branch: string, path: string, content: string, message: string) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await ctx.specs.readFile(path, branch);
    if (current?.content === content) return "unchanged";
    const res = await ctx.specs.writeFile({
      path,
      branch,
      content,
      message,
      author: BUILD_AUTHOR,
      sha: current?.sha ?? null,
    });
    if (res.state === "committed") return res.commitSha;
  }
  throw new Error(`${path} changed on ${branch} while the agent was committing it; run the agent again.`);
}

export const buildAgent: AgentCode = async (ctx) => {
  const { issue, config, db, model, progress, definition, workspace } = ctx;
  await progress(`Loaded the ${definition.name} agent's definition from the analytics repo`);
  if (!(await gateApproved(db, issue.id, "approve_design"))) {
    throw new Error("The design is not approved. The build agent builds from an approved design.");
  }

  const trdDoc = await currentDocument(ctx, "trd");
  const changes = parseTrd(trdDoc.markdown).trd.changes;
  const blocks = layoutBlocks(changes);
  const viewBlocks = metricViewBlocks(changes);
  const dashBlocks = dashboardBlocks(changes);
  if (blocks.length === 0 && viewBlocks.length === 0 && dashBlocks.length === 0)
    throw new Error(
      "The approved TRD has no model layouts, metric view layouts or dashboard specs to build.",
    );
  const broken = blocks.filter((b) => !b.layout);
  if (broken.length > 0) {
    throw new Error(
      `Model layout ${broken.map((b) => b.index).join(", ")} in the TRD is not valid: ${broken[0]!.problems.join(" ")}`,
    );
  }
  const brokenViews = viewBlocks.filter((b) => !b.layout);
  if (brokenViews.length > 0) {
    throw new Error(
      `Metric view layout ${brokenViews.map((b) => b.index).join(", ")} in the TRD is not valid: ${brokenViews[0]!.problems.join(" ")}`,
    );
  }
  const brokenDashboards = dashBlocks.filter((b) => !b.spec);
  if (brokenDashboards.length > 0) {
    throw new Error(
      `Dashboard spec ${brokenDashboards.map((b) => b.index).join(", ")} in the TRD is not valid: ${brokenDashboards[0]!.problems.join(" ")}`,
    );
  }
  const layouts = blocks.map((b) => b.layout!);
  const views = viewBlocks.map((b) => b.layout!);
  const specs = dashBlocks.map((b) => b.spec!);
  if (!model && (layouts.length > 0 || specs.length > 0))
    throw new Error(
      "No model is configured for the app, so the build agent cannot write SQL or dashboards. See Setup.",
    );
  const branch = issue.branch ?? issueBranch(issue.key);
  await ctx.specs.ensureBranch(branch);
  await progress(
    `Building ${[...layouts, ...views, ...specs].map((l) => l.name).join(", ")} from ${trdDoc.source}`,
  );

  const paths = {
    pipelines: config.paths.pipelines,
    modelTests: config.paths.model_tests,
    resources: config.paths.resources,
  };
  const dev = devSchemaFor(config.analytical.environments, issue.key);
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

  // The dev schema exists before anything compiles in it.
  try {
    await workspace.call("POST", "/api/2.1/unity-catalog/schemas", {
      catalog_name: dev.catalog,
      name: dev.schema,
      comment: `Grain dev schema for ${issue.key}. Dropped when the issue closes.`,
    });
  } catch (err) {
    if (!(err instanceof WorkspaceError && (err.status === 409 || err.code === "SCHEMA_ALREADY_EXISTS")))
      throw err;
  }
  const warehouse = await warehouseId(workspace, config.analytical.warehouse);
  const run = (sql: string) => runStatement(workspace, sleep, warehouse, dev, sql, 120_000);
  await grantReaders(ctx, { run, dev });

  const tables =
    layouts.length > 0
      ? await tableFacts(
          ctx,
          layouts.flatMap((l) => l.sources),
        )
      : [];
  const others = (
    await Promise.all(
      (await engine.files.listFiles(paths.pipelines))
        .filter((p) => p.endsWith(".sql"))
        .map(async (p) => ({ p, sql: await engine.files.readFile(p) })),
    )
  ).filter((f) => f.sql !== null);

  /** Write one model's query (and missing tests) until it passes every check, or give up with the reasons. */
  const writeQuery = async (
    layout: ModelLayout,
    extra: string[],
  ): Promise<{ layout: ModelLayout; query: string }> => {
    const file = others.find((f) => f.p === `${paths.pipelines}/${layout.name}.sql`);
    const current = file?.sql ? queryIn(file.sql) : null;
    let feedback = [...extra];
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      const reply = await model!.complete(
        buildQueryPrompt({ layout, tables, models: [], current, feedback }, randomBytes(9).toString("hex")),
      );
      const read = readBuildReply(reply.text);
      if (!read.ok) {
        feedback = [read.error];
        await progress(`${layout.name}: the model's reply could not be used: ${read.error}`, { attempt });
        continue;
      }
      const problems = checkQuery(read.query);
      const filled: ModelLayout = {
        ...layout,
        tests: layout.tests.map((t) =>
          t.sql.trim() ? t : { ...t, sql: read.tests.find((x) => x.name === t.name)?.sql ?? "" },
        ),
      };
      if (problems.length === 0) {
        try {
          const shape = await run(`SELECT * FROM (\n${read.query}\n) AS grain_check LIMIT 0`);
          problems.push(
            ...checkColumns(
              layout,
              shape.columns.map((name, i) => ({ name, type: shape.types[i] ?? "" })),
            ),
          );
        } catch (err) {
          problems.push(`The query does not compile: ${(err as Error).message.split("\n")[0]}`);
        }
      }
      for (const t of filled.tests) {
        if (!t.sql.trim()) {
          problems.push(`The test ${t.name} has no SQL.`);
          continue;
        }
        try {
          await run(compileTestStatement(filled, t.sql));
        } catch (err) {
          problems.push(`The test ${t.name} does not compile: ${(err as Error).message.split("\n")[0]}`);
        }
      }
      await progress(
        problems.length === 0
          ? `${layout.name}: the query compiles and returns the layout's ${layout.columns.length} columns`
          : `${layout.name}: attempt ${attempt} has ${count(problems.length, "problem", "problems")}: ${problems.slice(0, 2).join(" ")}`,
        { model: reply.model, attempt, problems },
      );
      if (problems.length === 0) return { layout: filled, query: read.query };
      feedback = problems;
    }
    throw new Error(`${layout.name}: no usable query after ${ATTEMPTS} tries: ${feedback.join(" ")}`);
  };

  /** Scaffold, put the query in, and commit both files. */
  const commitModel = async (layout: ModelLayout, query: string) => {
    const [pipeline, tests] = await ctx.engine.scaffold(engine, layout);
    const sql = pipeline!.content.replace(
      new RegExp(`${QUERY_START}[\\s\\S]*${QUERY_END}`),
      () => `${QUERY_START}\n${query}\n${QUERY_END}`,
    );
    const a = await commit(ctx, branch, pipeline!.path, sql, `Build ${layout.name} for ${issue.key}`);
    const b = await commit(
      ctx,
      branch,
      tests!.path,
      tests!.content,
      `Tests for ${layout.name} (${issue.key})`,
    );
    await progress(`Committed ${pipeline!.path} and ${tests!.path} to ${branch}`, { commits: [a, b] });
    return { kind: "model" as const, name: layout.name, path: pipeline!.path };
  };

  /** Write, commit and build every model, then list them for the prod deploy (decision 69). */
  const buildModels = async (): Promise<{ names: string[]; resources: string }> => {
    const written = new Map<string, { layout: ModelLayout; query: string }>();
    for (const layout of layouts) written.set(layout.name, await writeQuery(layout, []));
    const assets = [];
    for (const { layout, query } of written.values()) assets.push(await commitModel(layout, query));

    let results = await ctx.engine.build(engine, { issueKey: issue.key, ...dev }, assets);
    const failed = results.filter((r) => !r.ok);
    if (failed.length > 0) {
      // One more go: the pipeline's own error goes back to the model for each model that failed.
      await progress(
        `The build failed for ${failed.map((r) => r.asset.name).join(", ")}; asking the model to fix it`,
      );
      for (const r of failed) {
        const prior = written.get(r.asset.name)!;
        const fixed = await writeQuery(prior.layout, [
          `The pipeline build failed: ${r.detail ?? "no reason given"}`,
        ]);
        written.set(r.asset.name, fixed);
        await commitModel(fixed.layout, fixed.query);
      }
      results = await ctx.engine.build(engine, { issueKey: issue.key, ...dev }, assets);
    }
    const still = results.filter((r) => !r.ok);
    if (still.length > 0) {
      throw new Error(
        `The build failed: ${still.map((r) => `${r.asset.name}: ${r.detail ?? "no reason given"}`).join(" ")}`,
      );
    }
    // The prod pipeline lists every model, so merging the pull request deploys this one (decision 69).
    const prod = prodLocation(config.analytical.environments);
    let resources = "";
    if (prod.schema) {
      for (const file of await ctx.engine.deployResources(
        engine,
        { catalog: prod.catalog, schema: prod.schema },
        assets,
      )) {
        const sha = await commit(
          ctx,
          branch,
          file.path,
          file.content,
          `List ${issue.key}'s models in the prod pipeline`,
        );
        await progress(`Committed ${file.path} to ${branch}: merging deploys the models to prod`, {
          commit: sha,
        });
        resources = ` Listed them in ${file.path} for the prod deploy.`;
      }
    } else {
      await progress(
        "Prod has no single schema in .grain/grain.yml, so no prod pipeline file was written; deploy these models to prod yourself.",
      );
    }
    return { names: results.map((r) => r.asset.name), resources };
  };

  /**
   * Commit each metric view's YAML file and create the view in the dev schema from it (M3). A view
   * that does not compile is a fault in its layout, so it goes back to a person with the warehouse's
   * reason rather than to a model.
   */
  const buildMetricViews = async (list: MetricViewLayout[]): Promise<string[]> => {
    const failures: string[] = [];
    for (const view of list) {
      const path = metricViewPath(config.paths.metric_views, view.name);
      const sha = await commit(
        ctx,
        branch,
        path,
        metricViewYaml(view),
        `Metric view ${view.name} for ${issue.key}`,
      );
      await progress(`Committed ${path} to ${branch}`, { commit: sha });
      try {
        await run(createMetricViewStatement(dev, view));
        await progress(
          `${view.name}: created the metric view in ${dev.catalog}.${dev.schema} with ${count(view.measures.length, "measure", "measures")}`,
        );
      } catch (err) {
        const reason = (err as Error).message.split("\n")[0];
        failures.push(`${view.name}: ${reason}`);
        await progress(`${view.name}: the metric view could not be created: ${reason}`);
      }
    }
    if (failures.length > 0)
      throw new Error(
        `The metric view build failed; fix the layout in the TRD and approve the design again: ${failures.join(" ")}`,
      );
    return list.map((v) => v.name);
  };

  const built = layouts.length > 0 ? await buildModels() : { names: [] as string[], resources: "" };
  const viewNames = await buildMetricViews(views);
  const dashboards = await buildDashboards(ctx, specs, {
    commit: (path, content, message) => commit(ctx, branch, path, content, message),
    run,
    branch,
    dev,
    warehouseId: warehouse,
  });
  const what = [
    ...(built.names.length > 0
      ? [`${count(built.names.length, "model", "models")} (${built.names.join(", ")})`]
      : []),
    ...(viewNames.length > 0
      ? [`${count(viewNames.length, "metric view", "metric views")} (${viewNames.join(", ")})`]
      : []),
    ...(dashboards.length > 0
      ? [
          `${count(dashboards.length, "dashboard", "dashboards")} (${dashboards.map((d) => d.name).join(", ")})`,
        ]
      : []),
  ].join(" and ");
  const risk = await scoreAfterBuild(ctx, branch, trdDoc.markdown);
  return {
    summary: `Built ${what} in ${dev.catalog}.${dev.schema} from files committed to ${branch}.${built.resources}${risk}`,
  };
};

/**
 * Score the issue's risk again now that its files are on the branch (M5 task 3). A failure to score
 * leaves the tier as it was and is said in the summary; it never fails the build.
 */
async function scoreAfterBuild(ctx: AgentContext, branch: string, trdMarkdown: string): Promise<string> {
  try {
    const result = await assessRisk({
      repo: ctx.specs,
      config: ctx.config,
      engine: ctx.engine,
      branch,
      trdMarkdown,
    });
    const score = await recordRiskScore(ctx.db, {
      issueId: ctx.issue.id,
      tier: result.tier,
      gates: result.gates,
      reasons: result.reasons,
      facts: { ...result.facts, policyProblems: result.policy.problems },
      policy: { path: result.policy.path, sha: result.policy.sha, state: result.policy.state },
      trigger: "built",
      actorType: "agent",
      scoredBy: ctx.run.agent,
    });
    return score.previousTier === score.tier
      ? ` Risk is still ${score.tier}.`
      : ` Risk is now ${score.tier} (was ${score.previousTier ?? "high"}).`;
  } catch (err) {
    return ` Risk could not be scored again: ${(err as Error).message.split("\n")[0]}`;
  }
}
