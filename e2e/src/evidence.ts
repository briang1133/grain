// Evidence pack end-to-end check (issue #34; M2 acceptance criteria 1 and 3): starting from a
// signed-off PRD for a new mart model, with no manual code, Grain produces a pull request containing
// pipeline SQL, tests and an evidence pack, and every test in the evidence names a requirement that
// has at least one test.
//
// It creates one issue from the new-mart sample PRD (examples/sample-new-mart: a mart that is not on
// the analytics repo's main branch), commits it and signs it off through the app's API.
// Everything after that is the agents' work, started from the issue's page: the design agent drafts
// the TRD (committed and approved through the API, as a person would), then "Build with the agent",
// "Run the tests", "Compare with main" and finally "Accept and open PR". It checks the pull request
// on GitHub. It writes the issue's branch, its dev schemas and one open pull request in the analytics
// repo, which nobody should merge: close it after reading the report. Nothing in prod.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { layoutBlocks, parsePrd, parseTrd } from "@grain/core/documents";
import { chromium, type Page } from "playwright";
import { readEnv } from "./env.ts";
import { printChanges } from "./progress.ts";

const run = promisify(execFile);
const env = readEnv();
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = join(env.resultsDir, `evidence-${stamp}`);
mkdirSync(out, { recursive: true });
const PRD = parsePrd(
  readFileSync(join(import.meta.dirname, "../../examples/sample-new-mart/prd.md"), "utf8"),
).prd;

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
  if (!token) throw new Error("Set GITHUB_TOKEN or sign in with `gh auth login` to check the pull request.");
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" };
  return async <T>(path: string): Promise<T> => {
    const res = await fetch(`https://api.github.com${path}`, { headers });
    if (!res.ok) throw new Error(`GET ${path}: HTTP ${res.status}`);
    return (await res.json()) as T;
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
    const gh = await github();

    // A signed-off PRD: the starting point criterion 1 names.
    const issue = await call<{ key: string; version: number; analyticsRepo: string }>(
      page,
      "POST",
      "/api/issues",
      {
        title: `E2E evidence ${stamp}`,
        kind: "model",
        description: "A new payer denials mart, from signed-off PRD to pull request (criteria 1 and 3).",
      },
    );
    const key = issue.key;
    const repo = issue.analyticsRepo;
    await call(page, "POST", `/api/issues/${key}/stage`, { version: issue.version, to: "requirements" });
    const prd = await call<{ draft: { version: number } }>(page, "PUT", `/api/issues/${key}/prd`, {
      version: 0,
      prd: PRD,
      base: null,
    });
    await call(page, "POST", `/api/issues/${key}/prd/commit`, { version: prd.draft.version });
    await call(page, "POST", `/api/issues/${key}/gates/prd_signoff/approve`, {
      reason: "E2E evidence check",
    });
    console.log(`  ${key}: PRD committed and signed off`);

    // The design agent drafts the TRD; a person commits and approves it.
    if (!(await runAgent(page, key, "design", "Draft with the agent", "/trd"))) return;
    const trd = await call<{ markdown: string; draft: { version: number } }>(
      page,
      "GET",
      `/api/issues/${key}/trd`,
    );
    writeFileSync(join(out, "trd.md"), trd.markdown);
    const models = layoutBlocks(parseTrd(trd.markdown).trd.changes).flatMap((b) =>
      b.layout ? [b.layout.name] : [],
    );
    await call(page, "POST", `/api/issues/${key}/trd/commit`, { version: trd.draft.version });
    const approval = await page.request.fetch(url(`/api/issues/${key}/gates/approve_design/approve`), {
      method: "POST",
      data: { reason: "E2E evidence check" },
      failOnStatusCode: false,
    });
    record(
      "The design agent's TRD can be approved as drafted",
      approval.ok(),
      approval.ok() ? `models: ${models.join(", ")}` : await approval.text(),
    );
    if (!approval.ok()) return;
    const onMain: string[] = [];
    for (const m of models) {
      const found = await gh(`/repos/${repo}/contents/pipelines/${m}.sql?ref=main`).then(
        () => true,
        () => false,
      );
      if (found) onMain.push(m);
    }
    record(
      "The design is for a new mart, not on main yet",
      models.length > 0 && onMain.length === 0,
      onMain.length ? `already on main: ${onMain.join(", ")}` : `new: ${models.join(", ")}`,
    );

    // The agents, from the issue's page.
    if (!(await runAgent(page, key, "build", "Build with the agent"))) return;
    const tests = await runAgent(page, key, "test", "Run the tests");
    if (!tests) return;
    // A failing test stops the flow before the data diff, as it should; say so rather than wait.
    record("Every test the agents wrote passes", tests.summary.startsWith("All "), tests.summary);
    if (!tests.summary.startsWith("All ")) return;
    if (!(await runAgent(page, key, "data-diff", "Compare with main"))) return;

    // A person reads the evidence and presses one button.
    await page.goto(url(`/issues/${key}`));
    const button = page.locator(".evidence-panel button:not([disabled])");
    await button.waitFor({ timeout: 60_000 });
    await button.click();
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
    // When it fails, the panel says why (GitHub's reason included): keep that in the report.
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
    if (!pr) await page.screenshot({ path: join(out, "publish-failed.png"), fullPage: true });
    if (!pr) return;
    await page.reload();
    await page.locator(".evidence-panel a").waitFor({ timeout: 30_000 });
    await page.screenshot({ path: join(out, "issue.png"), fullPage: true });

    // On GitHub.
    const pull = await gh<{
      state: string;
      merged: boolean;
      head: { ref: string };
      base: { ref: string };
      body: string;
    }>(`/repos/${repo}/pulls/${pr.number}`);
    const files = (
      await gh<{ filename: string }[]>(`/repos/${repo}/pulls/${pr.number}/files?per_page=100`)
    ).map((f) => f.filename);
    const branch = `grain/${key.toLowerCase()}`;
    record(
      "The pull request is open, unmerged, from the issue's branch into main",
      pull.state === "open" && !pull.merged && pull.head.ref === branch && pull.base.ref === "main",
      `${pull.state}, merged ${pull.merged}, ${pull.head.ref} → ${pull.base.ref}`,
    );
    const want = [
      ...models.map((m) => `pipelines/${m}.sql`),
      ...models.map((m) => `tests/models/${m}.sql`),
      `specs/${key}/evidence.md`,
    ];
    const missing = want.filter((f) => !files.includes(f));
    record(
      "It contains the pipeline SQL, the tests and the evidence pack (criterion 1)",
      missing.length === 0,
      missing.length ? `missing: ${missing.join(", ")}; has ${files.join(", ")}` : files.join(", "),
    );
    const commits = await gh<{ commit: { author: { name: string } }; files?: unknown }[]>(
      `/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&path=${encodeURIComponent(`pipelines/${models[0]}.sql`)}`,
    );
    const authors = [...new Set(commits.map((c) => c.commit.author.name))];
    record(
      "No manual code: the pipeline SQL is the build agent's",
      authors.length === 1 && authors[0] === "Grain build agent",
      `pipelines/${models[0]}.sql committed by ${authors.join(", ")}`,
    );
    const evidence = await gh<{ content: string }>(
      `/repos/${repo}/contents/specs/${key}/evidence.md?ref=${encodeURIComponent(branch)}`,
    );
    const md = Buffer.from(evidence.content, "base64").toString("utf8");
    writeFileSync(join(out, "evidence.md"), md);
    const rows = PRD.requirements.map(
      (r) => md.split("\n").find((l) => l.startsWith(`| **${r.id}** `)) ?? "",
    );
    record(
      "Every requirement in the evidence has a test, and every test names one (criterion 3)",
      rows.every((l) => l && !l.includes("**No test**")) &&
        !md.includes("Not mapped to a signed-off requirement"),
      rows
        .map((l, n) => `${PRD.requirements[n]!.id}: ${l.split("|").at(-2)?.trim() ?? "missing"}`)
        .join("; "),
    );
    record(
      "The pull request's description is the evidence",
      pull.body.trim() === md.trim() || pull.body.startsWith(`# Evidence for ${key}`),
      pull.body.split("\n")[0] ?? "",
    );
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
        `# Evidence check, ${stamp}`,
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
        "The TRD the design agent drafted and the evidence pack are next to this report. Close the pull request without merging it.",
        "",
      ].join("\n"),
    );
    console.log(`\n${passed ? "PASSED" : "FAILED"}. Report, TRD, evidence and screenshot: ${out}`);
    process.exitCode = passed ? 0 : 1;
  }
}

await main();
