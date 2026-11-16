// Agent runs on an issue (issue #24). Blue marks an agent at work, always with words. A person can
// start the smoke agent to check that the runner works; later agents start from their stages.
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type AgentRun, type AgentRunner } from "../api.ts";

const ACTIVE = new Set(["requested", "queued", "running"]);

const STATUS: Record<AgentRun["status"], string> = {
  requested: "Starting",
  queued: "Waiting for compute",
  running: "Working",
  succeeded: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

const when = (iso: string) => new Date(iso).toLocaleString();

function seconds(run: AgentRun) {
  if (!run.finishedAt) return null;
  return Math.round((Date.parse(run.finishedAt) - Date.parse(run.requestedAt)) / 1000);
}

export default function AgentsPanel({ issueKey }: { issueKey: string }) {
  const [runner, setRunner] = useState<AgentRunner | null>(null);
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api.agentRuns(issueKey);
      setRunner(data.runner);
      setRuns(data.runs);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Loading agent runs failed.");
    }
  }, [issueKey]);

  const active = runs.some((r) => ACTIVE.has(r.status));
  useEffect(() => {
    void load();
  }, [load]);
  // Refresh while an agent is at work, or while the runner is still being set up.
  useEffect(() => {
    if (!active && runner?.state !== "starting") return;
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [active, runner?.state, load]);

  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.startAgent(issueKey, "smoke");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Starting the agent failed.");
    } finally {
      setBusy(false);
      await load();
    }
  };

  return (
    <section className="panel agents-panel" aria-labelledby="agents-heading">
      <div className="row gate-head">
        <h2 id="agents-heading" style={{ fontSize: 15, margin: 0 }}>
          Agents
        </h2>
        <button
          type="button"
          className="button agent"
          onClick={() => void check()}
          disabled={busy || active || runner?.state !== "ready"}
        >
          {busy ? "Starting…" : "Check the agent runner"}
        </button>
      </div>
      {runner?.state === "starting" && <p className="muted">The agent runner is starting.</p>}
      {runner?.state === "unavailable" && (
        <p role="alert" className="error">
          The agent runner is not available: {runner.reason}
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {runs.length === 0 ? (
        <p className="muted">No agent has run on this issue yet.</p>
      ) : (
        <ul className="agent-runs">
          {runs.slice(0, 5).map((run) => {
            const live = ACTIVE.has(run.status);
            const took = seconds(run);
            return (
              <li key={run.id} className="agent-run" data-status={run.status}>
                <div className="row">
                  <span
                    className={`dot ${live ? "agent" : run.status === "succeeded" ? "ok" : ""}`}
                    aria-hidden="true"
                  />
                  <strong>{run.agent} agent</strong>
                  <span className={live ? "agent-note" : run.status === "failed" ? "error" : "muted"}>
                    {STATUS[run.status]}
                    {took !== null && ` in ${took} s`}
                  </span>
                </div>
                {run.summary && <p className={live ? "agent-note" : undefined}>{run.summary}</p>}
                {run.error && <p className="error">{run.error}</p>}
                <p className="muted">
                  Asked by {run.requestedBy}, {when(run.requestedAt)}. Each step is in Activity.
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
