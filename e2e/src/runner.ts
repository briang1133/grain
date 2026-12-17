// Agent runner end-to-end check (issue #24): proves on the real dev workspace that a person can
// start an agent from an issue, that it runs as a job under the app's service principal, and that
// its progress and result reach the issue and the audit log.
//
// It creates one issue, presses "Check the agent runner" on it, and waits for the smoke agent.
// The smoke agent creates the dev schema workspace.grain_dev_gr_<n> and fails if the app's identity
// can write to prod. It writes nothing to the analytics repo.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { readEnv } from "./env.ts";
import { printChanges } from "./progress.ts";

const env = readEnv();
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = join(env.resultsDir, `runner-${stamp}`);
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

async function main() {
  const browser = await chromium.launch({ headless: !env.headed });
  const context = await browser.newContext({ storageState: env.statePath });
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  try {
    await page.goto(env.appUrl);
    const me = await get<{ email: string }>(page, "/api/me").catch(() => {
      throw new Error("The app does not accept the saved session. Run `npm run e2e:login` again.");
    });

    await page.goto(url("/issues/new"));
    await page.waitForSelector("#issue-title");
    await page.fill("#issue-title", `E2E runner ${stamp}`);
    await page.click("button:has-text('Create issue')");
    await page.waitForURL(/\/issues\/GR-\d+$/);
    const key = page.url().split("/").at(-1)!;
    console.log(`  created ${key}`);

    // The runner is ready once the app has uploaded the worker and set up its job.
    const button = page.locator("button:has-text('Check the agent runner')");
    const runnerState = async () =>
      (await get<{ runner: { state: string; reason?: string } }>(page, `/api/issues/${key}/agents`)).runner;
    let runner = await runnerState();
    for (let i = 0; runner.state === "starting" && i < 40; i++) {
      await page.waitForTimeout(3000);
      runner = await runnerState();
    }
    record("Runner ready", runner.state === "ready", runner.reason ?? runner.state);
    if (runner.state !== "ready") return;

    await page.reload();
    await button.click();
    const started = Date.now();
    let run: Run | undefined;
    let sawActivity = "";
    const say = printChanges();
    while (Date.now() - started < 15 * 60_000) {
      run = (await get<{ runs: Run[] }>(page, `/api/issues/${key}/agents`)).runs[0];
      if (!sawActivity && run && !TERMINAL.has(run.status)) {
        const board = await get<{ issues: { key: string; agentActivity: string | null }[] }>(
          page,
          "/api/issues",
        );
        sawActivity = board.issues.find((i) => i.key === key)?.agentActivity ?? "";
        if (sawActivity) {
          await page.goto(env.appUrl);
          await page.waitForSelector(`text=${key}`);
          await shot(page, "board-agent-working");
          await page.goto(url(`/issues/${key}`));
        }
      }
      if (run && TERMINAL.has(run.status)) break;
      say(`  ${run?.status ?? "no run"}${run?.summary ? `: ${run.summary}` : ""}\n`);
      await page.waitForTimeout(5000);
    }
    await page.reload();
    await page.waitForSelector(".agent-run");
    await shot(page, "issue-agents-panel");
    if (!run) throw new Error("No run was recorded after pressing the button.");

    const took = run.finishedAt
      ? Math.round((Date.parse(run.finishedAt) - Date.parse(run.requestedAt)) / 1000)
      : null;
    record("Started by a person", run.requestedBy === me.email, `requested by ${run.requestedBy}`);
    record(
      "Board shows the agent at work",
      sawActivity !== "",
      sawActivity || "never seen while the run was active",
    );
    record(
      "Runs as a job and finishes",
      run.status === "succeeded",
      run.status === "succeeded"
        ? `${run.summary} (${took} s from the button)`
        : `${run.status}: ${run.error ?? "no result in 15 min"}`,
    );

    const { events } = await get<{ events: Event[] }>(page, `/api/issues/${key}/events`);
    const types = events.map((e) => e.type);
    const requested = events.find((e) => e.type === "agent.run_requested");
    const progress = events.filter((e) => e.type === "agent.progress" && e.actorType === "agent");
    const needed = ["agent.run_requested", "agent.run_queued", "agent.run_started", "agent.run_succeeded"];
    const missing = needed.filter((t) => !types.includes(t));
    record(
      "Audit log has the run",
      missing.length === 0 && requested?.actor === me.email && progress.length >= 3,
      missing.length > 0
        ? `missing ${missing.join(", ")}`
        : `requested by ${requested?.actor}; ${progress.length} progress steps by the ${progress[0]?.actor} agent`,
    );
    const asWho = progress.find((e) => typeof e.payload.principal === "string")?.payload.principal;
    record(
      "Runs as the app's service principal, not as you",
      typeof asWho === "string" && asWho !== me.email,
      `ran as ${String(asWho)}`,
    );

    await page.click("nav.tabs >> text=Activity");
    // Wait for the list itself: the header also contains the word "agent".
    await page.waitForSelector("ol.audit li.audit-agent");
    await shot(page, "activity");
    record("No errors in the page", pageErrors.length === 0, pageErrors.join("; ") || "none");
  } catch (err) {
    record("Run the check", false, (err as Error).message);
    await shot(page, "error").catch(() => undefined);
  } finally {
    await browser.close();
    const passed = checks.length > 0 && checks.every((c) => c.passed);
    const report = [
      `# Agent runner check, ${stamp}`,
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
    console.log(`\n${passed ? "PASSED" : "FAILED"}. Report and screenshots: ${out}`);
    process.exitCode = passed ? 0 : 1;
  }
}

await main();
