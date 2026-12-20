// M4 end-to-end check (dashboards; docs/backlog/M4-dashboards.md). It runs in two parts, because
// the agents never merge: a person does.
//
// `npm run e2e:m4` proves criterion 3 on the analytics repo's existing dashboard
// claim_rejection_performance (M4 task 1): the change request "add a filter by payer to the Payer
// Performance page". It creates the issue, commits and signs off its PRD through the app's API, lets
// the design agent draft the TRD (with --own-trd the test writes the dashboard spec itself), then,
// from the issue's pages: "Build with the agent", "Run the tests", "Compare with main" and "Accept
// and open PR". It checks the dev dashboard, that every dataset and widget query ran in the dev
// schema, that the change list on Verify names the new filter, and that the pull request holds the
// dashboard file and the evidence pack.
//
// `npm run e2e:m4 -- --new` proves criterion 1 instead: a new dashboard over the existing metric view
// claims_trend_metrics. The pull request must also hold the dashboard's prod bundle resource.
//
// `npm run e2e:m4 -- --after-merge GR-n` proves criterion 2 once a person has merged that pull request
// and the analytics repo's deploy workflow has run: the prod dashboard is published and is the file
// on main, unchanged (the same file the dev dashboard was made from). It reads prod as you, with the
// Databricks CLI, and changes nothing.
//
// The first part writes the issue's branch, its dev schema, one dev dashboard and one open pull
// request in the analytics repo. Nothing in prod. Merging that pull request changes the prod dashboard.
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  cleanDashboardFile,
  dashboardChanges,
  parseDashboard,
  parseDashboardSpec,
  type DashboardSpecInput,
} from "@grain/core/dashboards";
import {
  carryCriteria,
  dashboardBlock,
  dashboardBlocks,
  parsePrd,
  parseTrd,
  type Trd,
} from "@grain/core/documents";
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
const fresh = args.includes("--new");
const out = join(env.resultsDir, `m4-${afterMerge ? "after-merge-" : fresh ? "new-" : ""}${stamp}`);
mkdirSync(out, { recursive: true });

const EXISTING = "claim_rejection_performance";
const NEW = "payer_rejection_overview";
const VIEW = "claims_trend_metrics";
const PAGE = "Payer Performance";
const FILTER = "Payer";

const CHANGE_PRD = `# PRD for GR-?: Filter the payer page by payer

## Business case

The revenue cycle team uses the ${PAGE} page of the claim rejection dashboard to talk to one payer at a time. Today every chart on the page shows all payers together, so they export to a spreadsheet to look at one. They want to pick payers on the page itself.

## Users and decisions

- Decision-maker: the revenue cycle lead prepares for each payer meeting from this page.
- Analyst: answers questions about one payer's rejections and denials.
- Engineer: the data team owns the dashboard.

## Metric definition

No new metric. The page keeps its measures; the filter narrows them to the chosen payers by \`payer_name\`.

## Requirements

### R1. The ${PAGE} page has a payer filter, and the dashboard still works

Accepted when: the ${PAGE} page has a multi-select filter titled "${FILTER}" on \`payer_name\` from the dashboard's metric view dataset, and every widget on the dashboard runs and returns rows.

## Out of scope

- Other pages and filters.
- Changes to the metric view.

## Questions settled

- One filter for the page, not one per chart.
`;

const NEW_PRD = `# PRD for GR-?: Payer rejection overview

## Business case

The revenue cycle lead wants one small dashboard that shows, for the payers they choose, how many claims were sent and how often they were rejected, month by month. The numbers already exist in the metric view \`${VIEW}\`.

## Users and decisions

- Decision-maker: the revenue cycle lead decides which payers to work with first.
- Analyst: follows the trend after each change in a payer's rules.
- Engineer: the data team owns the dashboard.

## Metric definition

Claims are \`claim_count\` and the rejection rate is \`initial_rejection_rate\` from \`${VIEW}\`, by \`service_month\` and \`payer_name\`.

## Requirements

### R1. A payer rejection overview over the metric view

Accepted when: a new dashboard reads \`${VIEW}\` by name, has a counter of claims, a line chart of the initial rejection rate by service month and a multi-select filter on payer, and every widget runs and returns rows.

## Out of scope

- Changes to the metric view or to other dashboards.

## Questions settled

- One page is enough.
`;

const PRD_MARKDOWN = fresh ? NEW_PRD : CHANGE_PRD;
const parsedPrd = parsePrd(PRD_MARKDOWN);
const PRD = parsedPrd.prd;

/** The dashboard spec --own-trd writes. */
function scriptedSpec(dataset: string): DashboardSpecInput {
  if (!fresh)
    return {
      name: EXISTING,
      title: "Claim rejection performance",
      description: `Add a payer filter to the ${PAGE} page.`,
      widgets: [
        {
          page: PAGE,
          title: FILTER,
          change: "add",
          type: "filter-multi-select",
          dataset,
          fields: ["payer_name"],
          description: "Narrows every chart on the page to the chosen payers.",
          requirements: ["R1"],
        },
      ],
    };
  return {
    name: NEW,
    title: "Payer rejection overview",
    description: `Claims and the initial rejection rate by month, for the payers chosen, from ${VIEW}.`,
    datasets: [
      {
        name: "payer_metrics",
        change: "add",
        label: "Payer metrics",
        metric_view: VIEW,
        description: `${VIEW}, by name, so the environment picks the schema.`,
      },
    ],
    widgets: [
      {
        page: "Overview",
        title: "Claims",
        change: "add",
        type: "counter",
        dataset: "payer_metrics",
        fields: ["claim_count"],
        requirements: ["R1"],
      },
      {
        page: "Overview",
        title: "Initial rejection rate by month",
        change: "add",
        type: "line",
        dataset: "payer_metrics",
        fields: ["service_month", "initial_rejection_rate"],
        requirements: ["R1"],
      },
      {
        page: "Overview",
        title: FILTER,
        change: "add",
        type: "filter-multi-select",
        dataset: "payer_metrics",
        fields: ["payer_name"],
        requirements: ["R1"],
      },
    ],
  };
}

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
interface Change {
  change: string;
  what: string;
  name: string;
  text: string;
}
interface DashboardView {
  name: string;
  path: string;
  onBranch: boolean;
  changes: Change[];
  unmet: string[];
  problems: string[];
  dev: { id: string; name: string; url: string | null } | null;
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
  while (Date.now() - started < 30 * 60_000) {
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

/** Where the analytics repo keeps dashboards and bundle resources. */
async function repoPaths(gh: Gh, repo: string) {
  const config = parse(await fileAt(gh, repo, ".grain/grain.yml", "main")) as {
    paths?: { dashboards?: string; resources?: string };
  };
  return {
    dashboards: config.paths?.dashboards ?? "dashboards",
    resources: config.paths?.resources ?? "resources",
  };
}

/** The bundle resource file on a ref that deploys this dashboard file, and its display name. */
async function resourceFor(gh: Gh, repo: string, folder: string, file: string, ref: string) {
  const list = await gh<{ name: string; path: string }[]>(
    `/repos/${repo}/contents/${folder}?ref=${encodeURIComponent(ref)}`,
  );
  const base = file.split("/").pop()!;
  for (const f of list.filter((x) => /\.ya?ml$/.test(x.name))) {
    const text = await fileAt(gh, repo, f.path, ref);
    if (!text.includes(base)) continue;
    const doc = parse(text) as {
      resources?: { dashboards?: Record<string, { display_name?: string; file_path?: string }> };
      targets?: Record<
        string,
        { resources?: { dashboards?: Record<string, { display_name?: string; file_path?: string }> } }
      >;
    };
    const all = [
      doc.resources?.dashboards,
      ...Object.values(doc.targets ?? {}).map((t) => t.resources?.dashboards),
    ];
    for (const dashboards of all)
      for (const d of Object.values(dashboards ?? {}))
        if (d.file_path?.endsWith(base)) return { path: f.path, displayName: d.display_name ?? "" };
  }
  return null;
}

async function cli(...argv: string[]): Promise<string> {
  const profile = env.profile ? ["--profile", env.profile] : [];
  return (await run("databricks", [...argv, ...profile], { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 }))
    .stdout;
}

/** Criteria 1 and 3: from a signed-off PRD to a pull request, with the change list on Verify. */
async function toPullRequest(page: Page, pageErrors: string[]) {
  const gh = await github();
  record(
    "The PRD parses",
    parsedPrd.problems.length === 0 && PRD.requirements.length === 1,
    parsedPrd.problems.map((p) => p.message).join("; ") || `${PRD.requirements.length} requirement`,
  );
  const issue = await call<{ key: string; version: number; analyticsRepo: string; branch: string }>(
    page,
    "POST",
    "/api/issues",
    {
      title: fresh ? `E2E new dashboard ${stamp}` : `E2E payer filter ${stamp}`,
      kind: "dashboard",
      description: fresh
        ? `A new payer rejection overview over ${VIEW} (M4 criterion 1).`
        : `Add a filter by payer to the ${PAGE} page of ${EXISTING} (M4 criterion 3).`,
    },
  );
  const key = issue.key;
  const repo = issue.analyticsRepo;
  const paths = await repoPaths(gh, repo);
  const name = fresh ? NEW : EXISTING;
  const path = `${paths.dashboards}/${name}.lvdash.json`;
  let dataset = "payer_metrics";
  if (!fresh) {
    const mainText = await fileAt(gh, repo, path, "main").catch(() => {
      throw new Error(`${path} is not on ${repo}'s main branch; the check changes that existing dashboard.`);
    });
    const main = parseDashboard(mainText).dashboard;
    const ds = main?.datasets.find((d) => d.kind === "metric_view" && d.fields.includes("payer_name"));
    if (!main || !ds) throw new Error(`${path} on main has no metric view dataset with payer_name.`);
    if (!main.pages.some((p) => p.label === PAGE)) throw new Error(`${path} on main has no page "${PAGE}".`);
    dataset = ds.name;
    console.log(`  created ${key}; ${path} is on main, its payer field in dataset ${ds.name}`);
  } else console.log(`  created ${key}; the new dashboard goes to ${path}`);

  await call(page, "POST", `/api/issues/${key}/stage`, { version: issue.version, to: "requirements" });
  const prd = await call<{ draft: { version: number } }>(page, "PUT", `/api/issues/${key}/prd`, {
    version: 0,
    prd: PRD,
    base: null,
  });
  await call(page, "POST", `/api/issues/${key}/prd/commit`, { version: prd.draft.version });
  await call(page, "POST", `/api/issues/${key}/gates/prd_signoff/approve`, { reason: "E2E M4 check" });
  console.log(`  ${key}: PRD committed and signed off`);

  if (ownTrd) {
    const spec = parseDashboardSpec(scriptedSpec(dataset)).spec!;
    const trd: Omit<Trd, "criteria"> = {
      summary: fresh
        ? `A new dashboard ${NEW} over ${VIEW}. [R1]`
        : `Add a payer filter to the ${PAGE} page of ${EXISTING}. [R1]`,
      changes: `${fresh ? "Add" : "Change"} the dashboard file. [R1]\n\n### Dashboard \`${name}\`\n\n${dashboardBlock(spec)}`,
      verification:
        "Every dataset and widget query runs in the dev schema; the change list names the filter. [R1]",
      maintenance: "The data team owns it. Roll back by reverting the pull request.",
      decisions: "None.",
      tasks: "- The build agent writes the dashboard; the test agent and the data diff check it.",
      extra: [],
    };
    const draft = await call<{ draft: { version: number } }>(page, "PUT", `/api/issues/${key}/trd`, {
      version: 0,
      trd: { ...trd, criteria: carryCriteria(PRD.requirements) },
      base: null,
    });
    await call(page, "POST", `/api/issues/${key}/trd/commit`, { version: draft.draft.version });
  } else {
    if (!(await runAgent(page, key, "design", "Draft with the agent", "/trd"))) return;
    const trd = await call<{ draft: { version: number } }>(page, "GET", `/api/issues/${key}/trd`);
    await call(page, "POST", `/api/issues/${key}/trd/commit`, { version: trd.draft.version });
  }
  const trd = await call<{ markdown: string }>(page, "GET", `/api/issues/${key}/trd`);
  writeFileSync(join(out, "trd.md"), trd.markdown);
  const block = dashboardBlocks(parseTrd(trd.markdown).trd.changes).find((b) => b.spec?.name === name);
  record(
    `The TRD has a dashboard spec for ${name}`,
    Boolean(block?.spec),
    block?.spec
      ? `${block.spec.widgets.length} widgets, ${block.spec.datasets.length} datasets`
      : block
        ? `the spec has problems: ${block.problems.join("; ")}`
        : "no dashboard spec for it",
  );
  if (!block?.spec) return;
  const approval = await page.request.fetch(url(`/api/issues/${key}/gates/approve_design/approve`), {
    method: "POST",
    data: { reason: "E2E M4 check" },
    failOnStatusCode: false,
  });
  record("The design can be approved", approval.ok(), approval.ok() ? "approved" : await approval.text());
  if (!approval.ok()) return;

  if (!(await runAgent(page, key, "build", "Build with the agent"))) return;
  const branch = issue.branch || `grain/${key.toLowerCase()}`;
  const built = await fileAt(gh, repo, path, branch).catch(() => "");
  const parsed = built ? parseDashboard(built).dashboard : null;
  record(
    `The build agent commits ${path}`,
    Boolean(parsed),
    parsed ? `on ${branch}, ${parsed.pages.flatMap((p) => p.widgets).length} widgets` : `not on ${branch}`,
  );
  if (!parsed) return;
  record(
    "No dataset pins a catalog or schema, so the same file runs in dev and prod (criterion 2)",
    parsed.datasets.every((d) => d.pinned.length === 0),
    parsed.datasets
      .filter((d) => d.pinned.length > 0)
      .map((d) => `${d.label} pins ${d.pinned.join(", ")}`)
      .join("; ") || `${parsed.datasets.length} datasets, none pinned`,
  );

  const tests = await runAgent(page, key, "test", "Run the tests");
  if (!tests) return;
  record(
    "Every dataset and widget query passes in the dev schema",
    tests.summary.startsWith("All "),
    tests.summary,
  );
  if (!(await runAgent(page, key, "data-diff", "Compare with main"))) return;

  // The change list and the dev dashboard on Verify (criterion 3).
  const view = await call<{ dashboards: DashboardView[]; warning: string | null }>(
    page,
    "GET",
    `/api/issues/${key}/dashboards`,
  );
  writeFileSync(join(out, "dashboards.json"), JSON.stringify(view, null, 2));
  const d = view.dashboards.find((x) => x.name === name);
  record(
    "There is a dev dashboard for the issue",
    Boolean(d?.dev),
    d?.dev ? `${d.dev.name}${d.dev.url ? ` at ${d.dev.url}` : ""}` : (view.warning ?? "none found"),
  );
  const filter = d?.changes.find((c) => c.change === "added" && c.name === FILTER);
  record(
    `The change list names the new ${FILTER} filter`,
    Boolean(filter) && (d?.unmet.length ?? 1) === 0,
    filter
      ? `${filter.text}${d!.unmet.length ? `; not done: ${d!.unmet.join(" ")}` : ""}`
      : (d?.changes.map((c) => c.text).join("; ") ?? "no change list"),
  );
  await page.goto(url(`/issues/${key}/verify`));
  const panel = page.locator("section[aria-labelledby=dashboards-heading]");
  await panel.waitFor({ timeout: 30_000 });
  const shown = await panel.innerText();
  record(
    "Verify shows the change list with the filter, and a link to the dev dashboard (criterion 3)",
    Boolean(filter && shown.includes(filter.text)) &&
      (await panel.locator("a", { hasText: "Open the dev dashboard" }).count()) > 0,
    filter && shown.includes(filter.text) ? filter.text : shown.slice(0, 300),
  );
  await page.screenshot({ path: join(out, "verify.png"), fullPage: true });

  // The pull request (criteria 1 and 3).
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
  record("Accept and open PR opens a pull request", Boolean(pr), pr ? pr.url : "no pull request after 60 s");
  if (!pr) return;
  const files = (
    await gh<{ filename: string }[]>(`/repos/${repo}/pulls/${pr.number}/files?per_page=100`)
  ).map((f) => f.filename);
  const resource = await resourceFor(gh, repo, paths.resources, path, branch);
  const want = [path, `specs/${key}/evidence.md`, ...(fresh ? [resource?.path ?? "a bundle resource"] : [])];
  const missing = want.filter((f) => !files.includes(f));
  record(
    `The pull request holds the dashboard file${fresh ? ", its bundle resource" : ""} and the evidence pack (criterion ${fresh ? 1 : 3})`,
    missing.length === 0,
    missing.length ? `missing ${missing.join(", ")}; has ${files.join(", ")}` : files.join(", "),
  );
  const md = await fileAt(gh, repo, `specs/${key}/evidence.md`, branch);
  writeFileSync(join(out, "evidence.md"), md);
  record(
    "The evidence pack lists the dashboard's changes",
    md.includes(`### Dashboard \`${name}\``) && md.includes(FILTER),
    md.split("\n").find((l) => l.startsWith("### Dashboard")) ?? "no dashboard section",
  );
  record("No errors in the page", pageErrors.length === 0, pageErrors.join("; ") || "none");
  console.log(
    `\nNext, for criterion 2: merge ${pr.url}, let the deploy workflow finish, then run\n  npm run e2e:m4 -- --after-merge ${key}`,
  );
}

/** Criterion 2: after merge, the prod dashboard is published and is the file on main, unchanged. */
async function afterMergeCheck(page: Page, key: string) {
  const gh = await github();
  const issue = await call<{ key: string; analyticsRepo: string }>(page, "GET", `/api/issues/${key}`);
  const repo = issue.analyticsRepo;
  const paths = await repoPaths(gh, repo);
  const { pullRequest: pr } = await call<{ pullRequest: { number: number; url: string } | null }>(
    page,
    "GET",
    `/api/issues/${key}/evidence`,
  );
  if (!pr) throw new Error(`${key} has no pull request; run the first part first.`);
  const pull = await gh<{ merged: boolean; merge_commit_sha: string | null }>(
    `/repos/${repo}/pulls/${pr.number}`,
  );
  record(
    "The pull request is merged",
    pull.merged,
    pull.merged ? `${pr.url} as ${pull.merge_commit_sha}` : pr.url,
  );
  if (!pull.merged) return;
  const files = (
    await gh<{ filename: string }[]>(`/repos/${repo}/pulls/${pr.number}/files?per_page=100`)
  ).map((f) => f.filename);
  const path = files.find((f) => f.startsWith(`${paths.dashboards}/`) && f.endsWith(".lvdash.json"));
  if (!path) throw new Error(`The pull request changes no dashboard file in ${paths.dashboards}/.`);
  const runs = await gh<{
    workflow_runs: { name: string; conclusion: string | null; status: string; html_url: string }[];
  }>(`/repos/${repo}/actions/runs?branch=main&event=push&head_sha=${pull.merge_commit_sha}`);
  const deploy = runs.workflow_runs.find((r) => /deploy/i.test(r.name));
  record(
    "The deploy workflow ran on the merge",
    deploy?.conclusion === "success",
    deploy
      ? `${deploy.name}: ${deploy.status}, ${deploy.conclusion ?? "not finished"} (${deploy.html_url})`
      : "no deploy run",
  );

  const onMain = await fileAt(gh, repo, path, "main");
  const resource = await resourceFor(gh, repo, paths.resources, path, "main");
  if (!resource?.displayName)
    throw new Error(`No bundle resource on main deploys ${path} with a display name.`);
  const listed = JSON.parse(await cli("lakeview", "list", "--output", "json")) as {
    dashboard_id: string;
    display_name: string;
    lifecycle_state?: string;
  }[];
  const prod = listed.find((x) => x.display_name === resource.displayName && x.lifecycle_state !== "TRASHED");
  record(
    `The prod dashboard "${resource.displayName}" exists`,
    Boolean(prod),
    prod ? prod.dashboard_id : `not among the ${listed.length} dashboards you can see`,
  );
  if (!prod) return;
  const stored = JSON.parse(await cli("lakeview", "get", prod.dashboard_id, "--output", "json")) as {
    serialized_dashboard?: string;
  };
  writeFileSync(join(out, "prod.lvdash.json"), stored.serialized_dashboard ?? "");
  const inProd = parseDashboard(cleanDashboardFile(stored.serialized_dashboard ?? "{}")).dashboard;
  const inGit = parseDashboard(onMain).dashboard;
  const differ = inProd && inGit ? dashboardChanges(inGit, inProd) : null;
  record(
    "The prod dashboard is the file on main, with no edits (criterion 2)",
    differ !== null && differ.length === 0,
    differ === null
      ? "could not read one of them"
      : differ.length
        ? differ.map((c) => c.text).join("; ")
        : path,
  );
  const published = await cli("lakeview", "get-published", prod.dashboard_id, "--output", "json")
    .then((s) => JSON.parse(s) as { display_name?: string; embed_credentials?: boolean })
    .catch((err: Error) => err);
  record(
    "The prod dashboard is published",
    !(published instanceof Error),
    published instanceof Error
      ? published.message.split("\n")[0]!
      : `embed_credentials ${String(published.embed_credentials ?? false)}`,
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
        `# M4 check${afterMerge ? ` after merge of ${afterMerge}` : fresh ? " (new dashboard)" : ""}, ${stamp}`,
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
          ? "The prod dashboard as the workspace stores it is next to this report."
          : "The TRD, the dashboards view and the evidence pack are next to this report. Merging the pull request changes the prod dashboard; close it instead if that is not wanted, and criterion 2 then stays unproven.",
        "",
      ].join("\n"),
    );
    console.log(`\n${passed ? "PASSED" : "FAILED"}. Report: ${out}`);
    process.exitCode = passed ? 0 : 1;
  }
}

await runCheck();
