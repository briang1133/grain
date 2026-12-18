// Fix agent end-to-end check (issue #32, decision 62): on the real dev workspace, the fix agent applies
// the standards agent's open findings one at a time, each as one commit on the issue's branch, and
// the code still passes its tests and the gates after them.
//
// It needs an issue whose data diff has run, named by GRAIN_E2E_ISSUE (for example the one
// `npm run e2e:diff` created). If no check has left findings open, it checks the standards first.
// It presses "Fix the findings" and checks every finding was applied or skipped, and that each applied
// finding is one commit by "Grain fix agent" that changes only that finding's file, read from GitHub
// independently of the app. Then it runs the tests, compares with main and checks the standards
// again: the tests must pass on the fixed code and no fixed finding may come back.
//
// It leaves the fixes on the issue's branch: that is the agent's work, as a person would keep it.
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { chromium, type Page } from "playwright";
import { readEnv } from "./env.ts";
import { printChanges } from "./progress.ts";

const run = promisify(execFile);
const env = readEnv();
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = join(env.resultsDir, `fix-${stamp}`);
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
  summary: string;
  error: string | null;
}
interface Finding {
  id: number;
  path: string;
  line: number | null;
  rule: string;
  quote: string;
  handled: { outcome: "applied" | "skipped"; commitSha: string | null; detail: string } | null;
}
interface Standards {
  blocked: string | null;
  fixBlocked: string | null;
  run: { agentRunId: number; findings: Finding[] } | null;
}

const url = (path: string) => `${env.appUrl}${path}`;
async function call<T>(page: Page, method: string, path: string): Promise<T> {
  const res = await page.request.fetch(url(path), { method, failOnStatusCode: false });
  if (!res.ok()) throw new Error(`${method} ${path}: HTTP ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}
const runs = async (page: Page, key: string) =>
  (await call<{ runs: Run[] }>(page, "GET", `/api/issues/${key}/agents`)).runs;
const standards = (page: Page, key: string) => call<Standards>(page, "GET", `/api/issues/${key}/standards`);

/** Press an agent's button in the Agents panel and wait for the run it starts to finish. */
async function press(page: Page, key: string, agent: string, button: string): Promise<Run | undefined> {
  const before = (await runs(page, key)).find((r) => r.agent === agent)?.id ?? 0;
  await page.goto(url(`/issues/${key}`));
  const pressable = page.locator(`button:has-text('${button}'):not([disabled])`);
  await pressable.waitFor({ timeout: 60_000 });
  await pressable.click();
  const started = Date.now();
  let state: Run | undefined;
  const say = printChanges();
  while (Date.now() - started < 25 * 60_000) {
    state = (await runs(page, key)).find((r) => r.agent === agent && r.id > before);
    if (state && ["succeeded", "failed", "cancelled"].includes(state.status)) break;
    say(`  ${agent}: ${state?.status ?? "no run yet"}${state?.summary ? `: ${state.summary}` : ""}\n`);
    await page.waitForTimeout(5_000);
  }
  return state;
}
const outcome = (r: Run | undefined) =>
  r ? `${r.status}: ${r.status === "succeeded" ? r.summary : r.error}` : "no run";

async function github() {
  let token = process.env.GITHUB_TOKEN?.trim();
  if (!token) token = (await run("gh", ["auth", "token"]).catch(() => ({ stdout: "" }))).stdout.trim();
  if (!token)
    throw new Error("Set GITHUB_TOKEN or sign in with `gh auth login` to read the fix agent's commits.");
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" };
  return async (repo: string, sha: string) => {
    const res = await fetch(`https://api.github.com/repos/${repo}/commits/${sha}`, { headers });
    if (!res.ok) throw new Error(`Commit ${sha} is not in ${repo}: HTTP ${res.status}`);
    return (await res.json()) as { commit: { author: { name: string } }; files: { filename: string }[] };
  };
}

async function main() {
  const key = process.env.GRAIN_E2E_ISSUE?.trim().toUpperCase();
  if (!key || !/^GR-\d+$/.test(key)) {
    throw new Error(
      "Set GRAIN_E2E_ISSUE to an issue whose data diff has run, such as the one `npm run e2e:diff` created (GR-<n>).",
    );
  }
  const browser = await chromium.launch({ headless: !env.headed });
  const page = await (await browser.newContext({ storageState: env.statePath })).newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  try {
    await page.goto(env.appUrl);
    await call(page, "GET", "/api/me").catch(() => {
      throw new Error("The app does not accept the saved session. Run `npm run e2e:login` again.");
    });
    const issue = await call<{ analyticsRepo: string }>(page, "GET", `/api/issues/${key}`);
    const commit = await github();

    let view = await standards(page, key);
    if (view.fixBlocked) {
      if (view.blocked) throw new Error(`${key} has nothing to fix and cannot be checked: ${view.blocked}`);
      const check = await press(page, key, "standards", "Check the standards");
      record(
        "The standards are checked first, as nothing was open",
        check?.status === "succeeded",
        outcome(check),
      );
      view = await standards(page, key);
    }
    if (view.fixBlocked) {
      record("A check left findings open", false, view.fixBlocked);
      return;
    }
    const open = (view.run?.findings ?? []).filter((f) => !f.handled);
    console.log(`  ${open.length} open: ${open.map((f) => `${f.path}:${f.line} ${f.rule}`).join(", ")}`);

    const fix = await press(page, key, "fix", "Fix the findings");
    record("The fix agent runs", fix?.status === "succeeded", outcome(fix));
    if (fix?.status !== "succeeded") return;
    view = await standards(page, key);
    writeFileSync(join(out, "fixed.json"), JSON.stringify(view.run, null, 2));
    const handled = new Map((view.run?.findings ?? []).map((f) => [f.id, f]));
    const left = open.filter((f) => !handled.get(f.id)?.handled);
    record(
      "Every open finding is applied or skipped",
      left.length === 0,
      left.map((f) => `${f.path}:${f.line} ${f.rule}`).join(", ") || `${open.length} of ${open.length}`,
    );
    const applied = open.map((f) => handled.get(f.id)!).filter((f) => f.handled?.outcome === "applied");
    const skipped = open.map((f) => handled.get(f.id)!).filter((f) => f.handled?.outcome === "skipped");
    const bad: string[] = [];
    for (const f of applied) {
      const c = await commit(issue.analyticsRepo, f.handled!.commitSha!);
      const files = c.files.map((x) => x.filename);
      if (c.commit.author.name !== "Grain fix agent")
        bad.push(`${f.handled!.commitSha}: by ${c.commit.author.name}`);
      if (files.length !== 1 || files[0] !== f.path)
        bad.push(`${f.handled!.commitSha}: changes ${files.join(", ")}`);
    }
    record(
      "Each applied finding is one commit by Grain fix agent that changes only its file",
      applied.length > 0 && bad.length === 0,
      bad.join("; ") ||
        `${applied.length} applied, ${skipped.length} skipped${skipped.length ? `: ${skipped.map((f) => f.handled!.detail).join(" ")}` : ""}`,
    );
    const diffView = await call<{ blocked: string | null }>(page, "GET", `/api/issues/${key}/diff`);
    record(
      "The gates after the tests wait for the tests to run on the fixed code",
      (diffView.blocked ?? "").startsWith("Run the tests again: the fix agent changed the code"),
      diffView.blocked ?? "not blocked",
    );
    await page.reload();
    const panel = await page.locator(".standards-panel").innerText();
    record(
      "The Standards panel shows the fixes",
      panel.includes("Fixed in"),
      panel.split("\n").slice(0, 2).join(" "),
    );
    await page.screenshot({ path: join(out, "fixed.png"), fullPage: true });

    // The fixed code still passes its tests and the gates after them.
    const tests = await press(page, key, "test", "Run the tests");
    const after = await call<{ blocked: string | null }>(page, "GET", `/api/issues/${key}/diff`);
    record(
      "The tests pass on the fixed code",
      tests?.status === "succeeded" && after.blocked === null,
      `${outcome(tests)}${after.blocked ? ` (${after.blocked})` : ""}`,
    );
    if (after.blocked) return;
    const diff = await press(page, key, "data-diff", "Compare with main");
    record("The data diff runs on the fixed code", diff?.status === "succeeded", outcome(diff));
    if (diff?.status !== "succeeded") return;
    const again = await press(page, key, "standards", "Check the standards");
    const recheck = await standards(page, key);
    writeFileSync(join(out, "rechecked.json"), JSON.stringify(recheck.run, null, 2));
    const back = (recheck.run?.findings ?? []).filter((f) =>
      applied.some((a) => a.path === f.path && a.rule === f.rule && a.quote === f.quote),
    );
    record(
      "Checked again, no fixed finding comes back",
      again?.status === "succeeded" && back.length === 0,
      back.map((f) => `${f.path}:${f.line} ${f.rule} "${f.quote}"`).join("; ") ||
        `${recheck.run?.findings.length ?? 0} findings now, against ${open.length} before`,
    );
    await page.reload();
    await page.screenshot({ path: join(out, "rechecked.png"), fullPage: true });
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
        `# Fix agent check, ${stamp}`,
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
      ].join("\n"),
    );
    console.log(`\n${passed ? "PASSED" : "FAILED"}. Report, findings and screenshots: ${out}`);
    process.exitCode = passed ? 0 : 1;
  }
}

await main();
