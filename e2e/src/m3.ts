// M3 end-to-end check (metric views; docs/backlog/M3-metric-views.md). It runs in two parts, because
// the agents never merge: a person does.
//
// `npm run e2e:m3` proves criteria 1 and 2. It creates one issue that changes a measure of the
// analytics repo's existing metric view (claims_trend_metrics: denial rate counts rejected claims in
// its denominator), commits and signs off its PRD through the app's API, and lets the design agent
// draft the TRD (with --own-trd the test writes the TRD itself, with exactly that one change). Then,
// from the issue's page: "Build with the agent", "Run the tests", "Compare with main" and "Accept and
// open PR". It checks that the measures whose expression changed differ from main by dimension, that
// the others do not, that the Verify page shows the changed values by dimension, and that the pull
// request holds the metric view YAML and an evidence pack comparing its measures with main's.
//
// `npm run e2e:m3 -- --after-merge GR-n` proves criterion 3 once a person has merged that pull
// request and the analytics repo's deploy workflow has run: the metric view in the prod catalog is
// the YAML on main. It reads prod as you, with the Databricks CLI, and changes nothing.
//
// The first part writes the issue's branch, its dev schemas and one open pull request in the
// analytics repo. Nothing in prod. Merging that pull request changes the prod metric view's
// denial_rate: merge it only on a workspace where that is fine, or close it after reading the report.
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  carryCriteria,
  metricViewBlock,
  metricViewBlocks,
  parsePrd,
  parseTrd,
  type Trd,
} from "@grain/core/documents";
import {
  formatDimension,
  formatMeasure,
  layoutFromMetricView,
  metricViewYaml,
  type MetricViewLayout,
} from "@grain/core/metric-views";
import { chromium, type Page } from "playwright";
import { parse } from "yaml";
import { readEnv } from "./env.ts";
import { printChanges } from "./progress.ts";

const run = promisify(execFile);
const env = readEnv();
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const args = process.argv.slice(2);
const afterMerge = args.includes("--after-merge") ? args[args.indexOf("--after-merge") + 1] : undefined;
const ownTrd = args.includes("--own-trd");
const out = join(env.resultsDir, `m3-${afterMerge ? "after-merge-" : ""}${stamp}`);
mkdirSync(out, { recursive: true });

const VIEW = "claims_trend_metrics";
const MEASURE = "denial_rate";
const NEW_EXPR =
  "SUM(CASE WHEN source.claim_status = 'denied' THEN 1 ELSE 0 END) / NULLIF(SUM(CASE WHEN source.claim_status IN ('paid', 'partially_paid', 'denied', 'rejected') THEN 1 ELSE 0 END), 0)";

const PRD_MARKDOWN = `# PRD for GR-?: Denial rate counts rejected claims

## Business case

The revenue cycle team reads the denial rate in \`${VIEW}\` as "of the claims a payer has answered, how many did it turn down". Its denominator counts only adjudicated claims (paid, partially paid and denied), so a payer that rejects many claims before adjudication looks better than it is. The team wants rejected claims in the denominator too. Every other measure stays as it is.

## Users and decisions

- Decision-maker: the revenue cycle lead compares payers' denial rates when choosing which payers to work with first.
- Analyst: follows the denial rate by payer and month.
- Engineer: the data team owns the metric view.

## Metric definition

The denial rate is the number of claims whose \`fact_claim.claim_status\` is \`denied\`, divided by the number whose status is \`paid\`, \`partially_paid\`, \`denied\` or \`rejected\`. It is null when that denominator is zero.

## Requirements

### R1. Denial rate counts rejected claims in its denominator

Accepted when: \`${MEASURE}\` in \`${VIEW}\` equals denied claims divided by paid, partially paid, denied and rejected claims, for every payer and in total.

### R2. Every other measure is unchanged

Accepted when: every other measure of \`${VIEW}\` returns the same value as on main for every payer.

## Out of scope

- New measures or dimensions.
- The pipelines and their tables.

## Questions settled

- Do held claims count? No: a claim held at the clearinghouse has not reached the payer.
`;

const parsedPrd = parsePrd(PRD_MARKDOWN);
const PRD = parsedPrd.prd;

interface Check {
  check: string;
  passed: boolean;
  detail: string;
}
const checks: Check[] = [];
const record = (check: string, passed: boolean, detail: string) => {
  checks.push({ check, passed, detail });
  console.log(`${passed ? "PASS" : "FAIL"}  ${check}: ${detail}`);
};

interface Run {
  id: number;
  agent: string;
  status: string;
  summary: string;
  error: string | null;
}

interface MeasureView {
  measure: string;
  status: string;
  groups: number | null;
  changed: number | null;
  baseTotal: string | null;
  issueTotal: string | null;
  rows: {
    dims: Record<string, string | null>;
    base: string | null;
    issue: string | null;
    changed: boolean;
  }[];
}
interface ViewDiff {
  asset: { name: string; path: string };
  status: string;
  compareBy: string[];
  measures: MeasureView[];
  summary: string;
}

const url = (path: string) => `${env.appUrl}${path}`;
async function call<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(url(path), { method, data, failOnStatusCode: false });
  if (!res.ok()) throw new Error(`${method} ${path}: HTTP ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}

/** Press a button on a page of the issue and wait for the agent run it starts to finish. */
async function runAgent(page: Page, key: string, agent: string, button: string, tab = "") {
  const runs = async () => (await call<{ runs: Run[] }>(page, "GET", `/api/issues/${key}/agents`)).runs;
  const before = (await runs()).find((r) => r.agent === agent)?.id ?? 0;
  await page.goto(url(`/issues/${key}${tab}`));
  const pressable = page.locator(`button:has-text('${button}'):not([disabled])`);
  await pressable.waitFor({ timeout: 60_000 });
  await pressable.click();
  const started = Date.now();
  let state: Run | undefined;
  const say = printChanges();
  while (Date.now() - started < 25 * 60_000) {
    state = (await runs()).find((r) => r.agent === agent && r.id > before);
    if (state && ["succeeded", "failed", "cancelled"].includes(state.status)) break;
    say(`  ${agent}: ${state?.status ?? "no run yet"}${state?.summary ? `: ${state.summary}` : ""}\n`);
    await page.waitForTimeout(10_000);
  }
  record(
    `The ${agent} agent's run succeeds`,
    state?.status === "succeeded",
    state ? `${state.status}: ${state.status === "succeeded" ? state.summary : state.error}` : "no run",
  );
  return state?.status === "succeeded" ? state : null;
}

async function github() {
  let token = process.env.GITHUB_TOKEN?.trim();
  if (!token) token = (await run("gh", ["auth", "token"]).catch(() => ({ stdout: "" }))).stdout.trim();
  if (!token) throw new Error("Set GITHUB_TOKEN or sign in with `gh auth login` to read the analytics repo.");
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" };
  return async <T>(path: string): Promise<T> => {
    const res = await fetch(`https://api.github.com${path}`, { headers });
    if (!res.ok) throw new Error(`GET ${path}: HTTP ${res.status}`);
    return (await res.json()) as T;
  };
}
type Gh = Awaited<ReturnType<typeof github>>;

async function fileAt(gh: Gh, repo: string, path: string, ref: string): Promise<string> {
  const f = await gh<{ content: string }>(`/repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`);
  return Buffer.from(f.content, "base64").toString("utf8");
}

/** The analytics repo's config on main: where metric views live, and prod's catalog and schema. */
async function repoConfig(gh: Gh, repo: string) {
  const config = parse(await fileAt(gh, repo, ".grain/grain.yml", "main")) as {
    analytical?: { warehouse?: string; environments?: { prod?: { catalog?: string; schema?: string } } };
    paths?: { metric_views?: string };
  };
  return {
    folder: config.paths?.metric_views ?? "metric_views",
    catalog: config.analytical?.environments?.prod?.catalog ?? "",
    schema: config.analytical?.environments?.prod?.schema ?? "",
    warehouse: config.analytical?.warehouse ?? "",
  };
}

/** The same SQL, ignoring layout: models rewrite `IN ('a', 'b')` as `IN ('a','b')`, which changes nothing. */
const same = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");

/** Measures whose expression differs between two versions of a view, and those only one has. */
function changedMeasures(main: MetricViewLayout, issue: MetricViewLayout): Set<string> {
  const before = new Map(main.measures.map((m) => [m.name, m.expr]));
  const changed = new Set<string>();
  for (const m of issue.measures) {
    const was = before.get(m.name);
    if (was === undefined || !same(was, m.expr)) changed.add(m.name);
  }
  for (const name of before.keys()) if (!issue.measures.some((m) => m.name === name)) changed.add(name);
  return changed;
}

/** The TRD --own-trd writes: main's view with denial_rate's denominator changed, by payer. */
function scriptedTrd(main: MetricViewLayout): Omit<Trd, "criteria"> {
  const layout: MetricViewLayout = {
    ...main,
    measures: main.measures.map((m) =>
      m.name === MEASURE
        ? {
            ...m,
            expr: NEW_EXPR,
            description:
              "Final denials divided by paid, partially paid, denied and rejected claims; held and pending claims are excluded from the denominator.",
            requirements: ["R1"],
          }
        : { ...m, requirements: ["R2"] },
    ),
    compare_by: ["payer_name"],
  };
  return {
    summary: `Change ${MEASURE} in ${VIEW} to count rejected claims in its denominator. [R1] Every other measure stays as it is. [R2]`,
    changes: `Change the expression of ${MEASURE} in metric_views/${VIEW}.yml. [R1]\n\n### Metric view \`${VIEW}\`\n\n${metricViewBlock(layout)}`,
    verification:
      "Each measure is tested against plain SQL over its source, and the comparison with main by payer shows only denial_rate changing. [R1, R2]",
    maintenance: "The data team owns it. Roll back by reverting the pull request.",
    decisions: "None.",
    tasks: "- The build agent writes the metric view; the test agent and the data diff check it.",
    extra: [],
  };
}

async function sqlAsYou(statement: string, warehouseName: string): Promise<string[][]> {
  const profile = env.profile ? ["--profile", env.profile] : [];
  const { stdout: list } = await run("databricks", ["api", "get", "/api/2.0/sql/warehouses", ...profile], {
    timeout: 60_000,
  });
  const all = (JSON.parse(list) as { warehouses?: { id: string; name: string }[] }).warehouses ?? [];
  const warehouse = all.find((w) => w.name.toLowerCase() === warehouseName.toLowerCase())?.id ?? all[0]?.id;
  if (!warehouse) throw new Error("No SQL warehouse is visible to you.");
  const body = JSON.stringify({ warehouse_id: warehouse, wait_timeout: "50s", statement });
  const { stdout } = await run(
    "databricks",
    ["api", "post", "/api/2.0/sql/statements", "--json", body, ...profile],
    { timeout: 120_000 },
  );
  const r = JSON.parse(stdout) as {
    status: { state: string; error?: { message?: string } };
    result?: { data_array?: string[][] };
  };
  if (r.status.state !== "SUCCEEDED")
    throw new Error(`${statement.split("\n")[0]} ended ${r.status.state}: ${r.status.error?.message ?? ""}`);
  return r.result?.data_array ?? [];
}

/** Criteria 1 and 2: from a signed-off PRD to a pull request, with the change by dimension in Verify. */
async function toPullRequest(page: Page, pageErrors: string[]) {
  const gh = await github();
  record(
    "The PRD parses",
    parsedPrd.problems.length === 0 && PRD.requirements.length === 2,
    parsedPrd.problems.map((p) => p.message).join("; ") || `${PRD.requirements.length} requirements`,
  );
  const issue = await call<{ key: string; version: number; analyticsRepo: string; branch: string }>(
    page,
    "POST",
    "/api/issues",
    {
      title: `E2E metric view ${stamp}`,
      kind: "metric_view",
      description: `Count rejected claims in the denominator of ${MEASURE} in ${VIEW} (M3 criteria 1 and 2).`,
    },
  );
  const key = issue.key;
  const repo = issue.analyticsRepo;
  const config = await repoConfig(gh, repo);
  const path = `${config.folder}/${VIEW}.yml`;
  const mainText = await fileAt(gh, repo, path, "main").catch(() => {
    throw new Error(`${path} is not on ${repo}'s main branch; the check changes that existing view.`);
  });
  const main = layoutFromMetricView(VIEW, mainText);
  if (!main.layout)
    throw new Error(
      `Grain cannot read ${path} on main: ${main.problems.map((p) => `${p.at} ${p.message}`).join("; ")}`,
    );
  console.log(`  created ${key}; ${path} is on main with ${main.layout.measures.length} measures`);

  await call(page, "POST", `/api/issues/${key}/stage`, { version: issue.version, to: "requirements" });
  const prd = await call<{ draft: { version: number } }>(page, "PUT", `/api/issues/${key}/prd`, {
    version: 0,
    prd: PRD,
    base: null,
  });
  await call(page, "POST", `/api/issues/${key}/prd/commit`, { version: prd.draft.version });
  await call(page, "POST", `/api/issues/${key}/gates/prd_signoff/approve`, { reason: "E2E M3 check" });
  console.log(`  ${key}: PRD committed and signed off`);

  // The TRD: the design agent's (criterion 1 says Grain produces it), or the test's own with --own-trd.
  if (ownTrd) {
    const trd = await call<{ draft: { version: number } }>(page, "PUT", `/api/issues/${key}/trd`, {
      version: 0,
      trd: { ...scriptedTrd(main.layout), criteria: carryCriteria(PRD.requirements) },
      base: null,
    });
    await call(page, "POST", `/api/issues/${key}/trd/commit`, { version: trd.draft.version });
  } else {
    if (!(await runAgent(page, key, "design", "Draft with the agent", "/trd"))) return;
    const trd = await call<{ draft: { version: number } }>(page, "GET", `/api/issues/${key}/trd`);
    await call(page, "POST", `/api/issues/${key}/trd/commit`, { version: trd.draft.version });
  }
  const trd = await call<{ markdown: string }>(page, "GET", `/api/issues/${key}/trd`);
  writeFileSync(join(out, "trd.md"), trd.markdown);
  const block = metricViewBlocks(parseTrd(trd.markdown).trd.changes).find((b) => b.layout?.name === VIEW);
  const layout = block?.layout ?? null;
  const expected = layout ? changedMeasures(main.layout, layout) : new Set<string>();
  record(
    `The TRD has a metric view layout for ${VIEW} that changes at least one measure`,
    Boolean(layout) && expected.size > 0,
    layout
      ? `changes ${[...expected].join(", ") || "nothing"}; compare by ${layout.compare_by.join(", ") || "nothing"}`
      : block
        ? `the layout has problems: ${block.problems.join("; ")}`
        : "no metric view layout for it",
  );
  if (!layout || expected.size === 0) return;
  const approval = await page.request.fetch(url(`/api/issues/${key}/gates/approve_design/approve`), {
    method: "POST",
    data: { reason: "E2E M3 check" },
    failOnStatusCode: false,
  });
  record("The design can be approved", approval.ok(), approval.ok() ? "approved" : await approval.text());
  if (!approval.ok()) return;

  if (!(await runAgent(page, key, "build", "Build with the agent"))) return;
  const branch = issue.branch || `grain/${key.toLowerCase()}`;
  const built = await fileAt(gh, repo, path, branch).catch(() => "");
  record(
    `The build agent commits ${path}, exactly the TRD's layout`,
    built === metricViewYaml(layout),
    built
      ? built === metricViewYaml(layout)
        ? `on ${branch}`
        : "the file differs from the layout"
      : `not on ${branch}`,
  );
  const tests = await runAgent(page, key, "test", "Run the tests");
  if (!tests) return;
  record("Every measure's test passes", tests.summary.startsWith("All "), tests.summary);
  if (!tests.summary.startsWith("All ")) return;
  if (!(await runAgent(page, key, "data-diff", "Compare with main"))) return;

  // Criterion 2: the changed measure's values by dimension.
  const diff = await call<{ run: { target: string; baseTarget: string; measures?: ViewDiff[] } | null }>(
    page,
    "GET",
    `/api/issues/${key}/diff`,
  );
  writeFileSync(join(out, "diff.json"), JSON.stringify(diff.run, null, 2));
  const v = diff.run?.measures?.find((d) => d.asset.name === VIEW);
  record(
    "It compares the view with main's version built in a second dev schema",
    Boolean(diff.run && diff.run.baseTarget === `${diff.run.target}_base` && v?.status === "compared"),
    v ? `${diff.run?.target} with ${diff.run?.baseTarget}: ${v.summary}` : "no comparison of the view",
  );
  if (!v) return;
  const moved = v.measures.filter((m) => expected.has(m.measure));
  const still = v.measures.filter((m) => !expected.has(m.measure));
  record(
    "Each measure whose expression changed shows changed values by dimension",
    moved.length === expected.size &&
      moved.every((m) => m.status === "compared" && (m.changed ?? 0) > 0 && m.rows.some((r) => r.changed)),
    moved.map((m) => `${m.measure}: ${m.status}, ${m.changed} of ${m.groups} groups changed`).join("; ") ||
      "none compared",
  );
  const drifted = still.filter((m) => m.status !== "compared" || m.changed !== 0);
  record(
    "Every other measure is unchanged",
    still.length > 0 && drifted.length === 0,
    drifted.length
      ? drifted.map((m) => `${m.measure}: ${m.status}, ${m.changed} changed`).join("; ")
      : `${still.length} measures, none changed`,
  );

  await page.goto(url(`/issues/${key}/verify`));
  const panel = page.locator(".diff-panel");
  await panel.waitFor({ timeout: 30_000 });
  const first = moved.find((m) => m.rows.some((r) => r.changed)) ?? moved[0]!;
  const section = page.locator(".measure-diff", { has: page.locator(`h3:text-is("${first.measure}")`) });
  const row = first.rows.find((r) => r.changed);
  const headers = await section.locator("table.diff-table thead th").allInnerTexts();
  const cells = await section.locator("table.diff-table tbody tr").first().locator("td").allInnerTexts();
  record(
    "Verify shows the changed measure's values by dimension (criterion 2)",
    Boolean(row) &&
      v.compareBy.every((c) => headers.includes(c)) &&
      v.compareBy.every((c, n) => cells[n] === formatDimension(row!.dims[c] ?? null)) &&
      cells[v.compareBy.length] === formatMeasure(row!.base) &&
      cells[v.compareBy.length + 1] === formatMeasure(row!.issue) &&
      cells[v.compareBy.length + 2] !== "none",
    `${first.measure} by ${headers.slice(0, v.compareBy.length).join(", ")}: ${cells.join(" | ")}`,
  );
  await page.screenshot({ path: join(out, "verify.png"), fullPage: true });

  // Criterion 1: the pull request.
  await page.goto(url(`/issues/${key}`));
  const accept = page.locator(".evidence-panel button:not([disabled])");
  await accept.waitFor({ timeout: 60_000 });
  await accept.click();
  let pr: { number: number; url: string } | null = null;
  for (let i = 0; i < 30 && !pr; i++) {
    await page.waitForTimeout(2000);
    pr = (
      await call<{ pullRequest: { number: number; url: string } | null }>(
        page,
        "GET",
        `/api/issues/${key}/evidence`,
      )
    ).pullRequest;
  }
  const refusal = pr
    ? ""
    : await page
        .locator(".evidence-panel [role=alert]")
        .innerText({ timeout: 5000 })
        .catch(() => "");
  record(
    "Accept and open PR opens a pull request",
    Boolean(pr),
    pr ? pr.url : `no pull request after 60 s${refusal ? `: ${refusal}` : ""}`,
  );
  if (!pr) return;
  const files = (
    await gh<{ filename: string }[]>(`/repos/${repo}/pulls/${pr.number}/files?per_page=100`)
  ).map((f) => f.filename);
  const want = [path, `specs/${key}/evidence.md`];
  const missing = want.filter((f) => !files.includes(f));
  record(
    "The pull request holds the metric view YAML and the evidence pack (criterion 1)",
    missing.length === 0,
    missing.length ? `missing ${missing.join(", ")}; has ${files.join(", ")}` : files.join(", "),
  );
  // Only the branch's own commits: the history it shares with main has other authors.
  const touched = async (ref: string) =>
    gh<{ sha: string; commit: { author: { name: string } } }[]>(
      `/repos/${repo}/commits?sha=${encodeURIComponent(ref)}&path=${encodeURIComponent(path)}&per_page=100`,
    );
  const onMain = new Set((await touched("main")).map((c) => c.sha));
  const commits = (await touched(branch)).filter((c) => !onMain.has(c.sha));
  const authors = [...new Set(commits.map((c) => c.commit.author.name))];
  record(
    "No manual code: the metric view YAML is the build agent's",
    authors.length === 1 && authors[0] === "Grain build agent",
    `${path} committed on ${branch} by ${authors.join(", ") || "nobody"}`,
  );
  const md = await fileAt(gh, repo, `specs/${key}/evidence.md`, branch);
  writeFileSync(join(out, "evidence.md"), md);
  record(
    "The evidence pack compares the view's measures with main",
    md.includes(`### Metric view \`${VIEW}\``) && moved.every((m) => md.includes(`| \`${m.measure}\` |`)),
    md.split("\n").find((l) => l.startsWith(`### Metric view`)) ?? "no metric view section",
  );
  record("No errors in the page", pageErrors.length === 0, pageErrors.join("; ") || "none");
  console.log(
    `\nNext, for criterion 3: merge ${pr.url}, let the deploy workflow finish, then run\n  npm run e2e:m3 -- --after-merge ${key}`,
  );
}

/** Criterion 3: after merge, the prod metric view is the YAML on main. */
async function afterMergeCheck(page: Page, key: string) {
  const gh = await github();
  const issue = await call<{ key: string; analyticsRepo: string; branch: string }>(
    page,
    "GET",
    `/api/issues/${key}`,
  );
  const repo = issue.analyticsRepo;
  const config = await repoConfig(gh, repo);
  const path = `${config.folder}/${VIEW}.yml`;
  const { pullRequest: pr } = await call<{ pullRequest: { number: number; url: string } | null }>(
    page,
    "GET",
    `/api/issues/${key}/evidence`,
  );
  if (!pr) throw new Error(`${key} has no pull request; run the first part first.`);
  const pull = await gh<{ merged: boolean; merge_commit_sha: string | null; head: { sha: string } }>(
    `/repos/${repo}/pulls/${pr.number}`,
  );
  record(
    "The pull request is merged",
    pull.merged,
    pull.merged ? `${pr.url} as ${pull.merge_commit_sha}` : pr.url,
  );
  if (!pull.merged) return;
  const onMain = await fileAt(gh, repo, path, "main");
  const fromIssue = await fileAt(gh, repo, path, pull.head.sha);
  record(
    "Main holds the issue's metric view YAML",
    onMain === fromIssue,
    onMain === fromIssue ? path : `${path} on main differs from the pull request's`,
  );
  const runs = await gh<{
    workflow_runs: { name: string; conclusion: string | null; status: string; html_url: string }[];
  }>(`/repos/${repo}/actions/runs?branch=main&event=push&head_sha=${pull.merge_commit_sha}`);
  const deploy = runs.workflow_runs.find((r) => /deploy/i.test(r.name));
  record(
    "The deploy workflow ran on the merge",
    deploy?.conclusion === "success",
    deploy
      ? `${deploy.name}: ${deploy.status}, ${deploy.conclusion ?? "not finished"} (${deploy.html_url})`
      : "no deploy run for the merge commit",
  );

  const name = `\`${config.catalog}\`.\`${config.schema}\`.\`${VIEW}\``;
  const rows = await sqlAsYou(`DESCRIBE TABLE EXTENDED ${name} AS JSON`, config.warehouse);
  const described = JSON.parse(rows[0]?.[0] ?? "{}") as Record<string, unknown>;
  const viewText = String(described.view_text ?? described["View Text"] ?? "");
  writeFileSync(join(out, "prod-view.yml"), viewText);
  const inProd = layoutFromMetricView(VIEW, viewText);
  const inGit = layoutFromMetricView(VIEW, onMain);
  record(
    `${config.catalog}.${config.schema}.${VIEW} exists in prod`,
    viewText.length > 0,
    viewText ? `${viewText.split("\n").length} lines of YAML` : "DESCRIBE returned no view text",
  );
  const exact = viewText.trim() === onMain.trim();
  record(
    "The prod metric view matches the YAML in Git (criterion 3)",
    exact || (Boolean(inProd.layout) && JSON.stringify(inProd.layout) === JSON.stringify(inGit.layout)),
    exact
      ? "the same text"
      : inProd.layout
        ? "the same definition, formatted differently"
        : "it differs; see prod-view.yml",
  );
}

async function runCheck() {
  const browser = await chromium.launch({ headless: !env.headed });
  const page = await (await browser.newContext({ storageState: env.statePath })).newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  try {
    await page.goto(env.appUrl);
    await call(page, "GET", "/api/me").catch(() => {
      throw new Error("The app does not accept the saved session. Run `npm run e2e:login` again.");
    });
    if (afterMerge) {
      if (!/^[A-Z]+-\d+$/.test(afterMerge)) throw new Error("Give the issue's key: --after-merge GR-12");
      await afterMergeCheck(page, afterMerge);
    } else await toPullRequest(page, pageErrors);
  } catch (err) {
    record("Run the check", false, (err as Error).message);
    await page.screenshot({ path: join(out, "error.png"), fullPage: true }).catch(() => undefined);
  } finally {
    await browser.close();
    const passed = checks.length > 0 && checks.every((c) => c.passed);
    writeFileSync(
      join(out, "report.md"),
      [
        `# M3 check${afterMerge ? ` after merge of ${afterMerge}` : ""}, ${stamp}`,
        "",
        `App: ${env.appUrl}`,
        "",
        "| Check | Result | Detail |",
        "|---|---|---|",
        ...checks.map(
          (c) => `| ${c.check} | ${c.passed ? "PASS" : "FAIL"} | ${c.detail.replace(/\|/g, "\\|")} |`,
        ),
        "",
        passed ? "All checks passed." : "Some checks failed.",
        "",
        afterMerge
          ? "The view's definition as prod holds it is next to this report."
          : "The TRD, the diff and the evidence pack are next to this report. Merging the pull request changes the prod metric view; close it instead if that is not wanted, and criterion 3 then stays unproven.",
        "",
      ].join("\n"),
    );
    console.log(`\n${passed ? "PASSED" : "FAILED"}. Report: ${out}`);
    process.exitCode = passed ? 0 : 1;
  }
}

await runCheck();
