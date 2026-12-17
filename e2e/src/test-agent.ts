// Test agent end-to-end check (issue #30): on the real dev workspace, the test agent runs a built
// model's tests in the issue's dev schema and maps every test to a signed-off requirement.
//
// It needs an issue whose build has succeeded, named by GRAIN_E2E_ISSUE (for example the issue
// `npm run e2e:build` created). It presses "Run the tests" in the issue's Agents panel and checks the
// results through the app's API and the Tests panel. Then, to prove a failing test is reported, it
// adds one test that always finds two rows to the tests file on the issue's branch, runs the tests
// again, puts the file back as it was and runs the tests once more, so the issue is left with a
// test run that does not include the broken test. It writes only that file on the issue's branch; the agent
// itself reruns the issue's dev pipeline before each test run (decision 55).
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
const out = join(env.resultsDir, `test-agent-${stamp}`);
mkdirSync(out, { recursive: true });
const MODEL = "mart_payer_adjudication_monthly";
const TESTS_PATH = `tests/models/${MODEL}.sql`;
const BROKEN = "e2e__breaks_on_purpose";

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
interface Tests {
  run: {
    agentRunId: number;
    target: string;
    results: {
      name: string;
      requirementId: string;
      passed: boolean;
      failingRows: number | null;
      detail: string;
    }[];
  } | null;
  coverage: {
    total: number;
    passed: number;
    requirements: { id: string; tests: number; passing: number }[];
    uncovered: string[];
    unmapped: { name: string; requirementId: string }[];
    ok: boolean;
  } | null;
}

const url = (path: string) => `${env.appUrl}${path}`;
async function call<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(url(path), { method, data, failOnStatusCode: false });
  if (!res.ok()) throw new Error(`${method} ${path}: HTTP ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}

const runs = async (page: Page, key: string) =>
  (await call<{ runs: Run[] }>(page, "GET", `/api/issues/${key}/agents`)).runs;

/** Press "Run the tests" and wait for the run it starts to finish. */
async function runTests(page: Page, key: string): Promise<Run | undefined> {
  const before = (await runs(page, key)).find((r) => r.agent === "test")?.id ?? 0;
  await page.goto(url(`/issues/${key}`));
  await page.click("button:has-text('Run the tests')");
  const started = Date.now();
  let state: Run | undefined;
  const say = printChanges();
  while (Date.now() - started < 15 * 60_000) {
    state = (await runs(page, key)).find((r) => r.agent === "test" && r.id > before);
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

async function main() {
  const key = process.env.GRAIN_E2E_ISSUE?.trim().toUpperCase();
  if (!key || !/^GR-\d+$/.test(key)) {
    throw new Error(
      "Set GRAIN_E2E_ISSUE to an issue whose build succeeded, such as the one `npm run e2e:build` created (GR-<n>).",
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
    const build = (await runs(page, key)).find((r) => r.agent === "build");
    if (build?.status !== "succeeded") {
      throw new Error(
        `${key}'s latest build ${build ? `is ${build.status}` : "never ran"}. Run \`npm run e2e:build\` first.`,
      );
    }

    // The tests as the build agent wrote them.
    const first = await runTests(page, key);
    record(
      "The agent runs the tests",
      first?.status === "succeeded",
      first ? `${first.status}: ${first.status === "succeeded" ? first.summary : first.error}` : "no run",
    );
    if (first?.status !== "succeeded") return;
    const tests = await call<Tests>(page, "GET", `/api/issues/${key}/tests`);
    const results = tests.run?.results ?? [];
    record(
      "Every test is recorded, in the issue's dev schema",
      tests.run?.agentRunId === first.id &&
        results.length > 0 &&
        /\.grain_dev_gr_\d+$/.test(tests.run.target),
      `run ${tests.run?.agentRunId}: ${results.length} tests in ${tests.run?.target}`,
    );
    record(
      "Every test names a signed-off requirement, and every requirement has a test",
      Boolean(tests.coverage) &&
        tests.coverage!.uncovered.length === 0 &&
        tests.coverage!.unmapped.length === 0,
      (tests.coverage?.requirements ?? []).map((r) => `${r.id} ${r.passing}/${r.tests}`).join(", ") +
        (tests.coverage?.uncovered.length ? `; no test: ${tests.coverage.uncovered.join(", ")}` : "") +
        (tests.coverage?.unmapped.length
          ? `; unmapped: ${tests.coverage.unmapped.map((u) => `${u.name} (${u.requirementId || "none"})`).join(", ")}`
          : ""),
    );
    const failing = results.filter((r) => !r.passed);
    record(
      "Every test passes on the sample mart",
      failing.length === 0,
      failing.length === 0
        ? `${results.length} of ${results.length}`
        : failing.map((r) => `${r.name}: ${r.detail}`).join("; "),
    );
    await page.reload();
    const panel = page.locator(".tests-panel");
    await panel.waitFor({ timeout: 30_000 });
    const panelText = await panel.innerText();
    record(
      "The Tests panel shows the results by requirement",
      panelText.includes("Tests") && ["R1", "R2", "R3", "R4", "R5"].every((r) => panelText.includes(r)),
      panelText.split("\n").slice(0, 2).join(" "),
    );
    await page.screenshot({ path: join(out, "issue.png"), fullPage: true });

    // A test that always breaks, to prove a failure is reported with its rows.
    const gh = await github();
    const branch = issue.branch ?? `grain/${key.toLowerCase()}`;
    const original = await gh.read(issue.analyticsRepo, branch, TESTS_PATH);
    const broken = `${original.text.trimEnd()}\n\n-- test: ${BROKEN}\n-- requirement: R1\n-- checks: added by the e2e check to prove a failing test is reported; removed afterwards\nSELECT payer_organization_id, adjudication_month FROM ${MODEL} LIMIT 2;\n`;
    const brokenSha = await gh.write(
      issue.analyticsRepo,
      branch,
      TESTS_PATH,
      broken,
      original.sha,
      `E2E: a test that breaks on purpose (${key})`,
    );
    restore = async () => {
      await gh.write(
        issue.analyticsRepo,
        branch,
        TESTS_PATH,
        original.text,
        brokenSha,
        `E2E: put the tests back (${key})`,
      );
      console.log(`  put ${TESTS_PATH} back on ${branch}`);
    };
    const second = await runTests(page, key);
    const after = await call<Tests>(page, "GET", `/api/issues/${key}/tests`);
    const failed = (after.run?.results ?? []).filter((r) => !r.passed);
    const newly = failed.filter((r) => !failing.some((f) => f.name === r.name));
    record(
      "A failing test is the agent's finding: the run succeeds and its summary leads with the failures",
      // Compared with the first run, so tests that already failed there do not hide this one.
      second?.status === "succeeded" && second.summary.startsWith(`${failing.length + 1} of `),
      second ? `${second.status}: ${second.summary || second.error}` : "no run",
    );
    record(
      "The failing test is reported with its requirement and the rows that break it",
      failed.length === failing.length + 1 &&
        newly.length === 1 &&
        newly[0]!.name === BROKEN &&
        newly[0]!.requirementId === "R1" &&
        newly[0]!.failingRows === 2 &&
        newly[0]!.detail.includes("payer_organization_id="),
      newly.map((r) => `${r.name} (${r.requirementId}, ${r.failingRows} rows): ${r.detail}`).join("; ") ||
        "none failed",
    );
    await page.reload();
    await page.locator(".tests-panel").waitFor({ timeout: 30_000 });
    await page.screenshot({ path: join(out, "issue-failing.png"), fullPage: true });

    // Put the file back and run the tests once more, so the issue's latest test run is not the
    // broken one: Verify's later gates wait for passing tests (e2e:standards needs them).
    const putBack = restore;
    restore = null;
    await putBack();
    const third = await runTests(page, key);
    const last = await call<Tests>(page, "GET", `/api/issues/${key}/tests`);
    const stillFailing = (last.run?.results ?? []).filter((r) => !r.passed);
    record(
      "With the file put back, the tests run again and the broken test is gone",
      third?.status === "succeeded" &&
        !(last.run?.results ?? []).some((r) => r.name === BROKEN) &&
        stillFailing.length === failing.length,
      third ? `${third.status}: ${third.summary || third.error}` : "no run",
    );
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
        `# Test agent check, ${stamp}`,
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
    console.log(`\n${passed ? "PASSED" : "FAILED"}. Report and screenshots: ${out}`);
    process.exitCode = passed ? 0 : 1;
  }
}

await main();
