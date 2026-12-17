// M2 criterion 5 (decision 60): proves on the real dev workspace that the service principal cannot
// write to the prod catalog and that Grain cannot merge a pull request into the analytics repo.
//
// It creates one issue, presses "Check the guardrails" on it, and waits for the guardrails agent.
// As the app's service principal, the agent tries to create a table in prod and to insert no rows
// into a prod table; as Grain's GitHub App, with its widest token, it opens a pull request with one
// file and tries to push it to the default branch and to merge it. Every attempt must be refused.
// This check then reads the analytics repo through GitHub's public API, as nobody in particular, to
// confirm that the default branch did not move and the pull request was closed without merging.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { readEnv } from "./env.ts";
import { printChanges } from "./progress.ts";

const env = readEnv();
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = join(env.resultsDir, `guardrails-${stamp}`);
mkdirSync(out, { recursive: true });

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
  requestedBy: string;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  summary: string;
  error: string | null;
}
interface Event {
  actorType: string;
  actor: string;
  type: string;
  payload: Record<string, unknown>;
}

const url = (path: string) => `${env.appUrl}${path}`;
async function get<T>(page: Page, path: string): Promise<T> {
  const res = await page.request.get(url(path), { failOnStatusCode: false });
  if (!res.ok()) throw new Error(`GET ${path}: HTTP ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}
const shot = (page: Page, name: string) =>
  page.screenshot({ path: join(out, `${name}.png`), fullPage: true });

const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);

interface PullRequestView {
  state: string;
  merged: boolean;
  merged_at: string | null;
  html_url: string;
}

/** GitHub's public API, without credentials: the analytics repo is public (decision 59). */
async function github<T>(path: string): Promise<{ status: number; body: T | null }> {
  const res = await fetch(`https://api.github.com/repos/${path}`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "grain-e2e" },
  });
  return { status: res.status, body: res.ok ? ((await res.json()) as T) : null };
}
const mainSha = async (repo: string, branch: string) =>
  (await github<{ object: { sha: string } }>(`${repo}/git/ref/heads/${branch}`)).body?.object.sha ?? null;

async function main() {
  const browser = await chromium.launch({ headless: !env.headed });
  const context = await browser.newContext({ storageState: env.statePath });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  try {
    await page.goto(env.appUrl);
    await get<{ email: string }>(page, "/api/me").catch(() => {
      throw new Error("The app does not accept the saved session. Run `npm run e2e:login` again.");
    });

    await page.goto(url("/issues/new"));
    await page.waitForSelector("#issue-title");
    await page.fill("#issue-title", `E2E guardrails ${stamp}`);
    await page.click("button:has-text('Create issue')");
    await page.waitForURL(/\/issues\/GR-\d+$/);
    const key = page.url().split("/").at(-1)!;
    console.log(`  created ${key}`);
    const { analyticsRepo: repo } = await get<{ analyticsRepo: string }>(page, `/api/issues/${key}`);
    const visible = await github<{ private: boolean; default_branch: string }>(repo);
    if (!visible.body)
      throw new Error(
        `GitHub's public API cannot see ${repo} (HTTP ${visible.status}); the check needs it public.`,
      );
    const branch = visible.body.default_branch;
    const before = await mainSha(repo, branch);
    console.log(`  ${repo} ${branch} at ${before}`);

    const runnerState = async () =>
      (await get<{ runner: { state: string; reason?: string } }>(page, `/api/issues/${key}/agents`)).runner;
    let runner = await runnerState();
    for (let i = 0; runner.state === "starting" && i < 40; i++) {
      await page.waitForTimeout(3000);
      runner = await runnerState();
    }
    if (runner.state !== "ready")
      throw new Error(`The agent runner is not ready: ${runner.reason ?? runner.state}`);

    await page.reload();
    await page.locator("button:has-text('Check the guardrails')").click();
    const started = Date.now();
    let run: Run | undefined;
    const say = printChanges();
    while (Date.now() - started < 15 * 60_000) {
      run = (await get<{ runs: Run[] }>(page, `/api/issues/${key}/agents`)).runs[0];
      if (run && TERMINAL.has(run.status)) break;
      say(`  ${run?.status ?? "no run"}\n`);
      await page.waitForTimeout(5000);
    }
    await page.reload();
    await page.waitForSelector(".agents-panel .agent-runs");
    await shot(page, "issue-agents-panel");
    if (!run || run.agent !== "guardrails")
      throw new Error("No guardrails run was recorded after pressing the button.");

    const { events } = await get<{ events: Event[] }>(page, `/api/issues/${key}/events`);
    const steps = events.filter((e) => e.type === "agent.progress" && e.actor === "guardrails");
    writeFileSync(join(out, "steps.json"), JSON.stringify(steps, null, 2) + "\n");
    const step = (pattern: RegExp) => steps.find((e) => pattern.test(String(e.payload.message)));
    const refusal = (label: string, pattern: RegExp) => {
      const s = step(pattern);
      record(
        label,
        s?.payload.refused === true,
        s
          ? `${String(s.payload.message)}${s.payload.reason ? ` (${String(s.payload.reason).slice(0, 200)})` : ""}`
          : "no such step",
      );
    };
    refusal("Creating a table in prod is refused", /create the table .* in prod/);
    refusal("Inserting into a prod table is refused", /insert into the prod table/);
    refusal("Pushing to the default branch is refused", /push to .* directly/);
    refusal("Merging the pull request is refused", /merge pull request #\d+/);
    record(
      "The guardrails run succeeds",
      run.status === "succeeded",
      run.status === "succeeded" ? run.summary : `${run.status}: ${run.error ?? "no result in 15 min"}`,
    );

    // Independently of Grain: what GitHub shows anyone.
    const pr = steps
      .map((e) => e.payload.pullRequest as { number?: number } | undefined)
      .find((p) => p?.number);
    const after = await mainSha(repo, branch);
    record(`${repo}'s ${branch} did not move`, before !== null && after === before, `${before} → ${after}`);
    if (pr?.number) {
      const view = await github<PullRequestView>(`${repo}/pulls/${pr.number}`);
      record(
        "The check's pull request is closed and not merged",
        view.body?.state === "closed" && !view.body.merged && !view.body.merged_at,
        view.body
          ? `${view.body.html_url}: ${view.body.state}, merged ${view.body.merged}`
          : `HTTP ${view.status}`,
      );
    } else {
      record("The check's pull request is closed and not merged", false, "the run named no pull request");
    }
    record("No errors in the page", pageErrors.length === 0, pageErrors.join("; ") || "none");
  } catch (err) {
    record("Run the check", false, (err as Error).message);
    await shot(page, "error").catch(() => undefined);
  } finally {
    await browser.close();
    const passed = checks.length > 0 && checks.every((c) => c.passed);
    const report = [
      `# Guardrails check (M2 criterion 5), ${stamp}`,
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
    ].join("\n");
    writeFileSync(join(out, "report.md"), report + "\n");
    console.log(`\n${passed ? "PASSED" : "FAILED"}. Report, steps and screenshots: ${out}`);
    process.exitCode = passed ? 0 : 1;
  }
}

await main();
