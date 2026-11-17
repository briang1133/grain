// An agent run's state in one line: blue while it works, red when it failed, always with words.
import type { AgentRunState } from "./useAgentRun.ts";

export default function AgentRunStatus({ state }: { state: AgentRunState }) {
  const { run, active, error } = state;
  return (
    <>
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
    </>
  );
}
