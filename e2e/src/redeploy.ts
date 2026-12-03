// Redeploy end-to-end check (M2 acceptance criterion 4): redeploying the app during a build does not
// interrupt the build, and the board shows its progress afterwards.
//
// Agents run as a job, not in the app, and report to Lakebase, so the app can go away and come back
// without the build noticing. This proves it on the dev workspace. The check creates one issue and,
// through the app's API, commits and signs off the M2 sample PRD and commits and approves a TRD with
// the sample model layout. It presses "Build with the agent", waits until the build's job is
// running, then redeploys the app with the Databricks CLI (`databricks apps deploy`, the same source
// as the active deployment) while the build goes on. Afterwards it checks the build's run, its
// progress steps and the board. It writes the issue's branch and dev schema, and redeploys the app
// once; nothing in prod.
import { execFile, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { parseModelLayout } from "@grain/core/models";
import { carryCriteria, layoutBlock, parsePrd, type Trd } from "@grain/core/documents";
import { chromium, type Page } from "playwright";
import { parse } from "yaml";
import { readEnv } from "./env.ts";

const run = promisify(execFile);
const env = readEnv();
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = join(env.resultsDir, `redeploy-${stamp}`);
mkdirSync(out, { recursive: true });
const examples = join(import.meta.dirname, "../../examples/sample-issue");
const PRD = parsePrd(readFileSync(join(examples, "prd.md"), "utf8")).prd;
const LAYOUT = parseModelLayout(parse(readFileSync(join(examples, "layout.yml"), "utf8"))).layout!;
const TRD: Omit<Trd, "criteria"> = {
  summary: `One mart, ${LAYOUT.name}, over fact_claim and dim_organization. [R1, R2, R3, R4, R5]`,
  changes: `Add pipelines/${LAYOUT.name}.sql and its tests. [R1, R2, R3, R4, R5]\n\n### Model \`${LAYOUT.name}\`\n\n${layoutBlock(LAYOUT)}`,
  verification: "Each test in tests/models names its requirement. [R1, R2, R3, R4, R5]",
  maintenance: "The data team owns it. Roll back by reverting the pull request.",
  decisions: "None.",
  tasks: "- The build agent writes the query and builds it in the issue's dev schema.",
  extra: [],
};
const profile = env.profile ? ["--profile", env.profile] : [];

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
  jobRunId: number | null;
  finishedAt: string | null;
}
interface Event {
  type: string;
  actor: string;
  payload: Record<string, unknown>;
  at: string;
}

const url = (path: string) => `${env.appUrl}${path}`;
async function call<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(url(path), { method, data, failOnStatusCode: false });
  if (!res.ok()) throw new Error(`${method} ${path}: HTTP ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}

/** The app's active deployment, from the Databricks CLI. */
async function activeDeployment(): Promise<{ id: string; sourceCodePath: string }> {
  const { stdout } = await run("databricks", ["apps", "get", env.appName, "-o", "json", ...profile], {
    timeout: 120_000,
  });
  const app = JSON.parse(stdout) as {
    active_deployment?: { deployment_id?: string; source_code_path?: string };
  };
  const d = app.active_deployment;
  if (!d?.deployment_id || !d.source_code_path) throw new Error(`${env.appName} has no active deployment.`);
  return { id: d.deployment_id, sourceCodePath: d.source_code_path };
}

/** Redeploy the app from the active deployment's source; resolves when the CLI finishes. */
function redeploy(sourceCodePath: string): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(
      "databricks",
      ["apps", "deploy", env.appName, "--source-code-path", sourceCodePath, ...profile],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    child.stdout.on("data", (d: Buffer) => (output += d.toString()));
    child.stderr.on("data", (d: Buffer) => (output += d.toString()));
    child.on("close", (code) => resolve({ ok: code === 0, output: output.trim() }));
    child.on("error", (err) => resolve({ ok: false, output: err.message }));
  });
}

/** Wait until the app answers with its database ready, signing in again if the session lapsed. */
async function appBack(page: Page, deadline: number): Promise<boolean> {
  while (Date.now() < deadline) {
    const res = await page.request.get(url("/api/hello"), { failOnStatusCode: false }).catch(() => null);
    if (res?.ok() && ((await res.json()) as { database?: { state?: string } }).database?.state === "ready")
      return true;
    await page.waitForTimeout(5000);
  }
  return false;
}

const buildRun = async (page: Page, key: string) =>
  (await call<{ runs: Run[] }>(page, "GET", `/api/issues/${key}/agents`)).runs.find(
    (r) => r.agent === "build",
  );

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
    const before = await activeDeployment().catch((err: Error) => {
      throw new Error(
        [
          `The Databricks CLI could not read the app${env.profile ? ` with profile "${env.profile}"` : " with its default profile"}: ${err.message}`,
          env.profile
            ? "Sign that profile in to this workspace: databricks auth login --profile " + env.profile
            : "Set DATABRICKS_CONFIG_PROFILE to this workspace's profile (see databricks auth profiles), for example: export DATABRICKS_CONFIG_PROFILE=dev",
        ].join("\n"),
      );
    });

    // An approved design, through the API, as in the build check.
    const issue = await call<{ key: string; version: number }>(page, "POST", "/api/issues", {
      title: `E2E redeploy ${stamp}`,
      kind: "model",
      description: "M2 criterion 4: redeploy the app during a build.",
    });
    const key = issue.key;
    await call(page, "POST", `/api/issues/${key}/stage`, { version: issue.version, to: "requirements" });
    const prd = await call<{ draft: { version: number } }>(page, "PUT", `/api/issues/${key}/prd`, {
      version: 0,
      prd: PRD,
      base: null,
    });
    await call(page, "POST", `/api/issues/${key}/prd/commit`, { version: prd.draft.version });
    await call(page, "POST", `/api/issues/${key}/gates/prd_signoff/approve`, {
      reason: "E2E redeploy check",
    });
    const trd = await call<{ draft: { version: number } }>(page, "PUT", `/api/issues/${key}/trd`, {
      version: 0,
      trd: { ...TRD, criteria: carryCriteria(PRD.requirements) },
      base: null,
    });
    await call(page, "POST", `/api/issues/${key}/trd/commit`, { version: trd.draft.version });
    await call(page, "POST", `/api/issues/${key}/gates/approve_design/approve`, {
      reason: "E2E redeploy check",
    });
    console.log(`  ${key}: design approved`);

    // Start the build and wait until its job is running.
    await page.goto(url(`/issues/${key}`));
    await page.locator("button:has-text('Build with the agent'):not([disabled])").click({ timeout: 60_000 });
    let started: Run | undefined;
    for (let i = 0; i < 120 && started?.status !== "running"; i++) {
      await page.waitForTimeout(5000);
      started = await buildRun(page, key);
      if (started && ["succeeded", "failed", "cancelled"].includes(started.status)) break;
    }
    record(
      "The build is running in its job",
      started?.status === "running" && started.jobRunId !== null,
      started ? `run ${started.id}, ${started.status}, job run ${started.jobRunId}` : "no run",
    );
    if (started?.status !== "running") return;

    // Redeploy while it runs.
    console.log(`  redeploying ${env.appName} from ${before.sourceCodePath} (a few minutes)…`);
    const redeployStart = new Date().toISOString();
    const deployed = await redeploy(before.sourceCodePath);
    const redeployEnd = new Date().toISOString();
    writeFileSync(join(out, "redeploy.log"), deployed.output);
    const after = await activeDeployment().catch(() => null);
    record(
      "The app redeploys while the build runs",
      deployed.ok && Boolean(after) && after!.id !== before.id,
      `deployment ${before.id} → ${after?.id ?? "?"}, ${redeployStart} to ${redeployEnd}${deployed.ok ? "" : `: ${deployed.output.split("\n").slice(-3).join(" ")}`}`,
    );
    const back = await appBack(page, Date.now() + 10 * 60_000);
    record("The app comes back", back, back ? "database ready" : "not ready within 10 minutes");
    if (!back) return;

    // The board, straight after: the build is still shown, working or done.
    const seen = await buildRun(page, key);
    const board = await call<{ issues: { key: string; agentActivity?: string | null }[] }>(
      page,
      "GET",
      "/api/issues",
    );
    const onBoard = board.issues.find((i) => i.key === key);
    record(
      "The board shows the build's progress after the redeploy",
      seen?.id === started.id &&
        (seen.status === "succeeded" || (seen.status === "running" && Boolean(onBoard?.agentActivity))),
      `run ${seen?.id} ${seen?.status}: ${onBoard?.agentActivity ?? seen?.summary ?? ""}`,
    );

    // Then let it finish.
    let final = seen;
    for (let i = 0; i < 120 && final && !["succeeded", "failed", "cancelled"].includes(final.status); i++) {
      await page.waitForTimeout(10_000);
      final = await buildRun(page, key);
    }
    record(
      "The build was not interrupted: the same job run finished and succeeded",
      final?.id === started.id && final.status === "succeeded" && final.jobRunId === started.jobRunId,
      `run ${final?.id} ${final?.status} on job run ${final?.jobRunId} (started on ${started.jobRunId})${final?.error ? `: ${final.error}` : `: ${final?.summary}`}`,
    );

    // Its own steps show the job kept working while the app was away.
    const { events } = await call<{ events: Event[] }>(page, "GET", `/api/issues/${key}/events?who=agents`);
    const steps = events
      .filter((e) => e.type === "agent.progress")
      .toSorted((a, b) => a.at.localeCompare(b.at));
    writeFileSync(join(out, "steps.json"), JSON.stringify(steps, null, 2));
    const during = steps.filter((e) => e.at >= redeployStart && e.at <= redeployEnd);
    const afterwards = steps.filter((e) => e.at > redeployEnd);
    record(
      "The job kept reporting while the app redeployed",
      during.length > 0 ||
        (afterwards.length > 0 && final?.finishedAt !== null && final!.finishedAt! > redeployEnd),
      `${during.length} steps during the redeploy, ${afterwards.length} after it; for example: ${String(
        (during[0] ?? afterwards[0])?.payload.message ?? "none",
      ).slice(0, 160)}`,
    );

    await page.goto(url(`/issues/${key}`));
    // Wait for the runs to load: the panel's first render has none yet.
    const runList = page.locator(".agents-panel .agent-runs");
    await runList.waitFor({ timeout: 30_000 }).catch(() => undefined);
    const panel = await page.locator(".agents-panel").innerText();
    record(
      "The issue page shows the finished build",
      panel.includes("build agent") && panel.includes("Done"),
      panel.split("\n").slice(0, 4).join(" "),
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
        `# Redeploy check, ${stamp}`,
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
        "The redeploy's output and the build's progress steps are next to this report.",
        "",
      ].join("\n"),
    );
    console.log(`\n${passed ? "PASSED" : "FAILED"}. Report, steps and screenshot: ${out}`);
    process.exitCode = passed ? 0 : 1;
  }
}

await main();
