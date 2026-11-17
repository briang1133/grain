// The design agent on the TRD tab (issue #27, decision 51). A person starts it once the PRD is
// signed off; it drafts the TRD with a model layout per model, for an engineer to review, commit
// and approve. Blue marks the agent at work, always with words.
import { useCallback, useEffect, useState } from "react";
import { api } from "../api.ts";
import AgentRunStatus from "./AgentRunStatus.tsx";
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

  const state = useAgentRun(issueKey, "design", onDrafted);
  const { run, runner, active, starting, start } = state;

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
            : run
              ? "Redraft with the agent"
              : "Draft with the agent"}
      </button>
      {why && !active && <p className="muted small">{why}</p>}
      <AgentRunStatus state={state} />
    </section>
  );
}
