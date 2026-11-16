// The requirements agent on the PRD tab (issue #26, decision 48). A person starts it with the
// button; it drafts the PRD and asks questions, which people answer here. Answering and then
// redrafting writes the answers into the PRD. Blue marks the agent at work, always with words.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type AgentQuestion, type AgentRun } from "../api.ts";

const ACTIVE = new Set(["requested", "queued", "running"]);
const AGENT = "requirements";

function QuestionRow({
  issueKey,
  question,
  onSaved,
}: {
  issueKey: string;
  question: AgentQuestion;
  onSaved: (q: AgentQuestion) => void;
}) {
  const [editing, setEditing] = useState(question.answer === null);
  const [text, setText] = useState(question.answer ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = `answer-${question.id}`;

  const save = async () => {
    setBusy(true);
    try {
      onSaved(await api.answerQuestion(issueKey, question.id, text));
      setEditing(false);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Saving the answer failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="question">
      <p className="question-text">{question.question}</p>
      {editing ? (
        <>
          <label className="sr-only" htmlFor={id}>
            Your answer
          </label>
          <textarea
            id={id}
            rows={2}
            value={text}
            maxLength={4000}
            placeholder="Your answer"
            onChange={(e) => setText(e.target.value)}
          />
          <div className="row actions">
            <button
              type="button"
              className="button"
              disabled={busy || !text.trim()}
              onClick={() => void save()}
            >
              {busy ? "Saving…" : "Save answer"}
            </button>
            {question.answer !== null && (
              <button type="button" className="button" onClick={() => setEditing(false)}>
                Cancel
              </button>
            )}
          </div>
        </>
      ) : (
        <p className="small">
          <span className="muted">Answer by {question.answeredBy}:</span> {question.answer}{" "}
          <button type="button" className="link-button" onClick={() => setEditing(true)}>
            Change
          </button>
        </p>
      )}
      {error && (
        <p role="alert" className="error small">
          {error}
        </p>
      )}
    </li>
  );
}

export default function RequirementsAgentPanel({
  issueKey,
  blocked,
  onDrafted,
}: {
  issueKey: string;
  /** Why the agent cannot start right now (unsaved edits, for example), or null. */
  blocked: string | null;
  /** The agent saved a new draft: load it. */
  onDrafted: () => void;
}) {
  const [run, setRun] = useState<AgentRun | null>(null);
  const [runner, setRunner] = useState<string>("starting");
  const [questions, setQuestions] = useState<AgentQuestion[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const wasActive = useRef(false);

  const load = useCallback(async () => {
    try {
      const [agents, qs] = await Promise.all([api.agentRuns(issueKey), api.questions(issueKey)]);
      const latest = agents.runs.find((r) => r.agent === AGENT) ?? null;
      setRunner(
        agents.runner.state === "unavailable" ? `unavailable: ${agents.runner.reason}` : agents.runner.state,
      );
      setRun(latest);
      setQuestions(qs.filter((q) => q.agent === AGENT));
      const active = latest !== null && ACTIVE.has(latest.status);
      if (wasActive.current && !active && latest?.status === "succeeded") onDrafted();
      wasActive.current = active;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Loading the agent's state failed.");
    }
  }, [issueKey, onDrafted]);

  const active = run !== null && ACTIVE.has(run.status);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [active, load]);

  const open = questions.filter((q) => q.settledByRunId === null);
  const answered = open.filter((q) => q.answer !== null);
  const settled = questions.length - open.length;

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      setRun(await api.startAgent(issueKey, AGENT));
      wasActive.current = true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Starting the agent failed.");
    } finally {
      setStarting(false);
      void load();
    }
  };

  const label =
    answered.length > 0
      ? `Redraft with ${answered.length === 1 ? "your answer" : `${answered.length} answers`}`
      : run
        ? "Redraft with the agent"
        : "Draft with the agent";
  const why = blocked ?? (runner !== "ready" ? `The agent runner is ${runner}.` : null);

  return (
    <section className="requirements-agent" aria-labelledby="req-agent-heading">
      <h2 id="req-agent-heading">Requirements agent</h2>
      <p className="muted small">
        Drafts the PRD from the issue's description and the tables it names, and asks what it cannot tell. It
        saves a draft for you to edit; you commit and sign off.
      </p>
      <button
        type="button"
        className="button agent"
        disabled={starting || active || why !== null}
        onClick={() => void start()}
      >
        {starting ? "Starting…" : active ? "Working…" : label}
      </button>
      {why && !active && <p className="muted small">{why}</p>}
      {run && (
        <p
          className={`small ${active ? "agent-note" : run.status === "failed" ? "error" : "muted"}`}
          role="status"
        >
          {active && <span className="dot agent" aria-hidden="true" />}
          <span>
            {active
              ? `Working: ${run.summary || "starting"}`
              : run.status === "failed"
                ? `Failed: ${run.error ?? "no reason given"}`
                : run.summary}
          </span>
        </p>
      )}
      {error && (
        <p role="alert" className="error small">
          {error}
        </p>
      )}
      {open.length > 0 && (
        <>
          <h3 className="small" style={{ margin: "12px 0 4px" }}>
            Questions for you ({open.length - answered.length} open)
          </h3>
          <ul className="questions">
            {open.map((q) => (
              <QuestionRow
                key={q.id}
                issueKey={issueKey}
                question={q}
                onSaved={(saved) => setQuestions((list) => list.map((x) => (x.id === saved.id ? saved : x)))}
              />
            ))}
          </ul>
        </>
      )}
      {settled > 0 && (
        <p className="muted small">
          {settled} answered {settled === 1 ? "question is" : "questions are"} in the PRD's Questions settled.
        </p>
      )}
    </section>
  );
}
