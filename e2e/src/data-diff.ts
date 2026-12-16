// Data diff end-to-end check (issue #31, M2 acceptance criterion 2): on the real dev workspace, the
// data diff correctly reports a deliberately introduced change to an existing model.
//
// The existing model is the M2 sample mart, which must be on the analytics repo's main branch. The
// change is the one planned in examples/sample-issue/README.md: count partially paid claims as paid.
// The check creates a "fix" issue whose PRD and model layout say so, and commits and approves them
// through the app's API. Then, in the issue's Agents panel, it presses "Build with the agent" (which
// writes the changed query), "Run the tests" and "Compare with main". It passes when the diff shows
// the same rows on both sides, only paid_claim_count changed, and the change equals a direct count
// of adjudicated partially paid claims in fact_claim. It writes the issue's branch and its two dev
// schemas; nothing in prod.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { parseModelLayout, type ModelLayout } from "@grain/core/models";
import { carryCriteria, layoutBlock, parsePrd, type Trd } from "@grain/core/documents";
import { chromium, type Page } from "playwright";
import { parse } from "yaml";
import { readEnv } from "./env.ts";
import { printChanges } from "./progress.ts";

const run = promisify(execFile);
const env = readEnv();
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = join(env.resultsDir, `data-diff-${stamp}`);
mkdirSync(out, { recursive: true });
const examples = join(import.meta.dirname, "../../examples/sample-issue");
const COLUMN = "paid_claim_count";

// The change: a paid claim is one with status paid or partially_paid.
const SAMPLE_PRD = parsePrd(readFileSync(join(examples, "prd.md"), "utf8")).prd;
const PRD = {
  ...SAMPLE_PRD,
  businessCase:
    "Finance counts a partially paid claim as paid. The payer adjudication mart counts only status `paid`, so its paid claim count is lower than Finance's for every payer and month with partially paid claims.",
  requirements: SAMPLE_PRD.requirements.map((r) =>
    r.id === "R4"
      ? {
          ...r,
          acceptance:
            "the paid amount summed over all rows equals the sum of `fact_claim.paid_amount` for adjudicated claims, and a paid claim is one with status `paid` or `partially_paid`.",
        }
      : r,
  ),
  questions:
    '- Are partially paid claims "paid"? Yes, from this change: Finance counts them as paid. Every other column stays as it is.',
};
const SAMPLE = parseModelLayout(parse(readFileSync(join(examples, "layout.yml"), "utf8"))).layout!;
const LAYOUT: ModelLayout = {
  ...SAMPLE,
  columns: SAMPLE.columns.map((c) =>
    c.name === COLUMN
      ? {
          ...c,
          description: "Claims with status paid or partially paid.",
          definition: "count of claims with claim_status in ('paid', 'partially_paid')",
        }
      : c,
  ),
};
const TRD: Omit<Trd, "criteria"> = {
  summary: `Change ${COLUMN} in ${LAYOUT.name} to count partially paid claims as paid. [R4]`,
  changes: `Change the query of pipelines/${LAYOUT.name}.sql; every other column stays as it is. [R4]\n\n### Model \`${LAYOUT.name}\`\n\n${layoutBlock(LAYOUT)}`,
  verification:
    "The existing tests still pass, and the data diff shows only paid_claim_count changing. [R1, R2, R3, R4, R5]",
  maintenance: "The data team owns it. Roll back by reverting the pull request.",
  decisions: "None.",
  tasks: "- The build agent changes the query; the test agent and the data diff check it.",
  extra: [],
};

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
interface DiffColumn {
  name: string;
  changed: number | null;
  baseTotal: number | null;
  issueTotal: number | null;
  on: string;
}
interface Diff {
  status: string;
  baseRows: number | null;
  issueRows: number | null;
  added: number;
  removed: number;
  changed: number;
  duplicateKeys: { base: number; issue: number };
  columns: DiffColumn[];
  summary: string;
}

const url = (path: string) => `${env.appUrl}${path}`;
async function call<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(url(path), { method, data, failOnStatusCode: false });
  if (!res.ok()) throw new Error(`${method} ${path}: HTTP ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}

/** Press an agent's button and wait for the run it starts to finish. */
async function runAgent(page: Page, key: string, agent: string, button: string): Promise<Run | undefined> {
  const runs = async () => (await call<{ runs: Run[] }>(page, "GET", `/api/issues/${key}/agents`)).runs;
  const before = (await runs()).find((r) => r.agent === agent)?.id ?? 0;
  await page.goto(url(`/issues/${key}`));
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
  return state;
}

async function githubToken(): Promise<string> {
  let token = process.env.GITHUB_TOKEN?.trim();
  if (!token) token = (await run("gh", ["auth", "token"]).catch(() => ({ stdout: "" }))).stdout.trim();
  if (!token)
    throw new Error("Set GITHUB_TOKEN or sign in with `gh auth login` to check the analytics repo.");
  return token;
}

/** The CLI counts the expected change as you, so check it is signed in before creating anything. */
async function checkCli(): Promise<void> {
  const profile = env.profile ? ["--profile", env.profile] : [];
  try {
    await run("databricks", ["current-user", "me", ...profile], { timeout: 60_000 });
  } catch {
    const profiles = await run("databricks", ["auth", "profiles"], { timeout: 60_000 })
      .then((r) => r.stdout.trim())
      .catch(() => ""); // The CLI may not be installed at all.
    throw new Error(
      [
        `The Databricks CLI is not signed in${env.profile ? ` with profile "${env.profile}"` : " with a default profile"}, so the test could not count the expected change in fact_claim.`,
        profiles
          ? `Profiles it knows:\n${profiles}\nSet DATABRICKS_CONFIG_PROFILE to the one for this workspace, for example: export DATABRICKS_CONFIG_PROFILE=<name>`
          : "Sign in with: databricks auth login --host <your workspace URL>",
      ].join("\n"),
    );
  }
}

/** The answer as you, read-only: adjudicated partially paid claims in fact_claim right now. */
async function partiallyPaid(): Promise<number> {
  const profile = env.profile ? ["--profile", env.profile] : [];
  const { stdout: list } = await run("databricks", ["api", "get", "/api/2.0/sql/warehouses", ...profile]);
  const warehouse = (JSON.parse(list) as { warehouses: { id: string }[] }).warehouses[0]?.id;
  if (!warehouse) throw new Error("No SQL warehouse is visible to you.");
  const body = JSON.stringify({
    warehouse_id: warehouse,
    wait_timeout: "50s",
    statement:
      "SELECT COUNT(*) FROM workspace.dental_claims.fact_claim WHERE final_adjudication_date IS NOT NULL AND claim_status = 'partially_paid'",
  });
  const { stdout } = await run(
    "databricks",
    ["api", "post", "/api/2.0/sql/statements", "--json", body, ...profile],
    { timeout: 120_000 },
  );
  const r = JSON.parse(stdout) as { status: { state: string }; result?: { data_array?: string[][] } };
  if (r.status.state !== "SUCCEEDED") throw new Error(`The count ended ${r.status.state}.`);
  return Number(r.result?.data_array?.[0]?.[0]);
}

async function main() {
  const browser = await chromium.launch({ headless: !env.headed });
  const page = await (await browser.newContext({ storageState: env.statePath })).newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  try {
    await page.goto(env.appUrl);
    await call(page, "GET", "/api/me").catch(() => {
      throw new Error("The app does not accept the saved session. Run `npm run e2e:login` again.");
    });
    await checkCli();

    // The existing model must be on main: the baseline is built from it (decision 56).
    const issue = await call<{ key: string; version: number; analyticsRepo: string }>(
      page,
      "POST",
      "/api/issues",
      {
        title: `E2E data diff ${stamp}`,
        kind: "fix",
        description: "Count partially paid claims as paid in the payer adjudication mart (M2 criterion 2).",
      },
    );
    const key = issue.key;
    const onMain = await fetch(
      `https://api.github.com/repos/${issue.analyticsRepo}/contents/pipelines/${LAYOUT.name}.sql?ref=main`,
      { headers: { Authorization: `Bearer ${await githubToken()}`, Accept: "application/vnd.github+json" } },
    );
    if (!onMain.ok)
      throw new Error(
        `pipelines/${LAYOUT.name}.sql is not on ${issue.analyticsRepo}'s main branch. Merge the sample mart first.`,
      );
    console.log(`  created ${key}; the sample mart is on main`);

    await call(page, "POST", `/api/issues/${key}/stage`, { version: issue.version, to: "requirements" });
    const prd = await call<{ draft: { version: number } }>(page, "PUT", `/api/issues/${key}/prd`, {
      version: 0,
      prd: PRD,
      base: null,
    });
    await call(page, "POST", `/api/issues/${key}/prd/commit`, { version: prd.draft.version });
    await call(page, "POST", `/api/issues/${key}/gates/prd_signoff/approve`, {
      reason: "E2E data diff check",
    });
    const trd = await call<{ draft: { version: number } }>(page, "PUT", `/api/issues/${key}/trd`, {
      version: 0,
      trd: { ...TRD, criteria: carryCriteria(PRD.requirements) },
      base: null,
    });
    await call(page, "POST", `/api/issues/${key}/trd/commit`, { version: trd.draft.version });
    await call(page, "POST", `/api/issues/${key}/gates/approve_design/approve`, {
      reason: "E2E data diff check",
    });
    console.log("  PRD signed off and design approved");

    const build = await runAgent(page, key, "build", "Build with the agent");
    record(
      "The build agent builds the change",
      build?.status === "succeeded",
      build ? `${build.status}: ${build.status === "succeeded" ? build.summary : build.error}` : "no run",
    );
    if (build?.status !== "succeeded") return;

    const tests = await runAgent(page, key, "test", "Run the tests");
    record(
      "The tests pass on the change",
      tests?.status === "succeeded" && tests.summary.startsWith("All "),
      tests ? `${tests.status}: ${tests.summary || tests.error}` : "no run",
    );
    if (!tests?.summary.startsWith("All ")) return;

    const diffRun = await runAgent(page, key, "data-diff", "Compare with main");
    record(
      "The data diff agent compares the change with main",
      diffRun?.status === "succeeded",
      diffRun ? `${diffRun.status}: ${diffRun.summary || diffRun.error}` : "no run",
    );
    if (diffRun?.status !== "succeeded") return;

    const view = await call<{ run: { baseTarget: string; target: string; results: Diff[] } | null }>(
      page,
      "GET",
      `/api/issues/${key}/diff`,
    );
    const d = view.run?.results[0];
    writeFileSync(join(out, "diff.json"), JSON.stringify(view.run, null, 2));
    record(
      "It compares with main's version built in a second dev schema",
      Boolean(view.run && view.run.baseTarget === `${view.run.target}_base` && d?.status === "compared"),
      `${view.run?.target} with ${view.run?.baseTarget}: ${d?.status}`,
    );
    if (!d) return;
    record(
      "Row counts: the same rows on both sides, none added or removed, keys unique",
      d.baseRows !== null &&
        d.baseRows === d.issueRows &&
        d.added === 0 &&
        d.removed === 0 &&
        d.duplicateKeys.base === 0 &&
        d.duplicateKeys.issue === 0,
      `main ${d.baseRows}, issue ${d.issueRows}, added ${d.added}, removed ${d.removed}`,
    );
    const changedColumns = d.columns
      .filter((c) => (c.changed ?? 0) > 0 || c.on !== "both")
      .map((c) => c.name);
    record(
      `Only ${COLUMN} changed`,
      d.changed > 0 && changedColumns.length === 1 && changedColumns[0] === COLUMN,
      `${d.changed} rows changed; columns: ${changedColumns.join(", ") || "none"}`,
    );
    const col = d.columns.find((c) => c.name === COLUMN);
    const delta =
      col && col.baseTotal !== null && col.issueTotal !== null ? col.issueTotal - col.baseTotal : null;
    const expected = await partiallyPaid();
    record(
      `The change in ${COLUMN} equals the adjudicated partially paid claims in fact_claim`,
      delta === expected,
      `total ${col?.baseTotal} → ${col?.issueTotal} (${delta === null ? "?" : delta >= 0 ? `+${delta}` : delta}); direct count ${expected}`,
    );

    await page.goto(url(`/issues/${key}`));
    const panel = page.locator(".diff-panel");
    await panel.waitFor({ timeout: 30_000 });
    const text = await panel.innerText();
    record(
      "The Data diff panel shows it",
      text.includes("Data diff") && text.includes(COLUMN) && text.includes("Rows with changed values"),
      text.split("\n").slice(0, 3).join(" "),
    );
    await page.screenshot({ path: join(out, "issue.png"), fullPage: true });
    record("No errors in the page", pageErrors.length === 0, pageErrors.join("; ") || "none");
  } catch (err) {
    record("Run the check", false, (err as Error).message);
    await page.screenshot({ path: join(out, "error.png"), fullPage: true }).catch(() => undefined);
  } finally {
    await browser.close();
    const passed = checks.length > 0 && checks.every((c) => c.passed);
    writeFileSync(
      join(out, "report.md"),
      [
        `# Data diff check, ${stamp}`,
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
        "The diff's full result is in diff.json next to this report.",
        "",
      ].join("\n"),
    );
    console.log(`\n${passed ? "PASSED" : "FAILED"}. Report, diff and screenshot: ${out}`);
    process.exitCode = passed ? 0 : 1;
  }
}

await main();
