// One question an agent asked on an issue, with its answer (issue #26). A decision the agent could
// not make alone also shows what it recommends, and one button takes it (M5 task 6).
import { useState } from "react";
import { api, ApiError, type AgentQuestion } from "../api.ts";

export default function QuestionRow({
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

  const save = async (answer = text) => {
    setBusy(true);
    try {
      onSaved(await api.answerQuestion(issueKey, question.id, answer));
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
      {question.recommendation && (
        <p className="small">
          <span className="muted">The agent recommends:</span> {question.recommendation}
        </p>
      )}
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
            {question.recommendation && (
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void save(`Take the recommendation: ${question.recommendation}`)}
              >
                Take the recommendation
              </button>
            )}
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
