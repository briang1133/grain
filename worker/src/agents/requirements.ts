// The requirements agent (issue #26): drafts the issue's PRD from its intake text and asks the
// requester clarifying questions. It writes a draft, never a commit: the requester edits, commits
// and signs off. It does not touch a signed-off PRD, and never overwrites a change a person made
// while it was working.
import { randomBytes } from "node:crypto";
import {
  draftPrdPrompt,
  newQuestions,
  emptyPrd,
  parsePrd,
  readPrdDraft,
  renderPrd,
  specPath,
  type Prd,
  type PrdDraft,
} from "@grain/core/documents";
import { issueBranch } from "@grain/core/issues";
import {
  agentAuthor,
  askQuestions,
  gateApproved,
  getDraft,
  listQuestions,
  saveDraft,
  settleQuestions,
} from "@grain/db";
import { addColumnValues, namedTables } from "./tables.ts";
import { runStatement, warehouseId } from "@grain/engine-lakeflow";
import type { AgentCode } from "./types.ts";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const requirementsAgent: AgentCode = async ({
  run,
  issue,
  config,
  db,
  model,
  specs,
  workspace,
  progress,
  definition,
}) => {
  await progress(`Loaded the ${definition.name} agent's definition from the analytics repo`);
  if (!model)
    throw new Error("No model is configured for the app, so the requirements agent cannot draft. See Setup.");
  if (await gateApproved(db, issue.id, "prd_signoff")) {
    throw new Error("The PRD is signed off, so the agent will not redraft it. Withdraw the sign-off first.");
  }

  // The PRD as it stands: the saved draft, else the file on the issue's branch, else empty.
  const path = specPath(config.paths.specs, issue.key, "prd");
  const draft = await getDraft(db, issue.id, "prd");
  let current: Prd = emptyPrd();
  let baseBlobSha: string | null = null;
  let source = "an empty PRD";
  if (draft) {
    current = parsePrd(draft.content).prd;
    source = `the PRD draft (version ${draft.version})`;
  } else {
    const git = await specs.readFile(path, issue.branch ?? issueBranch(issue.key));
    if (git) {
      current = parsePrd(git.content).prd;
      baseBlobSha = git.sha;
      source = `${path} on the issue's branch`;
    }
  }
  const questions = await listQuestions(db, issue.id);
  const answered = questions.filter((q) => q.answer !== null && q.settledByRunId === null);
  const open = questions.filter((q) => q.answer === null && q.settledByRunId === null);
  await progress(
    `Read the request, ${source}, ${answered.length} new ${answered.length === 1 ? "answer" : "answers"} and ${open.length} open ${open.length === 1 ? "question" : "questions"}`,
  );

  const tables = await namedTables(workspace, config, [
    issue.title,
    issue.description,
    renderPrd(current, issue.key, issue.title),
    ...answered.map((q) => q.answer!),
  ]);
  if (tables.length > 0) {
    // The values of short text columns, so the model uses real ones (decision 49).
    let valued = 0;
    try {
      const id = await warehouseId(workspace, config.analytical.warehouse);
      // Table names are full, so the default schema only has to be one the agents may use.
      const prod = config.analytical.environments.prod;
      valued = await addColumnValues(
        {
          query: async (sql) =>
            (
              await runStatement(
                workspace,
                sleep,
                id,
                { catalog: prod.catalog, schema: prod.schema ?? "default" },
                sql,
                120_000,
              )
            ).rows,
        },
        tables,
      );
    } catch {
      // No warehouse for the agents: draft from names alone.
    }
    await progress(
      `Looked up ${tables.map((t) => t.name).join(", ")} in Unity Catalog${valued > 0 ? `, with the values of ${valued} short text ${valued === 1 ? "column" : "columns"}` : ""}`,
      { tables: tables.map((t) => t.name), valuedColumns: valued },
    );
  }

  const prompt = draftPrdPrompt(
    {
      issueKey: issue.key,
      title: issue.title,
      kind: issue.kind,
      description: issue.description,
      current,
      answered: answered.map((q) => ({ id: q.id, question: q.question, answer: q.answer! })),
      open: open.map((q) => q.question),
      tables,
    },
    randomBytes(9).toString("hex"),
  );
  let result: PrdDraft | null = null;
  let lastError = "";
  for (let attempt = 1; attempt <= 2 && !result; attempt++) {
    const reply = await model.complete(
      attempt === 1
        ? prompt
        : {
            ...prompt,
            user: `${prompt.user}\n\nYour previous reply could not be used (${lastError}). Reply with the JSON object only.`,
          },
    );
    const read = readPrdDraft(reply.text, current);
    await progress(
      read.ok
        ? `The model (${reply.model}) drafted the PRD`
        : `The model's reply could not be used: ${read.error}`,
      { model: reply.model, attempt },
    );
    if (read.ok) result = read.draft;
    else lastError = read.error;
  }
  if (!result) throw new Error(`The model did not give a usable PRD after two tries: ${lastError}`);

  const markdown = renderPrd(result.prd, issue.key, issue.title);
  const saved = await saveDraft(
    db,
    agentAuthor(run.agent),
    issue.id,
    "prd",
    draft?.version ?? 0,
    markdown,
    baseBlobSha,
  );
  if (saved.state === "conflict") {
    throw new Error(
      "Someone changed the PRD while the agent was drafting. Nothing was overwritten; run the agent again.",
    );
  }
  await progress(
    `Saved the PRD draft (version ${saved.draft.version}) with ${result.prd.requirements.length} requirements`,
    {
      draftVersion: saved.draft.version,
      requirements: result.prd.requirements.map((r) => r.id),
    },
  );

  const settled = await settleQuestions(
    db,
    run.id,
    answered.map((q) => q.id),
  );
  const asked = await askQuestions(
    db,
    run,
    newQuestions(
      result.questions,
      open.map((q) => q.question),
    ),
  );
  if (asked.length > 0)
    await progress(`Asked ${asked.length} ${asked.length === 1 ? "question" : "questions"} on the PRD tab`);

  const parts = [
    `Drafted the PRD with ${count(result.prd.requirements.length, "requirement", "requirements")}`,
  ];
  if (settled > 0) parts.push(`recorded ${settled} ${settled === 1 ? "answer" : "answers"}`);
  parts.push(
    asked.length > 0
      ? `asked ${asked.length} ${asked.length === 1 ? "question" : "questions"}`
      : "no questions left",
  );
  return { summary: `${parts.join(", ")}. Review it, then commit and sign off.` };
};
