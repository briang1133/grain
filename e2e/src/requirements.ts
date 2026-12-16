// Requirements agent end-to-end check (issue #26): on the real dev workspace, a person asks the
// agent to draft an issue's PRD, answers one of its questions, and asks for a redraft.
//
// It creates one issue from the M2 sample request, presses "Draft with the agent" on its PRD tab,
// waits for the draft and the questions, answers the first question, presses "Redraft", and checks
// the answer reached the PRD's "Questions settled". It writes nothing to the analytics repo: the
// agent only saves drafts in Grain.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { readEnv } from "./env.ts";
import { printChanges } from "./progress.ts";

const env = readEnv();
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = join(env.resultsDir, `requirements-${stamp}`);
mkdirSync(out, { recursive: true });

const REQUEST =
  "Operations and Finance want to see how quickly each payer adjudicates claims and how much it pays, by month. Today analysts rebuild this by hand from fact_claim and get different numbers. Use workspace.dental_claims.fact_claim and dim_organization.";
const ANSWER = "Use final_adjudication_date: a claim belongs to the month of its 835 remittance.";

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
  agent: string;
  status: string;
  summary: string;
  error: string | null;
}
interface Question {
  id: number;
  question: string;
  answer: string | null;
  answeredBy: string | null;
  settledByRunId: number | null;
}
interface PrdView {
  markdown: string;
  draft: { version: number; updatedBy: string } | null;
  prd: { requirements: { id: string; text: string; acceptance: string }[]; questions: string };
}

const url = (path: string) => `${env.appUrl}${path}`;
async function get<T>(page: Page, path: string): Promise<T> {
  const res = await page.request.get(url(path), { failOnStatusCode: false });
  if (!res.ok()) throw new Error(`GET ${path}: HTTP ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}
const shot = (page: Page, name: string) =>
  page.screenshot({ path: join(out, `${name}.png`), fullPage: true });

async function waitForRun(page: Page, key: string, count: number): Promise<Run> {
  const started = Date.now();
  const say = printChanges();
  while (Date.now() - started < 10 * 60_000) {
    const runs = (await get<{ runs: Run[] }>(page, `/api/issues/${key}/agents`)).runs.filter(
      (r) => r.agent === "requirements",
    );
    const latest = runs[0];
    if (runs.length >= count && latest && ["succeeded", "failed", "cancelled"].includes(latest.status))
      return latest;
    say(`  ${latest?.status ?? "no run"}${latest?.summary ? `: ${latest.summary}` : ""}\n`);
    await page.waitForTimeout(5000);
  }
  throw new Error("The requirements agent did not finish within 10 minutes.");
}

async function main() {
  const browser = await chromium.launch({ headless: !env.headed });
  const page = await (await browser.newContext({ storageState: env.statePath })).newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  try {
    await page.goto(env.appUrl);
    const me = await get<{ email: string }>(page, "/api/me").catch(() => {
      throw new Error("The app does not accept the saved session. Run `npm run e2e:login` again.");
    });

    await page.goto(url("/issues/new"));
    await page.waitForSelector("#issue-title");
    await page.fill("#issue-title", `E2E requirements ${stamp}`);
    await page.fill("#issue-description", REQUEST);
    await page.click("button:has-text('Create issue')");
    await page.waitForURL(/\/issues\/GR-\d+$/);
    const key = page.url().split("/").at(-1)!;
    console.log(`  created ${key}`);

    // 1. Draft.
    await page.goto(url(`/issues/${key}/prd`));
    await page.click("button:has-text('Draft with the agent')");
    const first = await waitForRun(page, key, 1);
    record(
      "The agent drafts the PRD",
      first.status === "succeeded",
      first.status === "succeeded" ? first.summary : `${first.status}: ${first.error}`,
    );
    if (first.status !== "succeeded") return;
    const prd = await get<PrdView>(page, `/api/issues/${key}/prd`);
    const reqs = prd.prd.requirements;
    record(
      "The draft is the agent's, with testable requirements",
      prd.draft?.updatedBy === "agent:requirements" &&
        reqs.length >= 3 &&
        reqs.every((r) => r.acceptance.trim() !== ""),
      `${reqs.length} requirements (${reqs.map((r) => r.id).join(", ")}), saved by ${prd.draft?.updatedBy}, ${reqs.filter((r) => !r.acceptance.trim()).length} without an acceptance line`,
    );
    const invented = ["payer_id", "adjudicated_date", "org_id", "<"].filter((w) => prd.markdown.includes(w));
    record(
      "It uses the tables' real columns",
      prd.markdown.includes("payer_organization_id") && invented.length === 0,
      invented.length
        ? `contains ${invented.join(", ")}`
        : "names payer_organization_id; no invented names or placeholders",
    );
    await page.reload();
    await page.waitForSelector(".requirements-agent");
    await shot(page, "1-drafted");

    // 2. Answer a question.
    const questions = (await get<{ questions: Question[] }>(page, `/api/issues/${key}/questions`)).questions;
    record(
      "It asks questions",
      questions.length >= 1 && questions.length <= 5,
      `${questions.length}: ${questions.map((q) => q.question).join(" | ")}`,
    );
    if (questions.length === 0) return;
    const q = questions[0]!;
    await page.fill(`#answer-${q.id}`, ANSWER);
    await page.click(`#answer-${q.id} ~ .actions button:has-text('Save answer')`);
    await page.waitForSelector(`text=Answer by ${me.email}`);

    // 3. Redraft with the answer.
    await page.click("button:has-text('Redraft with')");
    const second = await waitForRun(page, key, 2);
    const after = (await get<{ questions: Question[] }>(page, `/api/issues/${key}/questions`)).questions.find(
      (x) => x.id === q.id,
    );
    const prd2 = await get<PrdView>(page, `/api/issues/${key}/prd`);
    record(
      "A redraft records the answer and settles the question",
      second.status === "succeeded" && after?.settledByRunId !== null && prd2.prd.questions.trim() !== "",
      `${second.status}; question ${after?.settledByRunId ? "settled" : "still open"}; Questions settled: "${prd2.prd.questions.slice(0, 200)}"`,
    );
    record(
      "Requirement IDs are kept",
      reqs.every((r) => prd2.prd.requirements.some((x) => x.id === r.id)),
      `before ${reqs.map((r) => r.id).join(", ")}; after ${prd2.prd.requirements.map((r) => r.id).join(", ")}`,
    );
    await page.reload();
    await page.waitForSelector(".requirements-agent");
    await shot(page, "2-redrafted");

    // 4. The audit log.
    const { events } = await get<{
      events: { actorType: string; actor: string; type: string; payload: Record<string, unknown> }[];
    }>(page, `/api/issues/${key}/events`);
    const answered = events.find((e) => e.type === "question.answered");
    const asked = events.filter((e) => e.type === "agent.asked");
    record(
      "The audit log has the questions and your answer",
      asked.length >= 1 && answered?.actor === me.email,
      `${asked.length} agent.asked; answered by ${answered?.actor}`,
    );
    record("No errors in the page", pageErrors.length === 0, pageErrors.join("; ") || "none");
  } catch (err) {
    record("Run the check", false, (err as Error).message);
    await shot(page, "error").catch(() => undefined);
  } finally {
    await browser.close();
    const passed = checks.length > 0 && checks.every((c) => c.passed);
    writeFileSync(
      join(out, "report.md"),
      [
        `# Requirements agent check, ${stamp}`,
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
