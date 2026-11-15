// M1 end-to-end test (CLAUDE.md: one per milestone, against a real dev workspace).
//
// Drives the deployed app through the M1 acceptance criteria in a real browser, signed in as you,
// once in light mode and once in dark:
//   1. Create an issue, write a PRD with three requirements, sign it off, write a TRD that covers
//      them, and see all three as covered.
//   2. Editing a signed-off requirement marks its TRD coverage stale and clears design approval.
//   3. Every committed document is in the analytics repo on the issue's branch, with you as author.
//   4. Restarting the app loses no drafts.
//   5. All of the above works in light and dark mode.
// It also checks that "Revise with agent" reaches the model from the deployed app.
//
// It writes to the real analytics repo: each run makes two issues and their grain/gr-<n> branches.
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { chromium, type Page } from "playwright";
import { readEnv } from "./env.ts";

const run = promisify(execFile);
const env = readEnv();
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = join(env.resultsDir, `m1-${stamp}`);
mkdirSync(out, { recursive: true });

type Theme = "light" | "dark";
interface Check {
  criterion: string;
  passed: boolean;
  detail: string;
}
const checks: Check[] = [];
const record = (criterion: string, passed: boolean, detail: string) => {
  checks.push({ criterion, passed, detail });
  console.log(`${passed ? "PASS" : "FAIL"}  ${criterion}: ${detail}`);
};

const url = (path: string) => `${env.appUrl}${path}`;
const api = async <T>(
  page: Page,
  method: "GET" | "PUT" | "POST",
  path: string,
  data?: unknown,
): Promise<T> => {
  const res = await page.request.fetch(url(path), { method, data, failOnStatusCode: false });
  if (!res.ok()) throw new Error(`${method} ${path}: HTTP ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
};
/**
 * Make sure the app knows who we are. After the app restarts, or when its session cookie expires,
 * its API answers 401; loading a page usually signs back in silently through the workspace.
 */
async function ensureSignedIn(page: Page): Promise<void> {
  const me = () => page.request.get(url("/api/me"), { failOnStatusCode: false }).catch(() => null);
  if ((await me())?.ok()) return;
  await page.goto(env.appUrl);
  await page.waitForLoadState("networkidle").catch(() => undefined);
  if ((await me())?.ok()) return;
  throw new Error(
    "The app no longer accepts the saved session. Run `npm run e2e:login` again, then re-run the test.",
  );
}

const draftSaved = (page: Page) => page.waitForSelector("text=/Draft saved/", { timeout: 15_000 });
const tab = async (page: Page, name: string) => {
  await page.click(`nav.tabs >> text=${name}`);
  await page.waitForURL(name === "Issue" ? /\/issues\/GR-\d+$/ : new RegExp(`/${name.toLowerCase()}$`));
};
const shot = (page: Page, name: string) =>
  page.screenshot({ path: join(out, `${name}.png`), fullPage: true });

interface Gate {
  gate: string;
  state: string;
}
interface Cov {
  id: string;
  state: string;
}

/** Criteria 1 and 2 through the UI, in one theme. Returns the issue key and the draft-only text. */
async function lifecycle(page: Page, theme: Theme): Promise<{ key: string; draftText: string }> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await api(page, "PUT", "/api/me/theme", { theme });

  await page.goto(url("/issues/new"));
  await page.waitForSelector("#issue-title");
  // The page first paints with the theme this browser last saw, then switches to the saved choice
  // once /api/me answers (decision 30). Wait for the switch.
  try {
    await page.waitForFunction((t) => document.documentElement.dataset.theme === t, theme, {
      timeout: 10_000,
    });
  } catch {
    const applied = await page.evaluate(() => document.documentElement.dataset.theme);
    throw new Error(`the page stayed in ${applied} mode for 10 s after choosing ${theme}`);
  }
  await page.fill("#issue-title", `E2E M1 ${theme} ${stamp}`);
  await page.click("button:has-text('Create issue')");
  await page.waitForURL(/\/issues\/GR-\d+$/);
  const key = page.url().split("/").at(-1)!;
  console.log(`  ${theme}: created ${key}`);
  await page.click("text=Move to Requirements");
  await page.waitForSelector("li[aria-current=step]:has-text('Requirements')");

  // PRD with three requirements, committed and signed off.
  await tab(page, "PRD");
  await page.waitForSelector("#field-businessCase");
  const prose: [string, string][] = [
    ["businessCase", "Finance cannot compare how quickly payers pay. (End-to-end test data.)"],
    ["users", "Finance lead: which payers to escalate."],
    ["metric", "Days to payment: calendar days from claim accepted to payment posted."],
    ["outOfScope", "Denied claims."],
    ["questions", "Median, not average."],
  ];
  for (const [k, v] of prose) await page.fill(`#field-${k}`, v);
  const requirements = [
    ["One row per payer, plan and month", "no duplicate payer, plan and month combinations"],
    ["Voided and reversed claims are excluded", "paid claim count matches the fact table"],
    ["Median and 90th percentile days to payment", "Finance spot-checks three payers"],
  ];
  for (const [i, [text, acceptance]] of requirements.entries()) {
    await page.click("text=Add requirement");
    await page.fill(`#req-R${i + 1}-text`, text!);
    await page.fill(`#req-R${i + 1}-acceptance`, acceptance!);
  }
  await draftSaved(page);

  if (theme === "light") {
    // Not an M1 criterion, but proves the deployed app reaches the model as its service principal.
    try {
      await page.locator("#sec-businessCase").locator("xpath=..").getByText("Revise with agent").click();
      await page.fill("#revise-businessCase", "Say it in one short sentence.");
      await page
        .locator("#sec-businessCase")
        .locator("xpath=..")
        .locator("button:has-text('Revise')")
        .click();
      await page.waitForSelector("text=Revised by the agent", { timeout: 90_000 });
      record(
        "Revise with agent (not a criterion)",
        true,
        "the deployed app revised a section with the model",
      );
      await draftSaved(page);
    } catch (err) {
      record(
        "Revise with agent (not a criterion)",
        false,
        `no revision: ${(err as Error).message.split("\n")[0]}`,
      );
    }
  }

  await page.click("button:has-text('Commit changes')");
  await page.waitForSelector("text=/Last committed to grain/", { timeout: 60_000 });
  await page.click(".gates button:has-text('Sign off PRD')");
  await page.fill("#gate-prd_signoff-reason", "Signed off by the M1 end-to-end test");
  await page.click(".gate-form button:has-text('Sign off PRD')");
  await page.waitForSelector(".gates .gate-state.given");

  await tab(page, "Issue");
  await page.click("text=Move to Tech design");
  await page.waitForSelector("li[aria-current=step]:has-text('Tech design')");

  // TRD that covers all three, committed and approved.
  await tab(page, "TRD");
  await page.waitForSelector("#field-summary");
  await page.click("text=Carry from the PRD");
  const trd: [string, string][] = [
    ["summary", "A monthly mart of how long each payer takes to pay."],
    [
      "changes",
      "- new `pipelines/mart/payer_payment_timeliness.sql`: one row per payer, plan and month [R1, R3]\n- changed fact: excludes voided and reversed claims [R2]",
    ],
    [
      "verification",
      "- unique test on the mart key [R1]\n- reconciliation of paid claim counts [R2]\n- spot check with Finance [R3]",
    ],
    ["maintenance", "Data team owns it; freshness check daily."],
    ["decisions", "None."],
    ["tasks", "1. Extend the fact\n2. Build the mart"],
  ];
  for (const [k, v] of trd) await page.fill(`#field-${k}`, v);
  await draftSaved(page);
  await page.waitForFunction(() => document.querySelectorAll(".coverage-covered").length === 3, null, {
    timeout: 15_000,
  });
  const covered = (await api<{ requirements: Cov[] }>(page, "GET", `/api/issues/${key}/coverage`))
    .requirements;
  record(
    `1. Covered (${theme})`,
    covered.length === 3 && covered.every((r) => r.state === "covered"),
    `${key}: ${covered.map((r) => `${r.id} ${r.state}`).join(", ")}`,
  );
  await shot(page, `${theme}-trd-covered`);

  await page.click("button:has-text('Commit changes')");
  await page.waitForSelector("text=/Last committed to grain/", { timeout: 60_000 });
  await page.click(".gates button:has-text('Approve design')");
  await page.click(".gate-form button:has-text('Approve design')");
  await page.waitForSelector(".gates .gate-state.given");
  await tab(page, "Issue");
  await page.click("text=Move to Build");
  await page.waitForSelector("li[aria-current=step]:has-text('Build')");
  await shot(page, `${theme}-issue-build`);

  // Criterion 2: change a signed-off requirement.
  await tab(page, "PRD");
  await page.waitForSelector("#req-R2-acceptance");
  await page.fill("#req-R2-acceptance", "paid claim count matches the fact table after the same exclusions");
  await page.waitForSelector(".needs-person", { timeout: 15_000 });
  await page.waitForSelector(".coverage-stale");
  const gates = (await api<{ gates: Gate[] }>(page, "GET", `/api/issues/${key}/gates`)).gates;
  const after = (await api<{ requirements: Cov[] }>(page, "GET", `/api/issues/${key}/coverage`)).requirements;
  const design = gates.find((g) => g.gate === "approve_design")?.state;
  const r2 = after.find((r) => r.id === "R2")?.state;
  record(
    `2. Stale and design approval cleared (${theme})`,
    design === "cleared" && r2 === "stale" && after.filter((r) => r.state === "covered").length === 2,
    `R2 ${r2}, design approval ${design}`,
  );
  await shot(page, `${theme}-prd-stale`);

  // Leave a change that is saved as a draft only, for criterion 4.
  const draftText = `Median, not average. ${DRAFT_MARKER} (${theme} ${stamp}).`;
  await page.fill("#field-questions", draftText);
  await draftSaved(page);

  await tab(page, "Activity");
  await page.waitForSelector(".audit li");
  await shot(page, `${theme}-activity`);
  await page.goto(url("/"));
  await page.waitForSelector(".board");
  await shot(page, `${theme}-board`);

  record(`5. No page errors (${theme})`, errors.length === 0, errors.length ? errors.join(" | ") : "none");
  return { key, draftText };
}

/** Criterion 3: both documents are on the issue's branch, committed with the engineer as author. */
async function checkGit(repo: string, key: string, email: string) {
  let token = process.env.GITHUB_TOKEN?.trim();
  if (!token) {
    try {
      token = (await run("gh", ["auth", "token"])).stdout.trim();
    } catch {
      record(
        `3. In Git (${key})`,
        false,
        "not checked: set GITHUB_TOKEN or sign in with `gh auth login` (read access to the analytics repo)",
      );
      return;
    }
  }
  const branch = `grain/${key.toLowerCase()}`;
  const found: string[] = [];
  let ok = true;
  for (const doc of ["prd", "trd"]) {
    const path = `specs/${key}/${doc}.md`;
    const res = await fetch(
      `https://api.github.com/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&path=${encodeURIComponent(path)}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2026-03-10",
        },
      },
    );
    const commits = res.ok
      ? ((await res.json()) as { sha: string; commit: { author: { email: string } } }[])
      : [];
    const mine = commits.filter((c) => c.commit.author.email.toLowerCase() === email.toLowerCase());
    ok &&= mine.length > 0;
    found.push(
      `${path}: ${res.ok ? `${commits.length} commit(s), ${mine.length} by ${email}` : `HTTP ${res.status}`}`,
    );
  }
  record(`3. In Git (${key})`, ok, `${repo}@${branch}: ${found.join("; ")}`);
}

const cliProfile = () => (env.profile ? ["--profile", env.profile] : []);

/** The Databricks CLI must be signed in to restart the app; find out before creating anything. */
async function checkCli(): Promise<void> {
  if (env.skipRestart) return;
  try {
    await run("databricks", ["current-user", "me", ...cliProfile()], { timeout: 60_000 });
  } catch {
    let profiles = "";
    try {
      profiles = (await run("databricks", ["auth", "profiles"], { timeout: 60_000 })).stdout.trim();
    } catch {
      // The CLI may not be installed at all.
    }
    throw new Error(
      [
        `The Databricks CLI is not signed in${env.profile ? ` with profile "${env.profile}"` : " with a default profile"}, so the test could not restart the app.`,
        profiles
          ? `Profiles it knows:\n${profiles}\nSet DATABRICKS_CONFIG_PROFILE to the one for this workspace.`
          : "Sign in with: databricks auth login --host <your workspace URL>",
      ].join("\n"),
    );
  }
}

/** Criterion 4: restart the app and find the drafts as they were. */
async function checkRestart(page: Page, drafts: { key: string; draftText: string }[]) {
  if (env.skipRestart) {
    record("4. Drafts survive a restart", false, "not checked: GRAIN_E2E_SKIP_RESTART=1");
    return;
  }
  console.log(`  restarting ${env.appName} with the Databricks CLI (stop, then start; a few minutes)…`);
  try {
    await run("databricks", ["apps", "stop", env.appName, ...cliProfile()], { timeout: 25 * 60_000 });
    await run("databricks", ["apps", "start", env.appName, ...cliProfile()], { timeout: 25 * 60_000 });
  } catch (err) {
    record("4. Drafts survive a restart", false, `the restart failed: ${(err as Error).message}`);
    return;
  }
  const deadline = Date.now() + 10 * 60_000;
  for (;;) {
    let res = await page.request.get(url("/api/hello"), { failOnStatusCode: false }).catch(() => null);
    if (res?.status() === 401) {
      try {
        await ensureSignedIn(page);
      } catch (err) {
        record("4. Drafts survive a restart", false, `after the restart: ${(err as Error).message}`);
        return;
      }
      res = await page.request.get(url("/api/hello"), { failOnStatusCode: false }).catch(() => null);
    }
    if (res?.ok() && ((await res.json()) as { database?: { state?: string } }).database?.state === "ready")
      break;
    if (Date.now() > deadline) {
      record("4. Drafts survive a restart", false, "the app did not come back within 10 minutes of starting");
      return;
    }
    await page.waitForTimeout(5000);
  }
  for (const { key, draftText } of drafts) {
    await page.goto(url(`/issues/${key}/prd`));
    await page.waitForSelector("#field-questions");
    const value = await page.inputValue("#field-questions");
    record(
      `4. Draft kept across the restart (${key})`,
      value === draftText,
      value === draftText ? "the unsaved-to-Git draft is intact" : `found "${value}"`,
    );
  }
}

/** The marker every run leaves in a PRD draft for criterion 4. */
const DRAFT_MARKER = "Draft only, kept across a restart";

/**
 * Restart-only: re-check criterion 4 on issues an earlier run left behind, without making new
 * issues and branches. `npm run e2e:m1 -- --restart-only GR-4 GR-5`
 */
async function restartOnly(page: Page, keys: string[]) {
  const drafts: { key: string; draftText: string }[] = [];
  for (const key of keys) {
    if (!/^GR-\d+$/.test(key)) throw new Error(`"${key}" is not an issue key such as GR-4.`);
    await page.goto(url(`/issues/${key}/prd`));
    await page.waitForSelector("#field-questions");
    const draftText = await page.inputValue("#field-questions");
    if (!draftText.includes(DRAFT_MARKER)) {
      throw new Error(
        `${key} has no draft left by the test (its Questions settled section has no "${DRAFT_MARKER}").`,
      );
    }
    drafts.push({ key, draftText });
  }
  await checkRestart(page, drafts);
}

async function main() {
  const browser = await chromium.launch({ headless: !env.headed });
  const context = await browser.newContext({
    storageState: env.statePath,
    viewport: { width: 1280, height: 900 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  let originalTheme: string | null = null;
  try {
    await ensureSignedIn(page);
    const me = await api<{ email: string; theme: string }>(page, "GET", "/api/me");
    originalTheme = me.theme;
    const config = await api<{ state: string; repo?: string }>(page, "GET", "/api/config");
    if (config.state !== "valid" || !config.repo)
      throw new Error(`Setup is not complete (config ${config.state}); see the Setup page.`);
    console.log(`Signed in as ${me.email}; analytics repo ${config.repo}; results in ${out}`);

    await checkCli();
    const only = process.argv.indexOf("--restart-only");
    if (only >= 0) {
      await restartOnly(page, process.argv.slice(only + 1));
      return;
    }

    const drafts = [];
    for (const theme of ["light", "dark"] as Theme[]) drafts.push(await lifecycle(page, theme));
    for (const { key } of drafts) await checkGit(config.repo, key, me.email);
    await checkRestart(page, drafts);
    const flows = checks.filter((c) => /^[12]\./.test(c.criterion));
    record(
      "5. Light and dark",
      flows.length === 4 && flows.every((c) => c.passed),
      "criteria 1 and 2 ran in both modes",
    );
  } catch (err) {
    record("Run", false, (err as Error).message);
    await shot(page, "failure").catch(() => undefined);
  } finally {
    if (originalTheme)
      await api(page, "PUT", "/api/me/theme", { theme: originalTheme }).catch(() => undefined);
    await browser.close();
  }

  const failed = checks.filter((c) => !c.passed && !c.criterion.includes("not a criterion"));
  const report = [
    `# M1 end-to-end test, ${stamp}`,
    "",
    `App: ${env.appUrl}`,
    "",
    "| Result | Check | Detail |",
    "|---|---|---|",
    ...checks.map(
      (c) =>
        `| ${c.passed ? "Pass" : "**Fail**"} | ${c.criterion} | ${c.detail.replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|")} |`,
    ),
    "",
    failed.length === 0 ? "All M1 acceptance criteria passed." : `${failed.length} check(s) failed.`,
    "",
  ].join("\n");
  writeFileSync(join(out, "report.md"), report);
  console.log(
    `\n${failed.length === 0 ? "M1 passed." : `${failed.length} check(s) failed.`} Report: ${join(out, "report.md")}`,
  );
  process.exitCode = failed.length === 0 ? 0 : 1;
}

await main();
