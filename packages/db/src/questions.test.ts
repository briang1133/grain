import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { requestRun } from "./agent-runs.ts";
import { agentAuthor, saveDraft } from "./documents.ts";
import { approveGate } from "./gates.ts";
import { createIssue } from "./issues.ts";
import { MIGRATIONS } from "./migrations/index.ts";
import { answerQuestion, askQuestions, gateApproved, listQuestions, settleQuestions } from "./questions.ts";
import { runMigrations, type SqlClient } from "./runner.ts";

const ANA = "ana@example.com";
let db: PGlite;
let client: SqlClient;
let issueId: number;

beforeEach(async () => {
  db = new PGlite();
  client = {
    query: async <T>(text: string, params?: unknown[]) => {
      if (params === undefined && text.includes(";")) {
        await db.exec(text);
        return { rows: [] as T[] };
      }
      return { rows: (await db.query<T>(text, params)).rows };
    },
  };
  await runMigrations(client, MIGRATIONS);
  issueId = (await createIssue(client, ANA, "acme/a", { title: "Mart", kind: "model" })).id;
});

const events = async (type: string) =>
  (
    await db.query<{ actor: string; payload: Record<string, unknown> }>(
      "select actor, payload from grain.event where type = $1 order by id",
      [type],
    )
  ).rows;

describe("agent questions", () => {
  it("records questions an agent asks, with one audit event listing them", async () => {
    const run = await requestRun(client, { issueId, agent: "requirements", requestedBy: ANA });
    const asked = await askQuestions(client, run, [
      "Median or average?",
      "  ",
      "Which month: service or adjudication?",
    ]);
    expect(asked.map((q) => [q.question, q.answer, q.agent])).toEqual([
      ["Median or average?", null, "requirements"],
      ["Which month: service or adjudication?", null, "requirements"],
    ]);
    expect(await events("agent.asked")).toEqual([
      {
        actor: "requirements",
        payload: {
          agent: "requirements",
          questions: ["Median or average?", "Which month: service or adjudication?"],
          recommendations: [null, null],
        },
      },
    ]);
  });

  it("keeps the recommendation of a decision the agent could not make alone (M5 task 6)", async () => {
    const run = await requestRun(client, { issueId, agent: "design", requestedBy: ANA });
    const [q] = await askQuestions(client, run, [
      { question: "Count voided claims?", recommendation: " Leave them out. " },
    ]);
    expect(q).toMatchObject({ question: "Count voided claims?", recommendation: "Leave them out." });
    expect((await events("agent.asked"))[0]!.payload).toMatchObject({ recommendations: ["Leave them out."] });
    await expect(
      askQuestions(client, run, [{ question: "Too long?", recommendation: "x".repeat(2001) }]),
    ).rejects.toThrow("recommendation is longer");
  });

  it("lets a person answer and change an answer until a run settles it", async () => {
    const run = await requestRun(client, { issueId, agent: "requirements", requestedBy: ANA });
    const [q] = await askQuestions(client, run, ["Median or average?"]);
    expect(await answerQuestion(client, ANA, issueId, q!.id, "Median")).toMatchObject({
      state: "answered",
      question: { answer: "Median", answeredBy: ANA },
    });
    expect(await answerQuestion(client, "ben@example.com", issueId, q!.id, "Median and p90")).toMatchObject({
      state: "answered",
      question: { answer: "Median and p90" },
    });
    expect((await events("question.answered")).map((e) => [e.actor, e.payload.answer])).toEqual([
      [ANA, "Median"],
      ["ben@example.com", "Median and p90"],
    ]);
    const later = await requestRun(client, { issueId, agent: "requirements", requestedBy: ANA });
    expect(await settleQuestions(client, later.id, [q!.id])).toBe(1);
    expect(await answerQuestion(client, ANA, issueId, q!.id, "Average")).toMatchObject({ state: "settled" });
    expect(await answerQuestion(client, ANA, issueId, 999, "x")).toEqual({ state: "not_found" });
    expect((await listQuestions(client, issueId))[0]).toMatchObject({
      answer: "Median and p90",
      settledByRunId: later.id,
    });
  });

  it("does not settle unanswered questions, and refuses empty answers and anonymous people", async () => {
    const run = await requestRun(client, { issueId, agent: "requirements", requestedBy: ANA });
    const [q] = await askQuestions(client, run, ["Open?"]);
    expect(await settleQuestions(client, run.id, [q!.id])).toBe(0);
    await expect(answerQuestion(client, ANA, issueId, q!.id, "   ")).rejects.toThrow(
      "An answer is 1 to 4000 characters.",
    );
    await expect(answerQuestion(client, "requirements", issueId, q!.id, "Yes")).rejects.toThrow("signed-in");
  });

  it("knows whether a gate is approved now", async () => {
    expect(await gateApproved(client, issueId, "prd_signoff")).toBe(false);
    await approveGate(client, issueId, "prd_signoff", ANA, "", { requirements: [] });
    expect(await gateApproved(client, issueId, "prd_signoff")).toBe(true);
  });

  it("lets an agent save a draft under its own name, but only people commit", async () => {
    expect(await saveDraft(client, agentAuthor("requirements"), issueId, "prd", 0, "# PRD")).toMatchObject({
      state: "saved",
      draft: { updatedBy: "agent:requirements" },
    });
    await expect(saveDraft(client, "agent:Not Valid", issueId, "prd", 1, "x")).rejects.toThrow(
      "identity or an agent",
    );
  });
});
