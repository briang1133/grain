// The design agent (issue #27, decision 51): turns a signed-off PRD into a TRD draft with one model
// layout per new or changed model. It writes a draft, never a commit: an engineer reviews it,
// commits it and approves the design. It does not touch an approved design, and never overwrites a
// change a person made while it was working.
import { randomBytes } from "node:crypto";
import {
  draftTrdPrompt,
  emptyTrd,
  MAX_DESIGN_QUESTIONS,
  normaliseQuestion,
  parsePrd,
  parseTrd,
  readTrdDraft,
  renderTrd,
  type RepoDashboard,
  type RepoMetricView,
  type RepoModel,
  type TrdDraft,
} from "@grain/core/documents";
import { parseDashboard } from "@grain/core/dashboards";
import { layoutFromMetricView } from "@grain/core/metric-views";
import { issueBranch } from "@grain/core/issues";
import {
  agentAuthor,
  askQuestions,
  gateApproved,
  listQuestions,
  saveDraft,
  settleQuestions,
} from "@grain/db";
import { parseModel } from "@grain/engine-lakeflow";
import { compileLayoutTests, currentDocument, tableFacts } from "./shared.ts";
import type { AgentCode, AgentContext } from "./types.ts";

const MAX_MODELS = 40;
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The models in the repo's pipelines folder on the issue's branch, with the SQL of those the text names. */
async function repoModels(ctx: AgentContext, text: string): Promise<RepoModel[]> {
  const branch = ctx.issue.branch ?? issueBranch(ctx.issue.key);
  const paths = (await ctx.specs.listFiles(ctx.config.paths.pipelines, branch)).filter((p) =>
    p.endsWith(".sql"),
  );
  const models: RepoModel[] = [];
  for (const path of paths.slice(0, MAX_MODELS)) {
    const file = await ctx.specs.readFile(path, branch);
    const parsed = file ? parseModel(file.content) : null;
    if (!file || !parsed) continue;
    const named = new RegExp(`\\b${parsed.name}\\b`, "i").test(text);
    models.push({
      name: parsed.name,
      path,
      columns: parsed.columns,
      reads: parsed.reads,
      ...(named ? { sql: file.content.slice(0, 20_000) } : {}),
    });
  }
  return models;
}

/** The metric views in the repo's metric_views folder on the issue's branch (M3), with the files the text names. */
async function repoMetricViews(ctx: AgentContext, text: string): Promise<RepoMetricView[]> {
  const branch = ctx.issue.branch ?? issueBranch(ctx.issue.key);
  const folder = ctx.config.paths.metric_views;
  const paths = (await ctx.specs.listFiles(folder, branch)).filter((p) => /\.ya?ml$/.test(p));
  const views: RepoMetricView[] = [];
  for (const path of paths.slice(0, MAX_MODELS)) {
    const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.ya?ml$/, "");
    if (!/^[a-z][a-z0-9_]*$/.test(name)) continue;
    const file = await ctx.specs.readFile(path, branch);
    if (!file) continue;
    const named = new RegExp(`\\b${name}\\b`, "i").test(text);
    views.push({
      name,
      path,
      layout: layoutFromMetricView(name, file.content).layout,
      ...(named ? { yaml: file.content.slice(0, 20_000) } : {}),
    });
  }
  return views;
}

/** The dashboard files in the repo's dashboards folder on the issue's branch (M4), read. */
async function repoDashboards(ctx: AgentContext): Promise<RepoDashboard[]> {
  const branch = ctx.issue.branch ?? issueBranch(ctx.issue.key);
  const paths = (await ctx.specs.listFiles(ctx.config.paths.dashboards, branch)).filter((p) =>
    p.endsWith(".lvdash.json"),
  );
  const dashboards: RepoDashboard[] = [];
  for (const path of paths.slice(0, MAX_MODELS)) {
    const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.lvdash\.json$/, "");
    if (!/^[a-z][a-z0-9_]*$/.test(name)) continue;
    const file = await ctx.specs.readFile(path, branch);
    if (!file) continue;
    dashboards.push({ name, path, dashboard: parseDashboard(file.content).dashboard });
  }
  return dashboards;
}

export const designAgent: AgentCode = async (ctx) => {
  const { run, issue, db, model, progress, definition } = ctx;
  await progress(`Loaded the ${definition.name} agent's definition from the analytics repo`);
  if (!model)
    throw new Error("No model is configured for the app, so the design agent cannot draft. See Setup.");
  if (!(await gateApproved(db, issue.id, "prd_signoff"))) {
    throw new Error("The PRD is not signed off. The design agent starts from a signed-off PRD.");
  }
  if (await gateApproved(db, issue.id, "approve_design")) {
    throw new Error(
      "The design is approved, so the agent will not redraft it. Clear the design approval first.",
    );
  }

  const prdDoc = await currentDocument(ctx, "prd");
  if (!prdDoc.markdown) throw new Error("The PRD could not be read.");
  const prd = parsePrd(prdDoc.markdown).prd;
  const trdDoc = await currentDocument(ctx, "trd");
  const current = trdDoc.markdown ? parseTrd(trdDoc.markdown).trd : emptyTrd();
  const models = await repoModels(ctx, prdDoc.markdown);
  const metricViews = await repoMetricViews(ctx, `${issue.title}\n${prdDoc.markdown}`);
  const dashboards = await repoDashboards(ctx);
  await progress(
    `Read the signed-off PRD (${count(prd.requirements.length, "requirement", "requirements")}), ${trdDoc.source}, ${count(models.length, "model", "models")}, ${count(metricViews.length, "metric view", "metric views")} and ${count(dashboards.length, "dashboard", "dashboards")} in the repo`,
  );
  // A metric view the PRD names brings its tables, so a change to it can use their columns.
  const tables = await tableFacts(ctx, [
    issue.title,
    issue.description,
    prdDoc.markdown,
    ...metricViews.flatMap((v) => (v.yaml ? [v.yaml] : [])),
  ]);

  // Decisions the agent asked people to make (M5 task 6): answers to apply, open ones not to ask again.
  const mine = (await listQuestions(db, issue.id)).filter(
    (q) => q.agent === run.agent && q.settledByRunId === null,
  );
  const answered = mine.filter((q) => q.answer !== null);
  const open = mine.filter((q) => q.answer === null);
  if (answered.length > 0)
    await progress(`Read ${count(answered.length, "decision", "decisions")} people made`);

  const input = {
    issueKey: issue.key,
    title: issue.title,
    kind: issue.kind,
    prd,
    tables,
    models,
    metricViews,
    dashboards,
    current,
    decisions: {
      answered: answered.map((q) => ({ question: q.question, answer: q.answer! })),
      open: open.map((q) => q.question),
    },
  };
  const prompt = draftTrdPrompt(input, randomBytes(9).toString("hex"));
  let best: TrdDraft | null = null;
  let feedback = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const reply = await model.complete(
      attempt === 1
        ? prompt
        : {
            ...prompt,
            user: `${prompt.user}\n\nYour previous reply had these problems. Fix them and reply with the whole JSON object again:\n${feedback}`,
          },
    );
    const read = readTrdDraft(reply.text, input);
    if (!read.ok) {
      feedback = `- ${read.error}`;
      await progress(`The model's reply could not be used: ${read.error}`, { model: reply.model, attempt });
      continue;
    }
    // Tests that do not compile are problems like any other (decision 52).
    const compiled = await compileLayoutTests(ctx, read.draft.layouts);
    read.draft.problems.push(...compiled);
    const { problems } = read.draft;
    await progress(
      problems.length === 0
        ? `The model (${reply.model}) drafted the TRD`
        : `The model's draft has ${count(problems.length, "problem", "problems")}: ${problems.slice(0, 3).join(" ")}`,
      { model: reply.model, attempt, problems },
    );
    if (!best || problems.length < best.problems.length) best = read.draft;
    if (problems.length === 0) break;
    feedback = problems.map((p) => `- ${p}`).join("\n");
  }
  if (!best)
    throw new Error(`The model did not give a usable TRD after two tries: ${feedback.replace(/^- /, "")}`);

  const saved = await saveDraft(
    db,
    agentAuthor(run.agent),
    issue.id,
    "trd",
    trdDoc.version,
    renderTrd(best.trd, issue.key, issue.title),
    trdDoc.baseBlobSha,
  );
  if (saved.state === "conflict") {
    throw new Error(
      "Someone changed the TRD while the agent was drafting. Nothing was overwritten; run the agent again.",
    );
  }
  const names = [...best.layouts, ...best.metricViews, ...best.dashboards].map((l) => l.name).join(", ");
  const what = [
    ...(best.layouts.length > 0 || (best.metricViews.length === 0 && best.dashboards.length === 0)
      ? [count(best.layouts.length, "model layout", "model layouts")]
      : []),
    ...(best.metricViews.length > 0
      ? [count(best.metricViews.length, "metric view layout", "metric view layouts")]
      : []),
    ...(best.dashboards.length > 0
      ? [count(best.dashboards.length, "dashboard spec", "dashboard specs")]
      : []),
  ].join(" and ");
  await progress(`Saved the TRD draft (version ${saved.draft.version}) with ${what}: ${names}`, {
    draftVersion: saved.draft.version,
    models: best.layouts.map((l) => l.name),
    metricViews: best.metricViews.map((v) => v.name),
    dashboards: best.dashboards.map((d) => d.name),
  });
  const settled = await settleQuestions(
    db,
    run.id,
    answered.map((q) => q.id),
  );
  const seen = new Set(open.map((q) => normaliseQuestion(q.question)));
  const fresh = best.questions
    .filter((q) => {
      const key = normaliseQuestion(q.question);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, Math.max(0, MAX_DESIGN_QUESTIONS - open.length));
  const asked = await askQuestions(db, run, fresh);
  if (asked.length > 0)
    await progress(`Asked ${count(asked.length, "decision", "decisions")} it could not make alone`, {
      questions: asked.map((q) => q.id),
    });

  const left = best.problems.length;
  const decided = settled > 0 ? ` Applied ${count(settled, "decision", "decisions")} people made.` : "";
  const waiting =
    open.length + asked.length > 0
      ? ` ${count(open.length + asked.length, "decision waits", "decisions wait")} for a person on the TRD tab.`
      : "";
  return {
    summary:
      (left === 0
        ? `Drafted the TRD with ${what.replaceAll(" layouts", "s").replaceAll(" layout", "").replaceAll(" specs", "s").replaceAll(" spec", "")} (${names}); every requirement has a test, a measure or a widget. Review it, then commit and approve the design.`
        : `Drafted the TRD with ${count(left, "problem", "problems")} to fix before approval: ${best.problems.slice(0, 2).join(" ")}`) +
      decided +
      waiting,
  };
};
