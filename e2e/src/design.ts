// Design agent end-to-end check (issue #27): on the real dev workspace, a signed-off PRD becomes a
// TRD draft with model layouts that test every requirement.
//
// It creates one issue, saves the M2 sample PRD (examples/sample-issue/prd.md), commits it and signs
// it off through the app's API, presses "Draft with the agent" on the TRD tab, and checks the draft.
// Committing the PRD writes specs/GR-<n>/prd.md to the branch grain/gr-<n> in the analytics repo,
// as the M1 check does. The TRD stays a draft in Grain.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { layoutBlocks, parsePrd, parseTrd } from "@grain/core/documents";
import { chromium, type Page } from "playwright";
import { readEnv } from "./env.ts";
import { printChanges } from "./progress.ts";

const env = readEnv();
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = join(env.resultsDir, `design-${stamp}`);
mkdirSync(out, { recursive: true });
const PRD = parsePrd(
  readFileSync(join(import.meta.dirname, "../../examples/sample-issue/prd.md"), "utf8"),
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

const url = (path: string) => `${env.appUrl}${path}`;
async function call<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(url(path), { method, data, failOnStatusCode: false });
  if (!res.ok()) throw new Error(`${method} ${path}: HTTP ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}

interface Run {
  agent: string;
  status: string;
  summary: string;
  error: string | null;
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

    // A signed-off PRD, through the API.
    const issue = await call<{ key: string; version: number }>(page, "POST", "/api/issues", {
      title: `E2E design ${stamp}`,
      kind: "model",
      description: "The M2 sample: payer adjudication timeliness mart.",
    });
    const key = issue.key;
    console.log(`  created ${key}`);
    await call(page, "POST", `/api/issues/${key}/stage`, { version: issue.version, to: "requirements" });
    const saved = await call<{ draft: { version: number } }>(page, "PUT", `/api/issues/${key}/prd`, {
      version: 0,
      prd: PRD,
      base: null,
    });
    await call(page, "POST", `/api/issues/${key}/prd/commit`, { version: saved.draft.version });
    await call(page, "POST", `/api/issues/${key}/gates/prd_signoff/approve`, { reason: "E2E design check" });
    console.log("  PRD committed and signed off");

    // The design agent.
    await page.goto(url(`/issues/${key}/trd`));
    await page.click("button:has-text('Draft with the agent')");
    const started = Date.now();
    let run: Run | undefined;
    const say = printChanges();
    while (Date.now() - started < 10 * 60_000) {
      run = (await call<{ runs: Run[] }>(page, "GET", `/api/issues/${key}/agents`)).runs.find(
        (r) => r.agent === "design",
      );
      if (run && ["succeeded", "failed", "cancelled"].includes(run.status)) break;
      say(`  ${run?.status ?? "no run"}${run?.summary ? `: ${run.summary}` : ""}\n`);
      await page.waitForTimeout(5000);
    }
    record(
      "The agent drafts the TRD",
      run?.status === "succeeded",
      run ? `${run.status}: ${run.status === "failed" ? run.error : run.summary}` : "no run",
    );
    if (run?.status !== "succeeded") return;

    const view = await call<{
      markdown: string;
      draft: { updatedBy: string } | null;
      problems: { severity: string; message: string }[];
    }>(page, "GET", `/api/issues/${key}/trd`);
    const trd = parseTrd(view.markdown).trd;
    const blocks = layoutBlocks(trd.changes);
    const valid = blocks.filter((b) => b.layout);
    record(
      "The draft is the agent's, with valid model layouts",
      view.draft?.updatedBy === "agent:design" && blocks.length >= 1 && valid.length === blocks.length,
      `saved by ${view.draft?.updatedBy}; ${blocks.length} layout(s): ${valid.map((b) => b.layout!.name).join(", ")}${
        blocks.length > valid.length
          ? `; invalid: ${blocks
              .filter((b) => !b.layout)
              .flatMap((b) => b.problems)
              .join("; ")}`
          : ""
      }`,
    );
    record(
      "The criteria are the PRD's",
      trd.criteria.map((c) => c.id).join(",") === PRD.requirements.map((r) => r.id).join(","),
      trd.criteria.map((c) => c.id).join(", "),
    );
    const sources = valid.flatMap((b) => b.layout!.sources);
    const names = new Set(valid.map((b) => b.layout!.name));
    const strange = sources.filter((s) => !s.startsWith("workspace.dental_claims.") && !names.has(s));
    record(
      "Its sources are real tables",
      strange.length === 0,
      strange.length ? `unknown: ${strange.join(", ")}` : sources.join(", "),
    );
    const coverage = await call<{ requirements: { id: string; state: string }[] }>(
      page,
      "GET",
      `/api/issues/${key}/coverage`,
    );
    const uncovered = coverage.requirements.filter((r) => r.state !== "covered");
    record(
      "Every requirement is covered",
      uncovered.length === 0,
      uncovered.length
        ? `not covered: ${uncovered.map((r) => `${r.id} (${r.state})`).join(", ")}`
        : coverage.requirements.map((r) => r.id).join(", "),
    );
    const errors = view.problems.filter((p) => p.severity === "error");
    record(
      "No errors stop design approval",
      errors.length === 0,
      errors.map((p) => p.message).join(" ") || "none",
    );
    writeFileSync(join(out, "trd.md"), view.markdown);
    await page.reload();
    await page.waitForSelector("#design-agent-heading");
    await page.screenshot({ path: join(out, "trd.png"), fullPage: true });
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
        `# Design agent check, ${stamp}`,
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
        "The TRD the agent drafted is in trd.md next to this report.",
        "",
      ].join("\n"),
    );
    console.log(`\n${passed ? "PASSED" : "FAILED"}. Report, TRD and screenshot: ${out}`);
    process.exitCode = passed ? 0 : 1;
  }
}

await main();
