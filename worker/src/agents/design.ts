// The design agent (issue #27, decision 51): turns a signed-off PRD into a TRD draft with one model
// layout per new or changed model. It writes a draft, never a commit: an engineer reviews it,
// commits it and approves the design. It does not touch an approved design, and never overwrites a
// change a person made while it was working.
import { randomBytes } from "node:crypto";
import {
  draftTrdPrompt,
  emptyTrd,
  parsePrd,
  parseTrd,
  readTrdDraft,
  renderTrd,
  type RepoModel,
  type TrdDraft,
} from "@grain/core/documents";
import { issueBranch } from "@grain/core/issues";
import { agentAuthor, gateApproved, saveDraft } from "@grain/db";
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
  await progress(
    `Read the signed-off PRD (${count(prd.requirements.length, "requirement", "requirements")}), ${trdDoc.source} and ${count(models.length, "model", "models")} in the repo`,
  );
  const tables = await tableFacts(ctx, [issue.title, issue.description, prdDoc.markdown]);

  const input = { issueKey: issue.key, title: issue.title, kind: issue.kind, prd, tables, models, current };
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
  const names = best.layouts.map((l) => l.name).join(", ");
  await progress(
    `Saved the TRD draft (version ${saved.draft.version}) with ${count(best.layouts.length, "model layout", "model layouts")}: ${names}`,
    {
      draftVersion: saved.draft.version,
      models: best.layouts.map((l) => l.name),
    },
  );
  const left = best.problems.length;
  return {
    summary:
      left === 0
        ? `Drafted the TRD with ${count(best.layouts.length, "model", "models")} (${names}); every requirement has a test. Review it, then commit and approve the design.`
        : `Drafted the TRD with ${count(left, "problem", "problems")} to fix before approval: ${best.problems.slice(0, 2).join(" ")}`,
  };
};
