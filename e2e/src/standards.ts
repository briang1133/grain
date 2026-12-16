// Standards agent end-to-end check (issue #32): on the real dev workspace, the standards agent checks
// a built model's files against the team's skills and records findings that hold up.
//
// It needs an issue whose data diff has run, named by GRAIN_E2E_ISSUE (for example the issue
// `npm run e2e:diff` or `npm run e2e:evidence` created): Verify's gates run in order, and standards
// come after the data diff. It presses "Check the standards" in the issue's Agents panel and checks
// every finding against the files on the issue's branch and the skills on the analytics repo's main
// branch, independently of the app. Then, to prove a departure is found, it adds one test written in
// lower case to the tests file on the issue's branch, checks again, expects a `keywords-upper`
// finding on that line, and puts the file back as it was. It writes only that file on the branch.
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
const out = join(env.resultsDir, `standards-${stamp}`);
mkdirSync(out, { recursive: true });
const SKILL = ".grain/skills/sql-style/SKILL.md";
const PLANTED_RULE = "sql-style/keywords-upper";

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
  path: string;
  line: number | null;
  rule: string;
  quote: string;
  message: string;
  fix: string;
}
interface Standards {
  blocked: string | null;
  run: { agentRunId: number; findings: Finding[] } | null;
}

const url = (path: string) => `${env.appUrl}${path}`;
async function call<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(url(path), { method, data, failOnStatusCode: false });
  if (!res.ok()) throw new Error(`${method} ${path}: HTTP ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}

const runs = async (page: Page, key: string) =>
  (await call<{ runs: Run[] }>(page, "GET", `/api/issues/${key}/agents`)).runs;

/** Press "Check the standards" and wait for the run it starts to finish. */
async function checkStandards(page: Page, key: string): Promise<Run | undefined> {
  const before = (await runs(page, key)).find((r) => r.agent === "standards")?.id ?? 0;
  await page.goto(url(`/issues/${key}`));
  const pressable = page.locator("button:has-text('Check the standards'):not([disabled])");
  await pressable.waitFor({ timeout: 60_000 });
  await pressable.click();
  const started = Date.now();
  let state: Run | undefined;
  const say = printChanges();
  while (Date.now() - started < 15 * 60_000) {
    state = (await runs(page, key)).find((r) => r.agent === "standards" && r.id > before);
    if (state && ["succeeded", "failed", "cancelled"].includes(state.status)) break;
    say(`  ${state?.status ?? "no run yet"}${state?.summary ? `: ${state.summary}` : ""}\n`);
    await page.waitForTimeout(5_000);
  }
  return state;
}

async function github() {
  let token = process.env.GITHUB_TOKEN?.trim();
  if (!token) token = (await run("gh", ["auth", "token"]).catch(() => ({ stdout: "" }))).stdout.trim();
  if (!token) throw new Error("Set GITHUB_TOKEN or sign in with `gh auth login` to change the tests file.");
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" };
  return {
    async read(repo: string, branch: string, path: string) {
      const res = await fetch(
        `https://api.github.com/repos/${repo}/contents/${path}?ref=${encodeURIComponent(branch)}`,
        { headers },
      );
      if (!res.ok) throw new Error(`${path} is not on ${branch}: HTTP ${res.status}`);
      const body = (await res.json()) as { content: string; sha: string };
      return { text: Buffer.from(body.content, "base64").toString("utf8"), sha: body.sha };
    },
    async write(repo: string, branch: string, path: string, text: string, sha: string, message: string) {
      const res = await fetch(`https://api.github.com/repos/${repo}/contents/${path}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ message, content: Buffer.from(text).toString("base64"), sha, branch }),
      });
      if (!res.ok)
        throw new Error(`Writing ${path} on ${branch} failed: HTTP ${res.status} ${await res.text()}`);
      return ((await res.json()) as { content: { sha: string } }).content.sha;
    },
  };
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Why a finding does not hold up against the files and the rules, or null when it does. */
function problem(f: Finding, files: Map<string, string>, rules: Set<string>): string | null {
  const text = files.get(f.path);
  if (text === undefined) return `${f.path} is not one of the model's files`;
  if (!rules.has(f.rule)) return `${f.rule} is not a rule in ${SKILL} on main`;
  const line = f.line === null ? undefined : text.split("\n")[f.line - 1];
  if (line === undefined) return `${f.path} has no line ${f.line}`;
  if (!squash(line).includes(squash(f.quote))) return `"${f.quote}" is not on ${f.path}:${f.line}`;
  return null;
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
  let restore: (() => Promise<void>) | null = null;
  try {
    await page.goto(env.appUrl);
    await call(page, "GET", "/api/me").catch(() => {
      throw new Error("The app does not accept the saved session. Run `npm run e2e:login` again.");
    });
    const issue = await call<{ key: string; analyticsRepo: string; branch: string | null }>(
      page,
      "GET",
      `/api/issues/${key}`,
    );
    const ready = await call<Standards>(page, "GET", `/api/issues/${key}/standards`);
    if (ready.blocked) throw new Error(`${key} is not ready for the standards check: ${ready.blocked}`);
    const diff = await call<{ run: { results: { asset: { name: string; path: string } }[] } | null }>(
      page,
      "GET",
      `/api/issues/${key}/diff`,
    );
    const models = (diff.run?.results ?? []).map((r) => r.asset);
    if (models.length === 0) throw new Error(`${key}'s data diff compared no models.`);

    const gh = await github();
    const branch = issue.branch ?? `grain/${key.toLowerCase()}`;
    const skill = await gh.read(issue.analyticsRepo, "main", SKILL).catch(() => {
      throw new Error(`${SKILL} is not on ${issue.analyticsRepo}'s main branch. Merge it first.`);
    });
    const rules = new Set(
      [...skill.text.matchAll(/^##\s+([a-z0-9][a-z0-9-]*):/gm)].map((m) => `sql-style/${m[1]}`),
    );
    const readFiles = async () => {
      const files = new Map<string, string>();
      for (const m of models) {
        const tests = `tests/models/${m.name}.sql`;
        files.set(m.path, (await gh.read(issue.analyticsRepo, branch, m.path)).text);
        const t = await gh.read(issue.analyticsRepo, branch, tests).catch(() => null);
        if (t) files.set(tests, t.text);
      }
      return files;
    };
    console.log(`  ${key}: ${models.map((m) => m.name).join(", ")}; ${rules.size} rules in ${SKILL}`);

    // The files as the build agent wrote them.
    const first = await checkStandards(page, key);
    record(
      "The agent checks the standards",
      first?.status === "succeeded",
      first ? `${first.status}: ${first.status === "succeeded" ? first.summary : first.error}` : "no run",
    );
    if (first?.status !== "succeeded") return;
    const found = await call<Standards>(page, "GET", `/api/issues/${key}/standards`);
    writeFileSync(join(out, "findings.json"), JSON.stringify(found.run, null, 2));
    const files = await readFiles();
    const bad = (found.run?.findings ?? []).flatMap((f) => {
      const p = problem(f, files, rules);
      return p ? [`${f.path}:${f.line} ${f.rule}: ${p}`] : [];
    });
    record(
      "Its findings are recorded for that run",
      found.run?.agentRunId === first.id,
      `run ${found.run?.agentRunId}: ${found.run?.findings.length ?? 0} findings`,
    );
    record(
      "Every finding cites a rule on main and quotes its line on the branch",
      bad.length === 0,
      bad.join("; ") || `${found.run?.findings.length ?? 0} of ${found.run?.findings.length ?? 0} hold up`,
    );
    await page.reload();
    const panel = page.locator(".standards-panel");
    await panel.waitFor({ timeout: 30_000 });
    const panelText = await panel.innerText();
    record(
      "The Standards panel shows the result",
      panelText.includes("Standards") &&
        (found.run?.findings.length
          ? panelText.includes(found.run.findings[0]!.rule)
          : panelText.includes("Meets every rule")),
      panelText.split("\n").slice(0, 2).join(" "),
    );
    await page.screenshot({ path: join(out, "issue.png"), fullPage: true });

    // A test written in lower case, to prove a departure is found on its line.
    const model = models[0]!.name;
    const testsPath = `tests/models/${model}.sql`;
    const original = await gh.read(issue.analyticsRepo, branch, testsPath);
    const planted = `select * from ${model} where 1 = 0;`;
    const changed = `${original.text.trimEnd()}\n\n-- test: e2e__lower_case_on_purpose\n-- requirement: R1\n-- checks: added by the e2e check to prove a departure from the standards is found; removed afterwards\n${planted}\n`;
    const plantedLine = changed.split("\n").indexOf(planted) + 1;
    const changedSha = await gh.write(
      issue.analyticsRepo,
      branch,
      testsPath,
      changed,
      original.sha,
      `E2E: a test in lower case on purpose (${key})`,
    );
    restore = async () => {
      await gh.write(
        issue.analyticsRepo,
        branch,
        testsPath,
        original.text,
        changedSha,
        `E2E: put the tests back (${key})`,
      );
      console.log(`  put ${testsPath} back on ${branch}`);
    };
    const second = await checkStandards(page, key);
    record(
      "A finding is the agent's result: the run succeeds and its summary leads with the findings",
      second?.status === "succeeded" && /^\d+ findings? against /.test(second.summary),
      second ? `${second.status}: ${second.summary || second.error}` : "no run",
    );
    const after = await call<Standards>(page, "GET", `/api/issues/${key}/standards`);
    writeFileSync(join(out, "findings-planted.json"), JSON.stringify(after.run, null, 2));
    const hit = after.run?.findings.find(
      (f) => f.path === testsPath && f.line === plantedLine && f.rule === PLANTED_RULE,
    );
    record(
      `The lower-case test is found on its line, against ${PLANTED_RULE}`,
      Boolean(hit),
      hit
        ? `${hit.path}:${hit.line}: ${hit.message}`
        : `nothing on ${testsPath}:${plantedLine}; found ${(after.run?.findings ?? []).map((f) => `${f.path}:${f.line} ${f.rule}`).join(", ") || "nothing"}`,
    );
    await page.reload();
    await page.locator(".standards-panel").waitFor({ timeout: 30_000 });
    await page.screenshot({ path: join(out, "issue-planted.png"), fullPage: true });
    record("No errors in the page", pageErrors.length === 0, pageErrors.join("; ") || "none");
  } catch (err) {
    record("Run the check", false, (err as Error).message);
    await page.screenshot({ path: join(out, "error.png"), fullPage: true }).catch(() => undefined);
  } finally {
    if (restore)
      await restore().catch((err: unknown) =>
        record("Put the tests file back", false, (err as Error).message),
      );
    await browser.close();
    const passed = checks.length > 0 && checks.every((c) => c.passed);
    writeFileSync(
      join(out, "report.md"),
      [
        `# Standards check, ${stamp}`,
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
        "The findings are in findings.json and findings-planted.json next to this report.",
        "",
      ].join("\n"),
    );
    console.log(`\n${passed ? "PASSED" : "FAILED"}. Report, findings and screenshots: ${out}`);
    process.exitCode = passed ? 0 : 1;
  }
}

await main();
