// M5 end-to-end check (risk policy and human gates; docs/backlog/M5-risk-policy-and-gates.md). It runs
// in three parts, because people merge: the agents never do. The analytics repo's `.grain/policy.yml`
// must set `auto_advance: true` and limit design approval to a group the person running this is in.
//
// `npm run e2e:m5` proves criteria 1 (high and low), 2 and 4:
//   - High: a new model marked confidential (adds sensitive columns). It must score high, need every
//     gate, and Grain must stop at design approval. The gates view shows whether Grain could read the
//     approver group through SCIM (open question 29). The issue is then sent back to Inbox.
//   - Low: a payer scorecard read by nothing, built on mart_payer_adjudication_monthly. After the
//     person signs off its PRD, nobody acts: Grain drafts and commits the TRD, scores it low, approves
//     the design, builds, tests, compares, scans for sensitive data and opens the pull request. Every
//     audit event after the sign-off must be Grain's or an agent's. A person then merges the pull
//     request, which branch protection requires (criterion 2).
//
// `npm run e2e:m5 -- --medium`, once that pull request is merged, proves criterion 1 (medium): a change
// to mart_payer_adjudication_monthly, which the scorecard now reads. It must score medium, need only
// the pull request approval, and Grain must approve the design itself. The issue is then sent back to
// Inbox.
//
// `npm run e2e:m5 -- --rescore GR-n` proves criterion 3 once a person has merged a policy change that
// raises `downstream_models_at_least` for medium from 1 to 2: the medium issue's next score is low,
// with the new policy version.
//
// The check writes issues, their branches and dev schemas, and one pull request in the analytics repo.
// Nothing in prod until a person merges that pull request.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseModelLayout } from "@grain/core";
import {
  carryCriteria,
  layoutBlock,
  layoutBlocks,
  parsePrd,
  parseTrd,
  type Trd,
} from "@grain/core/documents";
import { chromium, type Page } from "playwright";
import { parse } from "yaml";
import { readEnv } from "./env.ts";
import { printChanges } from "./progress.ts";

const env = readEnv();
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const args = process.argv.slice(2);
const rescore = args.includes("--rescore") ? args[args.indexOf("--rescore") + 1] : undefined;
const medium = args.includes("--medium");
const part = rescore ? "rescore" : medium ? "medium" : "high-low";
const out = join(env.resultsDir, `m5-${part}-${stamp}`);
mkdirSync(out, { recursive: true });

const examples = join(import.meta.dirname, "../../examples/sample-issue");
const SAMPLE_LAYOUT = parse(readFileSync(join(examples, "layout.yml"), "utf8")) as Record<string, unknown>;
const MART = "mart_payer_adjudication_monthly";
const SCORECARD = "mart_payer_scorecard";
const APPROVER_GROUP = "analytics-reviewers";

const SCORECARD_PRD = `# PRD for GR-?: Payer scorecard

## Business case

The revenue cycle lead compares payers once a quarter and today adds up the monthly adjudication mart by hand. They want one row per payer with its totals, built on \`${MART}\`, so the numbers match the monthly view exactly.

## Users and decisions

- Decision-maker: the revenue cycle lead decides which payers to raise in quarterly meetings.
- Analyst: answers questions about one payer's totals.
- Engineer: the data team owns the model.

## Metric definition

From \`${MART}\`, by \`payer_organization_id\`: the payer's name, the number of months with adjudicated claims, the total \`adjudicated_claim_count\`, the total \`paid_claim_count\` and the total \`paid_amount\`.

## Requirements

### R1. One row per payer organization, built on ${MART}

Accepted when: \`payer_organization_id\` is unique and not null, every payer in \`${MART}\` has a row, and the model reads \`${MART}\`, not the source tables.

### R2. Totals match the monthly mart

Accepted when: the sum of \`adjudicated_claim_count\`, of \`paid_claim_count\` and of \`paid_amount\` over all rows equals the same sum over \`${MART}\`, to the cent.

### R3. Each row names its payer and counts its months

Accepted when: \`payer_name\` is not null, and \`months_with_claims\` is the number of rows the payer has in \`${MART}\`.

## Out of scope

- Medians and percentiles: they do not add up across months.
- Dashboards.

## Questions settled

- All months the mart holds, no date filter.
`;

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

interface Issue {
  id: number;
  key: string;
  version: number;
  stage: string;
}
interface Score {
  tier: string;
  previousTier: string | null;
  gates: string[];
  reasons: string[];
  policy: { path: string; sha: string | null; state: string };
  facts?: { readers?: { kind: string; name: string; via: string[] }[] };
}
interface GateView {
  gate: string;
  required: boolean;
  approvers: string[] | null;
  state: string;
  blockers: string[];
  current: { decidedBy: string } | null;
}
interface Event {
  id: number;
  actorType: string;
  actor: string;
  type: string;
  payload: Record<string, unknown>;
  at: string;
}
type Step = { do: string; to?: string; agent?: string } | { wait: string };

const url = (path: string) => `${env.appUrl}${path}`;
async function call<T>(page: Page, method: string, path: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(url(path), { method, data, failOnStatusCode: false });
  if (!res.ok()) throw new Error(`${method} ${path}: HTTP ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}
const issueOf = (page: Page, key: string) => call<Issue>(page, "GET", `/api/issues/${key}`);
const riskOf = async (page: Page, key: string) =>
  (await call<{ score: Score | null }>(page, "GET", `/api/issues/${key}/risk`)).score;
const gatesOf = async (page: Page, key: string) =>
  (await call<{ gates: GateView[] }>(page, "GET", `/api/issues/${key}/gates`)).gates;
const stepOf = (page: Page, key: string) =>
  call<{ on: boolean; step: Step | null }>(page, "GET", `/api/issues/${key}/advance`);
const stepText = (s: Step | null) =>
  !s
    ? "none"
    : "wait" in s
      ? `wait: ${s.wait}`
      : `${s.do}${s.to ? ` ${s.to}` : ""}${s.agent ? ` ${s.agent}` : ""}`;

/** Every audit event of an issue, oldest first. */
async function eventsOf(page: Page, key: string): Promise<Event[]> {
  const all: Event[] = [];
  let before: number | undefined;
  for (;;) {
    const res = await call<{ events: Event[]; more: boolean }>(
      page,
      "GET",
      `/api/issues/${key}/events${before ? `?before=${before}` : ""}`,
    );
    all.push(...res.events);
    if (!res.more || res.events.length === 0) break;
    before = res.events.at(-1)!.id;
  }
  return all.toReversed();
}

/** Create an issue, move it to Requirements, and commit and sign off its PRD. */
async function signedOff(page: Page, title: string, kind: string, prdMarkdown: string) {
  const parsed = parsePrd(prdMarkdown);
  if (parsed.problems.some((p) => p.severity === "error"))
    throw new Error(
      `The PRD for "${title}" does not parse: ${parsed.problems.map((p) => p.message).join("; ")}`,
    );
  const created = await call<Issue>(page, "POST", "/api/issues", { title, kind, description: title });
  await call(page, "POST", `/api/issues/${created.key}/stage`, {
    version: created.version,
    to: "requirements",
  });
  const prd = await call<{ draft: { version: number } }>(page, "PUT", `/api/issues/${created.key}/prd`, {
    version: 0,
    prd: parsed.prd,
    base: null,
  });
  await call(page, "POST", `/api/issues/${created.key}/prd/commit`, { version: prd.draft.version });
  await call(page, "POST", `/api/issues/${created.key}/gates/prd_signoff/approve`, {
    reason: "E2E M5 check",
  });
  console.log(`  ${created.key}: PRD committed and signed off`);
  return { key: created.key, prd: parsed.prd };
}

/** Write and commit a TRD with one model layout, as a person would. Returns once it is scored. */
async function commitTrd(page: Page, key: string, prd: ReturnType<typeof parsePrd>["prd"], layout: unknown) {
  const parsed = parseModelLayout(layout);
  if (!parsed.layout) throw new Error(`The layout does not parse: ${parsed.problems.join("; ")}`);
  const name = parsed.layout.name;
  const trd: Trd = {
    summary: `Change the model ${name}. [R1]`,
    criteria: carryCriteria(prd.requirements),
    changes: `Change \`${name}\`. [R1]\n\n### Model \`${name}\`\n\n${layoutBlock(parsed.layout)}`,
    verification: "The layout's tests. [R1]",
    maintenance: "The data team owns it.",
    decisions: "None.",
    tasks: "- Build it.",
    extra: [],
  };
  // Written straight after the sign-off, before Grain's next pass could start the design agent.
  const draft = await call<{ draft: { version: number } }>(page, "PUT", `/api/issues/${key}/trd`, {
    version: 0,
    trd,
    base: null,
  });
  await call(page, "POST", `/api/issues/${key}/trd/commit`, { version: draft.draft.version });
  const now = await issueOf(page, key);
  if (now.stage === "requirements")
    await call(page, "POST", `/api/issues/${key}/stage`, { version: now.version, to: "tech_design" });
  return waitForScore(page, key, null);
}

/** The issue's latest score once one newer than `after` (a score's reasons) exists. */
async function waitForScore(page: Page, key: string, after: Score | null): Promise<Score | null> {
  for (let i = 0; i < 30; i++) {
    const score = await riskOf(page, key);
    if (score && JSON.stringify(score) !== JSON.stringify(after)) return score;
    await page.waitForTimeout(5000);
  }
  return null;
}

/** Send an issue back to Inbox, so Grain moves it no further. */
async function park(page: Page, key: string) {
  const issue = await issueOf(page, key);
  if (issue.stage === "inbox") return;
  await call(page, "POST", `/api/issues/${key}/stage`, { version: issue.version, to: "inbox" })
    .then(() => console.log(`  ${key}: sent back to Inbox, so Grain moves it no further`))
    .catch((err: Error) => console.log(`  ${key}: could not send it back to Inbox: ${err.message}`));
}

function checkTier(label: string, score: Score | null, tier: string, gates: string[]) {
  writeFileSync(join(out, `${label}-score.json`), JSON.stringify(score, null, 2));
  record(
    `The ${label} sample scores ${tier}, with the policy's reasons (criterion 1)`,
    score?.tier === tier && score.policy.state === "valid",
    score
      ? `${score.tier} with ${score.policy.path} at ${score.policy.sha?.slice(0, 7) ?? "none"} (${score.policy.state}): ${score.reasons.join(" ") || "no reasons"}`
      : "no score",
  );
  record(
    `The ${label} sample needs exactly ${gates.length ? gates.join(", ") : "no gate"}`,
    JSON.stringify(score?.gates ?? null) === JSON.stringify(gates),
    `needs ${score?.gates.join(", ") || "nothing"}`,
  );
}

/** Wait until Grain stops moving the issue: a step that waits, or the pull request. */
async function untilStopped(page: Page, key: string, minutes: number, done: () => Promise<boolean>) {
  const say = printChanges();
  const started = Date.now();
  let last: Step | null = null;
  let steady = 0;
  while (Date.now() - started < minutes * 60_000) {
    if (await done()) return { stopped: "done" as const, step: last };
    const { on, step } = await stepOf(page, key);
    if (!on) return { stopped: "off" as const, step };
    say(`  ${key}: ${stepText(step)}\n`);
    // A wait that is not an agent at work, seen three times in a row, is where Grain stopped.
    steady =
      step && "wait" in step && !/is working/.test(step.wait) && stepText(step) === stepText(last)
        ? steady + 1
        : 0;
    last = step;
    if (steady >= 3) return { stopped: "waiting" as const, step };
    await page.waitForTimeout(15_000);
  }
  return { stopped: "timeout" as const, step: last };
}

/** Criterion 4: each gate decision names who, when and what was shown. */
function checkGateEvents(label: string, events: Event[]) {
  const gates = events.filter((e) => e.type === "gate.approved");
  const complete = gates.filter(
    (e) =>
      e.actor &&
      e.at &&
      typeof e.payload.gate === "string" &&
      (typeof e.payload.commit === "string" || typeof e.payload.runs === "object"),
  );
  record(
    `Every gate decision on the ${label} sample is in the audit log with who, when and what was approved (criterion 4)`,
    gates.length > 0 && complete.length === gates.length,
    gates
      .map(
        (e) =>
          `${String(e.payload.gate)} by ${e.actor} (${e.actorType}) at ${e.at} on ${typeof e.payload.commit === "string" ? `${String(e.payload.path)} at ${e.payload.commit.slice(0, 7)}` : `runs ${JSON.stringify(e.payload.runs)}`}`,
      )
      .join("; ") || "no gate decisions",
  );
}

async function highAndLow(page: Page) {
  // High: a new confidential model. Grain must stop at design approval.
  const high = await signedOff(
    page,
    `E2E M5 high risk ${stamp}`,
    "model",
    readFileSync(join(examples, "prd.md"), "utf8"),
  );
  const confidential = {
    ...SAMPLE_LAYOUT,
    name: "mart_payer_adjudication_confidential",
    sensitivity: "confidential",
  };
  checkTier("high", await commitTrd(page, high.key, high.prd, confidential), "high", [
    "approve_design",
    "accept_evidence",
    "approve_pull_request",
  ]);
  const highStop = await untilStopped(page, high.key, 5, async () => false);
  record(
    "Grain stops the high sample at design approval",
    highStop.step !== null && "wait" in highStop.step && highStop.step.wait.startsWith("Design approval"),
    `${highStop.stopped}: ${stepText(highStop.step)}`,
  );
  const design = (await gatesOf(page, high.key)).find((g) => g.gate === "approve_design");
  record(
    `Design approval is limited to ${APPROVER_GROUP}, and Grain read your groups (decision 89, open question 29)`,
    JSON.stringify(design?.approvers) === JSON.stringify([APPROVER_GROUP]) &&
      !design!.blockers.some((b) => b.startsWith("Only members") || b.includes("risk policy cannot be read")),
    design
      ? `approvers ${design.approvers?.join(", ") ?? "anyone"}; ${design.blockers.join(" ") || "no blockers"}`
      : "no design approval gate",
  );
  checkGateEvents("high", await eventsOf(page, high.key));
  await park(page, high.key);

  // Low: the scorecard. After the sign-off nobody acts until the pull request is open.
  const low = await signedOff(page, `E2E M5 payer scorecard ${stamp}`, "model", SCORECARD_PRD);
  const signOff = (await eventsOf(page, low.key)).filter((e) => e.type === "gate.approved").at(-1)!;
  const pr = async () =>
    (
      await call<{ pullRequest: { number: number; url: string } | null }>(
        page,
        "GET",
        `/api/issues/${low.key}/evidence`,
      )
    ).pullRequest !== null;
  const lowStop = await untilStopped(page, low.key, 120, pr);
  const evidence = await call<{
    pullRequest: { number: number; url: string } | null;
    markdown: string | null;
  }>(page, "GET", `/api/issues/${low.key}/evidence`);
  if (evidence.markdown) writeFileSync(join(out, "low-evidence.md"), evidence.markdown);
  const trd = await call<{ markdown: string }>(page, "GET", `/api/issues/${low.key}/trd`);
  writeFileSync(join(out, "low-trd.md"), trd.markdown);
  const layout = layoutBlocks(parseTrd(trd.markdown).trd.changes).find((b) => b.layout)?.layout;
  checkTier("low", await riskOf(page, low.key), "low", []);
  record(
    "Grain takes the low sample from sign-off to an open pull request by itself (criterion 2)",
    evidence.pullRequest !== null,
    evidence.pullRequest
      ? `pull request #${evidence.pullRequest.number}: ${evidence.pullRequest.url}`
      : `${lowStop.stopped}: ${stepText(lowStop.step)}`,
  );
  const after = (await eventsOf(page, low.key)).filter((e) => e.id > signOff.id);
  writeFileSync(join(out, "low-events.json"), JSON.stringify(after, null, 2));
  const people = after.filter((e) => e.actorType === "user");
  record(
    "No person acted on the low sample after the sign-off (criterion 2)",
    after.length > 0 && people.length === 0,
    people.length
      ? people.map((e) => `${e.type} by ${e.actor}`).join("; ")
      : `${after.length} events by Grain and its agents: ${[...new Set(after.map((e) => e.type))].join(", ")}`,
  );
  record(
    "Grain approved the low sample's design itself",
    after.some(
      (e) => e.type === "gate.approved" && e.payload.gate === "approve_design" && e.actorType === "system",
    ),
    after
      .filter((e) => e.type === "gate.approved")
      .map((e) => `${String(e.payload.gate)} by ${e.actor}`)
      .join("; ") || "no gate given",
  );
  const runs = (
    await call<{ runs: { agent: string; status: string; summary: string }[] }>(
      page,
      "GET",
      `/api/issues/${low.key}/agents`,
    )
  ).runs;
  const scan = runs.find((r) => r.agent === "sensitive-data");
  record(
    "The sensitive data scan ran and let the evidence through (decision 91)",
    scan?.status === "succeeded" && evidence.pullRequest !== null,
    scan ? `${scan.status}: ${scan.summary}` : "no scan run",
  );
  record(
    `The scorecard reads ${MART}, so --medium has a reader to find`,
    Boolean(layout?.sources.some((s) => s.split(".").at(-1)?.toLowerCase() === MART)),
    layout ? `${layout.name} reads ${layout.sources.join(", ")}` : "no model layout in the TRD",
  );
  checkGateEvents("low", [...(await eventsOf(page, low.key))]);
  return { high: high.key, low: low.key, pullRequest: evidence.pullRequest };
}

async function mediumSample(page: Page) {
  const issue = await signedOff(
    page,
    `E2E M5 medium risk ${stamp}`,
    "model",
    readFileSync(join(examples, "prd.md"), "utf8"),
  );
  const score = await commitTrd(page, issue.key, issue.prd, SAMPLE_LAYOUT);
  checkTier("medium", score, "medium", ["approve_pull_request"]);
  const readers = score?.facts?.readers ?? [];
  record(
    `The score names ${SCORECARD} as a reader of ${MART}`,
    readers.some((r) => r.name === SCORECARD),
    readers.map((r) => `${r.kind} ${r.name} via ${r.via.join(" > ")}`).join("; ") || "no readers",
  );
  // Grain gives the design approval itself: the medium tier does not ask a person for it.
  const given = await untilStopped(page, issue.key, 10, async () =>
    (await gatesOf(page, issue.key)).some((g) => g.gate === "approve_design" && g.state === "approved"),
  );
  const design = (await gatesOf(page, issue.key)).find((g) => g.gate === "approve_design");
  record(
    "Grain approves the medium sample's design itself and stops only for the pull request",
    design?.state === "approved" && design.current?.decidedBy === "grain" && design.required === false,
    design ? `${design.state} by ${design.current?.decidedBy ?? "nobody"}; ${given.stopped}` : "no gate",
  );
  checkGateEvents("medium", await eventsOf(page, issue.key));
  await park(page, issue.key);
  console.log(
    `\nFor criterion 3: in the analytics repo's .grain/policy.yml, change the medium tier's downstream_models_at_least from 1 to 2 by pull request, merge it, then run: npm run e2e:m5 -- --rescore ${issue.key}`,
  );
  return issue.key;
}

async function rescoreSample(page: Page, key: string) {
  const before = await riskOf(page, key);
  const res = await call<{ score: Score }>(page, "POST", `/api/issues/${key}/risk`);
  const after = res.score;
  writeFileSync(join(out, "rescore.json"), JSON.stringify({ before, after }, null, 2));
  record(
    "The next score follows the changed threshold (criterion 3)",
    before?.tier === "medium" && after.tier === "low",
    `${before?.tier ?? "unscored"} → ${after.tier}: ${after.reasons.join(" ") || "no reasons"}`,
  );
  record(
    "The new score names the new policy version",
    Boolean(before?.policy.sha && after.policy.sha && before.policy.sha !== after.policy.sha),
    `${before?.policy.sha?.slice(0, 7) ?? "none"} → ${after.policy.sha?.slice(0, 7) ?? "none"}`,
  );
}

async function runCheck() {
  const browser = await chromium.launch({ headless: !env.headed });
  const page = await (await browser.newContext({ storageState: env.statePath })).newPage();
  let note = "";
  try {
    await page.goto(env.appUrl);
    await call(page, "GET", "/api/me").catch(() => {
      throw new Error("The app does not accept the saved session. Run `npm run e2e:login` again.");
    });
    if (rescore) {
      if (!/^[A-Z]+-\d+$/.test(rescore)) throw new Error("Give the medium issue's key: --rescore GR-12");
      await rescoreSample(page, rescore);
    } else if (medium) {
      const key = await mediumSample(page);
      note = `Next, for criterion 3: raise the medium tier's downstream_models_at_least from 1 to 2 in the analytics repo's .grain/policy.yml by pull request, merge it, then run \`npm run e2e:m5 -- --rescore ${key}\`.`;
    } else {
      const { high, pullRequest } = await highAndLow(page);
      note = [
        `${high} was sent back to Inbox.`,
        pullRequest
          ? `Merge pull request #${pullRequest.number} to finish criterion 2 (branch protection asks a person to). Then run \`npm run e2e:m5 -- --medium\`.`
          : "The low sample did not reach a pull request; see the checks above.",
      ].join(" ");
    }
  } catch (err) {
    record("Run the check", false, (err as Error).message);
    await page.screenshot({ path: join(out, "error.png"), fullPage: true }).catch(() => undefined);
  } finally {
    await browser.close();
    const passed = checks.length > 0 && checks.every((c) => c.passed);
    writeFileSync(
      join(out, "report.md"),
      [
        `# M5 check (${part}), ${stamp}`,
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
        note,
        "",
      ].join("\n"),
    );
    console.log(`\n${passed ? "PASSED" : "FAILED"}. Report: ${out}${note ? `\n${note}` : ""}`);
    process.exitCode = passed ? 0 : 1;
  }
}

await runCheck();
