// The design agent on the TRD tab (issue #27, decision 51). A person starts it once the PRD is
// signed off; it drafts the TRD with a model layout per model, for an engineer to review, commit
// and approve. Blue marks the agent at work, always with words.
import { useCallback, useEffect, useState } from "react";
import { api, type AgentQuestion } from "../api.ts";
import AgentRunStatus from "./AgentRunStatus.tsx";
import QuestionRow from "./QuestionRow.tsx";
import { useAgentRun } from "./useAgentRun.ts";

export default function DesignAgentPanel({
  issueKey,
  blocked,
  onDrafted,
  refresh,
}: {
  issueKey: string;
  /** Why the agent cannot start right now (unsaved edits, for example), or null. */
  blocked: string | null;
  /** The agent saved a new draft: load it. */
  onDrafted: () => void;
  /** Changes when the gates may have changed. */
  refresh?: unknown;
}) {
  const [gates, setGates] = useState<{ signedOff: boolean; approved: boolean } | null>(null);
  const loadGates = useCallback(async () => {
    const { gates: list } = await api.gates(issueKey);
    const state = (g: string) => list.find((x) => x.gate === g)?.state === "approved";
    setGates({ signedOff: state("prd_signoff"), approved: state("approve_design") });
  }, [issueKey]);
  useEffect(() => {
    void loadGates().catch(() => setGates(null));
  }, [loadGates, refresh]);

  // Decisions the agent could not make alone (M5 task 6): design approval waits for the answers.
  const [questions, setQuestions] = useState<AgentQuestion[]>([]);
  const loadQuestions = useCallback(async () => {
    setQuestions((await api.questions(issueKey)).filter((q) => q.agent === "design"));
  }, [issueKey]);
  const state = useAgentRun(issueKey, "design", onDrafted, loadQuestions);
  const { run, runner, active, starting, start } = state;
  const open = questions.filter((q) => q.settledByRunId === null);
  const answered = open.filter((q) => q.answer !== null);

  const why =
    blocked ??
    (gates && !gates.signedOff
      ? "Sign off the PRD first: the design agent starts from a signed-off PRD."
      : gates?.approved
        ? "The design is approved. Clear the approval to redraft it."
        : runner !== "ready"
          ? `The agent runner is ${runner}.`
          : null);

  return (
    <section className="requirements-agent" aria-labelledby="design-agent-heading">
      <h2 id="design-agent-heading">Design agent</h2>
      <p className="muted small">
        Drafts the TRD from the signed-off PRD, with a model layout for each model and a test for every
        requirement. It saves a draft for you to review; you commit and approve the design.
      </p>
      <button
        type="button"
        className="button agent"
        disabled={starting || active || why !== null}
        onClick={() => void start()}
      >
        {starting
          ? "Starting…"
          : active
            ? "Working…"
            : answered.length > 0
              ? `Redraft with ${answered.length === 1 ? "your decision" : `${answered.length} decisions`}`
              : run
                ? "Redraft with the agent"
                : "Draft with the agent"}
      </button>
      {why && !active && <p className="muted small">{why}</p>}
      <AgentRunStatus state={state} />
      {open.length > 0 && (
        <>
          <h3 className="small" style={{ margin: "12px 0 4px" }}>
            Decisions for you ({open.length - answered.length} open)
          </h3>
          <p className="muted small">
            The agent could not make these alone. Design approval waits until each has an answer; the agent
            then redrafts the TRD with your decisions.
          </p>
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
    </section>
  );
}
