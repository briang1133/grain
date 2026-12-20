// The test agent's dashboard tests (M4 task 5). For each dashboard spec in the approved TRD, the
// file on the issue branch must:
//   - pass Grain's static checks and make the changes the spec lists, compared with main
//     (`<name>.file`);
//   - run each SQL dataset's query in the issue's dev schema, with rows, returning every column its
//     widgets use (`<name>.dataset.<dataset>`);
//   - run each widget's query there, with rows (`<name>.<widget title>`).
// A widget the spec names counts for the requirements the spec gives it. Widgets and datasets the
// spec does not touch are tested too, so a change cannot break the rest of the dashboard unseen;
// they count for every requirement of the spec, as one result for the dashboard's other widgets.
import type { AssetRef, TestResult } from "@grain/core";
import {
  dashboardChanges,
  dashboardProblems,
  datasetTestStatement,
  missingColumns,
  parseDashboard,
  queryParameters,
  specRequirements,
  unmetSpec,
  widgetTestStatement,
  type Dashboard,
  type DashboardSpec,
  type DashboardWidget,
} from "@grain/core/dashboards";
import { runStatement } from "@grain/engine-lakeflow";
import { sleep } from "./shared.ts";
import type { AgentContext } from "./types.ts";

interface Target {
  catalog: string;
  schema: string;
}

const norm = (s: string) => s.trim().toLowerCase();
const firstLine = (err: unknown) => (err as Error).message.split("\n")[0]!;

/** One result per requirement, or one unmapped result when there are none. */
const perRequirement = (
  requirements: Iterable<string>,
  result: Omit<TestResult, "requirementId">,
): TestResult[] => {
  const ids = [...requirements];
  return (ids.length > 0 ? ids : [""]).map((requirementId) => ({ ...result, requirementId }));
};

type Run = (sql: string) => Promise<{ columns: string[]; rows: unknown[][] }>;

/** Run every query a widget has. Returns why it fails, or null when each ran and returned rows. */
async function widgetFailure(
  d: Dashboard,
  w: DashboardWidget,
  run: Run,
  datasetFailures: Map<string, string>,
  columnProblems: Map<string, string[]>,
): Promise<string | null> {
  for (const q of w.queries) {
    const broken = datasetFailures.get(q.dataset);
    if (broken) return `its dataset ${broken}`;
    const missing = columnProblems.get(w.name);
    if (missing) return missing.join("; ");
    const sql = widgetTestStatement(d, q);
    if (!sql) continue;
    try {
      const res = await run(sql);
      if (res.rows.length === 0) return `its query${q.name ? ` ${q.name}` : ""} returns no rows`;
    } catch (err) {
      return `its query${q.name ? ` ${q.name}` : ""} fails: ${firstLine(err)}`;
    }
  }
  return null;
}

async function testOne(
  ctx: AgentContext,
  spec: DashboardSpec,
  branch: string,
  run: Run,
): Promise<TestResult[]> {
  const { config } = ctx;
  const path = `${config.paths.dashboards}/${spec.name}.lvdash.json`;
  const asset: AssetRef = { kind: "dashboard", name: spec.name, path };
  const all = specRequirements(spec);
  const text = (await ctx.specs.readFile(path, branch))?.content ?? null;
  if (text === null)
    return perRequirement(all, {
      name: `${spec.name}.file`,
      asset,
      passed: false,
      detail: `${path} is not on ${branch}. Build with the agent first.`,
    });
  const { dashboard: d, problems: parseProblems } = parseDashboard(text);
  if (!d)
    return perRequirement(all, {
      name: `${spec.name}.file`,
      asset,
      passed: false,
      detail: `${path} ${parseProblems.map((p) => p.message).join("; ")}`,
    });

  // The file itself: Grain's checks, and the changes the spec asks for.
  const onMain = (await ctx.specs.readFile(path, config.git.default_branch))?.content ?? null;
  const main = onMain === null ? null : parseDashboard(onMain).dashboard;
  const fileProblems = [
    ...dashboardProblems(d).map((p) => `${p.at} ${p.message}`),
    ...unmetSpec(spec, dashboardChanges(main, d)),
  ];
  const results: TestResult[] = perRequirement(all, {
    name: `${spec.name}.file`,
    asset,
    passed: fileProblems.length === 0,
    detail:
      fileProblems.length === 0
        ? "Passes Grain's checks and makes every change the spec lists."
        : fileProblems.join(" "),
  });

  // Each SQL dataset: it runs, returns rows, and returns the columns its widgets use.
  const widgets = d.pages.flatMap((p) => p.widgets);
  const datasetFailures = new Map<string, string>();
  const columns: Record<string, string[]> = {};
  for (const ds of d.datasets) {
    if (ds.kind !== "sql") continue;
    const usedBy = widgets.filter((w) => w.queries.some((q) => q.dataset === ds.name));
    const reqs = new Set(
      spec.widgets
        .filter((s) => s.change !== "remove" && usedBy.some((w) => norm(w.label) === norm(s.title)))
        .flatMap((s) => s.requirements),
    );
    let failure: string | null = null;
    const params = queryParameters(ds.sql);
    if (params.length > 0) {
      failure = `${ds.label} uses the parameters ${params.join(", ")}, which a test cannot fill in`;
    } else {
      try {
        const res = await run(datasetTestStatement(ds));
        columns[ds.name] = res.columns;
        if (res.rows.length === 0) failure = `${ds.label} returns no rows`;
      } catch (err) {
        failure = `${ds.label} fails: ${firstLine(err)}`;
      }
    }
    if (failure) datasetFailures.set(ds.name, failure);
    results.push(
      ...perRequirement(reqs.size > 0 ? reqs : all, {
        name: `${spec.name}.dataset.${ds.name}`,
        asset,
        passed: failure === null,
        detail: failure ?? `${ds.label} runs and returns rows.`,
      }),
    );
  }
  const columnProblems = new Map<string, string[]>();
  for (const p of missingColumns(d, columns)) {
    const w = widgets.find((x) => p.at.startsWith(`widget ${x.label} on `));
    if (w) columnProblems.set(w.name, [...(columnProblems.get(w.name) ?? []), p.message]);
  }

  // Each widget: its queries run over its dataset and return rows.
  const others: string[] = [];
  let otherCount = 0;
  for (const w of widgets) {
    if (w.queries.length === 0) continue;
    const failure = await widgetFailure(d, w, run, datasetFailures, columnProblems);
    const named = spec.widgets.find((s) => s.change !== "remove" && norm(s.title) === norm(w.label));
    if (named) {
      results.push(
        ...perRequirement(named.requirements, {
          name: `${spec.name}.${w.label}`,
          asset,
          passed: failure === null,
          detail: failure ? `${w.label}: ${failure}` : `${w.label} runs and returns rows.`,
        }),
      );
    } else {
      otherCount += 1;
      if (failure) others.push(`${w.label} on ${w.page}: ${failure}`);
    }
  }
  if (otherCount > 0)
    results.push(
      ...perRequirement(all, {
        name: `${spec.name}.other_widgets`,
        asset,
        passed: others.length === 0,
        detail:
          others.length === 0
            ? `The ${otherCount} widgets the spec does not change run and return rows.`
            : `${others.length} of the ${otherCount} widgets the spec does not change fail. ${others.join("; ")}`,
      }),
    );
  return results;
}

/** Test each dashboard the TRD specifies, in the issue's dev schema. */
export async function testDashboards(
  ctx: AgentContext,
  specs: DashboardSpec[],
  b: { branch: string; dev: Target; warehouseId: string },
): Promise<TestResult[]> {
  const run: Run = (sql) => runStatement(ctx.workspace, sleep, b.warehouseId, b.dev, sql, 10 * 60_000, 1);
  const results: TestResult[] = [];
  for (const spec of specs) results.push(...(await testOne(ctx, spec, b.branch, run)));
  return results;
}
