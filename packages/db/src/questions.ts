// Questions agents ask on an issue, and the answers people give (issue #26). Each change writes its
// audit event in the same statement.
import type { SqlClient } from "./runner.ts";

export interface AgentQuestion {
  id: number;
  issueId: number;
  agentRunId: number;
  agent: string;
  question: string;
  /** What the agent recommends, for a decision it could not make alone (M5 task 6); null for a clarifying question. */
  recommendation: string | null;
  answer: string | null;
  answeredBy: string | null;
  answeredAt: string | null;
  settledByRunId: number | null;
  createdAt: string;
}

interface QuestionRow {
  id: string | number;
  issue_id: string | number;
  agent_run_id: string | number;
  agent: string;
  question: string;
  recommendation: string | null;
  answer: string | null;
  answered_by: string | null;
  answered_at: Date | string | null;
  settled_by_run_id: string | number | null;
  created_at: Date | string;
}

const iso = (v: Date | string | null) =>
  v === null ? null : (v instanceof Date ? v : new Date(v)).toISOString();

const toQuestion = (r: QuestionRow): AgentQuestion => ({
  id: Number(r.id),
  issueId: Number(r.issue_id),
  agentRunId: Number(r.agent_run_id),
  agent: r.agent,
  question: r.question,
  recommendation: r.recommendation,
  answer: r.answer,
  answeredBy: r.answered_by,
  answeredAt: iso(r.answered_at),
  settledByRunId: r.settled_by_run_id === null ? null : Number(r.settled_by_run_id),
  createdAt: iso(r.created_at)!,
});

export const MAX_QUESTION = 1000;
export const MAX_ANSWER = 4000;
export const MAX_RECOMMENDATION = 2000;

/** A question to ask: a clarifying question, or a decision with what the agent recommends. */
export type QuestionToAsk = string | { question: string; recommendation?: string | null };

/** An agent asks questions during a run. One audit event lists them all, with any recommendations. */
export async function askQuestions(
  client: SqlClient,
  run: { id: number; issueId: number; agent: string },
  questions: QuestionToAsk[],
): Promise<AgentQuestion[]> {
  const asks = questions
    .map((q) => (typeof q === "string" ? { question: q, recommendation: null } : q))
    .map((q) => ({ question: q.question.trim(), recommendation: q.recommendation?.trim() || null }))
    .filter((q) => q.question !== "");
  if (asks.length === 0) return [];
  for (const q of asks) {
    if (q.question.length > MAX_QUESTION)
      throw new Error(`A question is longer than ${MAX_QUESTION} characters.`);
    if (q.recommendation && q.recommendation.length > MAX_RECOMMENDATION)
      throw new Error(`A recommendation is longer than ${MAX_RECOMMENDATION} characters.`);
  }
  const texts = asks.map((q) => q.question);
  const recommendations = asks.map((q) => q.recommendation);
  const { rows } = await client.query<QuestionRow>(
    `with q as (
       insert into grain.agent_question (issue_id, agent_run_id, agent, question, recommendation)
       select $1, $2, $3, t.question, t.recommendation
       from unnest($4::text[], $5::text[]) as t (question, recommendation)
       returning *
     ), ev as (
       insert into grain.event (issue_id, agent_run_id, actor_type, actor, type, payload)
       select $1, $2, 'agent', $3, 'agent.asked',
              jsonb_build_object('questions', to_jsonb($4::text[]), 'recommendations', to_jsonb($5::text[]), 'agent', $3)
     )
     select * from q order by id`,
    [run.issueId, run.id, run.agent, texts, recommendations],
  );
  return rows.map(toQuestion);
}

export async function listQuestions(client: SqlClient, issueId: number): Promise<AgentQuestion[]> {
  const { rows } = await client.query<QuestionRow>(
    "select * from grain.agent_question where issue_id = $1 order by id",
    [issueId],
  );
  return rows.map(toQuestion);
}

export type AnswerResult =
  | { state: "answered"; question: AgentQuestion }
  | { state: "not_found" }
  | { state: "settled"; question: AgentQuestion };

/**
 * A person answers, or changes an answer to, an open question. A question already written into the
 * document is settled: changing its answer then means editing the document.
 */
export async function answerQuestion(
  client: SqlClient,
  actor: string,
  issueId: number,
  questionId: number,
  answer: string,
): Promise<AnswerResult> {
  if (!/^[^\s@]+@[^\s@]+$/.test(actor)) throw new Error("A signed-in workspace identity is required.");
  const text = answer.trim();
  if (text.length < 1 || text.length > MAX_ANSWER)
    throw new Error(`An answer is 1 to ${MAX_ANSWER} characters.`);
  const { rows } = await client.query<QuestionRow>(
    `with q as (
       update grain.agent_question set answer = $4, answered_by = $3, answered_at = now()
       where id = $2 and issue_id = $1 and settled_by_run_id is null
       returning *
     ), ev as (
       insert into grain.event (issue_id, agent_run_id, actor_type, actor, type, payload)
       select q.issue_id, q.agent_run_id, 'user', $3, 'question.answered',
              jsonb_build_object('question_id', q.id, 'question', q.question, 'answer', q.answer)
       from q
     )
     select * from q`,
    [issueId, questionId, actor, text],
  );
  if (rows[0]) return { state: "answered", question: toQuestion(rows[0]) };
  const { rows: existing } = await client.query<QuestionRow>(
    "select * from grain.agent_question where id = $1 and issue_id = $2",
    [questionId, issueId],
  );
  return existing[0] ? { state: "settled", question: toQuestion(existing[0]) } : { state: "not_found" };
}

/** A run wrote these answered questions into the document. */
export async function settleQuestions(
  client: SqlClient,
  runId: number,
  questionIds: number[],
): Promise<number> {
  if (questionIds.length === 0) return 0;
  const { rows } = await client.query<{ id: string }>(
    `update grain.agent_question set settled_by_run_id = $1
     where id = any($2::bigint[]) and answer is not null and settled_by_run_id is null
     returning id`,
    [runId, questionIds],
  );
  return rows.length;
}

/** Whether a gate is approved now: its newest decision. */
export async function gateApproved(client: SqlClient, issueId: number, gate: string): Promise<boolean> {
  const { rows } = await client.query<{ decision: string }>(
    "select decision from grain.gate where issue_id = $1 and gate_type = $2 order by id desc limit 1",
    [issueId, gate],
  );
  return rows[0]?.decision === "approved";
}
