// Build agent end-to-end check (issue #29): on the real dev workspace, an approved design becomes
// pipeline SQL and tests on the issue's branch and a built model in the issue's dev schema.
//
// It creates one issue and, through the app's API, commits and signs off the M2 sample PRD and
// commits and approves a TRD with the sample model layout (examples/sample-issue). It then presses
// "Build with the agent" in the issue's Agents panel and checks the result:
// - in Git, with GITHUB_TOKEN or `gh auth token`: the model and its tests on grain/gr-<n>, by the agent;
// - in the workspace, with the Databricks CLI: the materialized view in the issue's dev schema.
// It writes the issue's branch in the analytics repo and the issue's dev schema; nothing in prod.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { parseModelLayout } from "@grain/core/models";
import { carryCriteria, layoutBlock, parsePrd, type Trd } from "@grain/core/documents";
import { chromium, type Page } from "playwright";
import { parse } from "yaml";
import { readEnv } from "./env.ts";
import { printChanges } from "./progress.ts";

const run = promisify(execFile);
const env = readEnv();
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = join(env.resultsDir, `build-${stamp}`);
mkdirSync(out, { recursive: true });
const examples = join(import.meta.dirname, "../../examples/sample-issue");
const PRD = parsePrd(readFileSync(join(examples, "prd.md"), "utf8")).prd;
const LAYOUT = parseModelLayout(parse(readFileSync(join(examples, "layout.yml"), "utf8"))).layout!;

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

const url = (path: string) => `${env.appUrl}${path}`;
async function call<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(url(path), { method, data, failOnStatusCode: false });
  if (!res.ok()) throw new Error(`${method} ${path}: HTTP ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}

const TRD: Omit<Trd, "criteria"> = {
  summary:
    "One mart, mart_payer_adjudication_monthly, over fact_claim and dim_organization. [R1, R2, R3, R4, R5]",
  changes: `Add pipelines/${LAYOUT.name}.sql and its tests. [R1, R2, R3, R4, R5]\n\n### Model \`${LAYOUT.name}\`\n\n${layoutBlock(LAYOUT)}`,
  verification: "Each test in tests/models names its requirement. [R1, R2, R3, R4, R5]",
  maintenance: "The data team owns it. Roll back by reverting the pull request.",
  decisions: "None.",
  tasks: "- The build agent writes the query and builds it in the issue's dev schema.",
  extra: [],
};

async function githubFile(
  repo: string,
  branch: string,
  path: string,
): Promise<{ text: string; author: string } | null> {
  let token = process.env.GITHUB_TOKEN?.trim();
  if (!token) token = (await run("gh", ["auth", "token"]).catch(() => ({ stdout: "" }))).stdout.trim();
  if (!token) throw new Error("Set GITHUB_TOKEN or sign in with `gh auth login` to check the branch.");
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" };
  const file = await fetch(
    `https://api.github.com/repos/${repo}/contents/${path}?ref=${encodeURIComponent(branch)}`,
    { headers },
  );
  if (!file.ok) return null;
  const body = (await file.json()) as { content: string };
  const commits = (await (
    await fetch(
      `https://api.github.com/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&path=${encodeURIComponent(path)}`,
      { headers },
    )
  ).json()) as { commit: { author: { name: string } } }[];
  return {
    text: Buffer.from(body.content, "base64").toString("utf8"),
    author: commits[0]?.commit.author.name ?? "",
  };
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

    // An approved design, through the API.
    const issue = await call<{ key: string; version: number; analyticsRepo: string }>(
      page,
      "POST",
      "/api/issues",
      {
        title: `E2E build ${stamp}`,
        kind: "model",
        description: "The M2 sample: payer adjudication timeliness mart.",
      },
    );
    const key = issue.key;
    console.log(`  created ${key}`);
    await call(page, "POST", `/api/issues/${key}/stage`, { version: issue.version, to: "requirements" });
    const prd = await call<{ draft: { version: number } }>(page, "PUT", `/api/issues/${key}/prd`, {
      version: 0,
      prd: PRD,
      base: null,
    });
    await call(page, "POST", `/api/issues/${key}/prd/commit`, { version: prd.draft.version });
    await call(page, "POST", `/api/issues/${key}/gates/prd_signoff/approve`, { reason: "E2E build check" });
    const trd = await call<{ draft: { version: number } }>(page, "PUT", `/api/issues/${key}/trd`, {
      version: 0,
      trd: { ...TRD, criteria: carryCriteria(PRD.requirements) },
      base: null,
    });
    await call(page, "POST", `/api/issues/${key}/trd/commit`, { version: trd.draft.version });
    await call(page, "POST", `/api/issues/${key}/gates/approve_design/approve`, {
      reason: "E2E build check",
    });
    console.log("  PRD signed off and design approved");

    // The build agent.
    await page.goto(url(`/issues/${key}`));
    await page.click("button:has-text('Build with the agent')");
    const started = Date.now();
    let runState: { status: string; summary: string; error: string | null } | undefined;
    const say = printChanges();
    while (Date.now() - started < 20 * 60_000) {
      runState = (
        await call<{ runs: { agent: string; status: string; summary: string; error: string | null }[] }>(
          page,
          "GET",
          `/api/issues/${key}/agents`,
        )
      ).runs.find((r) => r.agent === "build");
      if (runState && ["succeeded", "failed", "cancelled"].includes(runState.status)) break;
      say(`  ${runState?.status ?? "no run"}${runState?.summary ? `: ${runState.summary}` : ""}\n`);
      await page.waitForTimeout(10_000);
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    record(
      "The agent builds the model",
      runState?.status === "succeeded",
      runState
        ? `${runState.status} after about ${seconds} s: ${runState.status === "failed" ? runState.error : runState.summary}`
        : "no run",
    );
    await page.reload();
    await page.waitForSelector(".agents-panel");
    await page.screenshot({ path: join(out, "issue.png"), fullPage: true });
    if (runState?.status !== "succeeded") return;

    // In Git.
    const branch = `grain/${key.toLowerCase()}`;
    const model = await githubFile(issue.analyticsRepo, branch, `pipelines/${LAYOUT.name}.sql`);
    const tests = await githubFile(issue.analyticsRepo, branch, `tests/models/${LAYOUT.name}.sql`);
    const query = model?.text.split("-- grain:query:start")[1]?.split("-- grain:query:end")[0]?.trim() ?? "";
    if (model) writeFileSync(join(out, `${LAYOUT.name}.sql`), model.text);
    record(
      "The model and its tests are on the issue's branch, by the agent",
      Boolean(model && tests) &&
        model!.author === "Grain build agent" &&
        !query.endsWith("WHERE false") &&
        query.length > 0,
      model
        ? `${branch}: model by ${model.author}, tests ${tests ? "present" : "missing"}; query of ${query.split("\n").length} lines`
        : `pipelines/${LAYOUT.name}.sql not on ${branch}`,
    );
    record(
      "Every requirement has a test in the tests file",
      ["R1", "R2", "R3", "R4", "R5"].every((r) => tests?.text.includes(`-- requirement: ${r}`)),
      (tests?.text.match(/-- requirement: R\d+/g) ?? []).join(", "),
    );

    // In the workspace.
    const dev = `workspace.grain_dev_${key.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
    const profile = env.profile ? ["--profile", env.profile] : [];
    try {
      const table = JSON.parse(
        (
          await run(
            "databricks",
            ["api", "get", `/api/2.1/unity-catalog/tables/${dev}.${LAYOUT.name}`, ...profile],
            { timeout: 120_000 },
          )
        ).stdout,
      ) as { table_type?: string; columns?: { name: string; type_text: string }[] };
      const cols = (table.columns ?? []).map((c) => `${c.name} ${c.type_text}`);
      const want = LAYOUT.columns.map((c) => `${c.name} ${c.type.toLowerCase()}`);
      record(
        "The model is built in the issue's dev schema with the layout's columns",
        table.table_type === "MATERIALIZED_VIEW" &&
          JSON.stringify(cols.map((c) => c.toLowerCase())) === JSON.stringify(want),
        `${dev}.${LAYOUT.name}: ${table.table_type}; ${cols.join(", ")}`,
      );
    } catch (err) {
      record(
        "The model is built in the issue's dev schema with the layout's columns",
        false,
        `the Databricks CLI could not read it: ${(err as Error).message.split("\n")[0]}`,
      );
    }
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
        `# Build agent check, ${stamp}`,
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
        "The pipeline SQL the agent committed is next to this report.",
        "",
      ].join("\n"),
    );
    console.log(`\n${passed ? "PASSED" : "FAILED"}. Report, SQL and screenshot: ${out}`);
    process.exitCode = passed ? 0 : 1;
  }
}

await main();
