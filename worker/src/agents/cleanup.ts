// The cleanup agent (decision 64): when an issue closes, removes what the agents built for it in the
// workspace: its dev pipeline and dev schema, the baseline pipeline and schema the data diff built
// (decision 56), and the pipeline SQL the builds uploaded. It works only on a closed issue, only on
// per-issue dev schemas, and never on prod. The branch, the pull request, the audit log and the
// results in Grain's database stay; reopening the issue and building again recreates the rest.
import { devSchemaFor, isDevSchema } from "@grain/core";
import { baselineKey } from "./data-diff.ts";
import { findDashboards } from "./dashboards.ts";
import type { AgentCode } from "./types.ts";

export const cleanupAgent: AgentCode = async (ctx) => {
  const { issue, config, progress, definition, workspace } = ctx;
  await progress(`Loaded the ${definition.name} agent's definition from the analytics repo`);
  if (issue.stage !== "done") {
    throw new Error(
      `${issue.key} is not done. Its dev schemas are removed when it closes, so the agents can keep building until then.`,
    );
  }
  const environments = config.analytical.environments;
  const removed: string[] = [];
  for (const key of [issue.key, baselineKey(issue.key)]) {
    const target = { issueKey: key, ...devSchemaFor(environments, key) };
    if (!isDevSchema(environments, target)) {
      throw new Error(
        `${target.catalog}.${target.schema} is not a per-issue dev schema; the agent will not remove it.`,
      );
    }
    const gone = await ctx.engine.teardown(
      {
        paths: {
          pipelines: config.paths.pipelines,
          modelTests: config.paths.model_tests,
          resources: config.paths.resources,
        },
        files: { readFile: async () => null, listFiles: async () => [] },
        workspace,
        warehouse: config.analytical.warehouse,
        progress: (m) => progress(m),
      },
      target,
    );
    await progress(
      gone.length > 0 ? `Removed ${gone.join(", ")}` : `Nothing left for ${target.catalog}.${target.schema}`,
      { removed: gone },
    );
    removed.push(...gone);
  }
  // The issue's dev dashboards (decision 80) go to the trash, from where they can be restored.
  for (const d of await findDashboards(ctx, (n) => n.startsWith(`[${issue.key}] `))) {
    await workspace.call("DELETE", `/api/2.0/lakeview/dashboards/${d.id}`);
    await progress(`Moved the dev dashboard "${d.name}" to the trash`, { dashboardId: d.id });
    removed.push(`dashboard "${d.name}"`);
  }
  return {
    summary:
      removed.length > 0
        ? `Removed ${issue.key}'s dev build: ${removed.join(", ")}.`
        : `${issue.key} had no dev build left to remove.`,
  };
};
