// The data diff agent (issue #31, decision 56): shows what an issue's change does to its models'
// data. It reruns the issue's dev pipeline, builds main's version of the same models into a second
// dev schema straight after, from the same sources, and compares the two by each model's keys with
// the engine. Comparing with prod instead would mix new source data into the change. It uses no
// language model, and writes only to the issue's two dev schemas.
//
// A difference is the agent's finding, not its failure: the run succeeds and its summary says what
// changed. The run fails only when it cannot compare at all.
import type { AssetRef, DiffModel, EngineContext } from "@grain/core";
import { describeDiff, devSchemaFor } from "@grain/core";
import { layoutBlocks, parseTrd } from "@grain/core/documents";
import { issueBranch } from "@grain/core/issues";
import { gateApproved, latestRun, recordDiffResults, testsGateRefusal } from "@grain/db";
import { currentDocument, ensureDevSchema } from "./shared.ts";
import type { AgentCode } from "./types.ts";

/** The issue key the baseline is built under: its pipeline and schema names end in `-base` / `_base`. */
const where = (t: { catalog: string; schema: string }) => `${t.catalog}.${t.schema}`;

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
  const blocks = layoutBlocks(parseTrd(trdDoc.markdown).trd.changes);
  if (blocks.length === 0) throw new Error("The approved TRD has no model layouts to compare.");
  const broken = blocks.filter((b) => !b.layout);
  if (broken.length > 0)
    throw new Error(
      `Model layout ${broken.map((b) => b.index).join(", ")} in the TRD is not valid: ${broken[0]!.problems.join(" ")}`,
    );
  const layouts = blocks.map((b) => b.layout!);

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
  const results = await ctx.engine.diff(on(branch), base, dev, models);
  const lines = results.map(describeDiff);
  await recordDiffResults(db, {
    agentRunId: ctx.run.id,
    issueId: issue.id,
    agent: definition.name,
    baseTarget: where(base),
    target: where(dev),
    results,
    outcome: { summary: lines, statuses: results.map((r) => ({ model: r.asset.name, status: r.status })) },
  });
  const summary = lines.join(" ");
  if (results.every((r) => r.status === "failed")) throw new Error(summary);
  await progress(summary);
  return { summary };
};
