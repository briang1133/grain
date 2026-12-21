// Agent runs on an issue (issues #24, #29, #30, #31 and #32). Blue marks an agent at work, always
// with words. A person starts the build agent here once the design is approved, the test agent once
// a build has succeeded, the data diff once the tests pass, the standards check once the data diff
// has run and the fix agent once a check leaves findings open, and can start the smoke agent to check
// that the runner works. The requirements and design agents start from the PRD and TRD tabs.
import { LOCAL_AGENTS } from "@grain/core/agents/local";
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

export default function AgentsPanel({
  issueKey,
  refresh,
  onRuns,
  closed = false,
  hasPullRequest = false,
}: {
  issueKey: string;
  refresh?: unknown;
  /** The issue is done: its dev build can be removed (decision 64). */
  closed?: boolean;
  /** The issue's pull request is open: the reviewer can comment on it (decision 66). */
  hasPullRequest?: boolean;
  /** Hears the runs each time they load, newest first. */
  onRuns?: (runs: AgentRun[]) => void;
}) {
  const [runner, setRunner] = useState<AgentRunner | null>(null);
  const [runs, setRuns] = useState<AgentRun[]>([]);
  // Until the first load, the panel must not say that no agent has run.
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [designApproved, setDesignApproved] = useState<boolean | null>(null);
  useEffect(() => {
    api
      .gates(issueKey)
      .then(({ gates }) =>
        setDesignApproved(gates.find((g) => g.gate === "approve_design")?.state === "approved"),
      )
      .catch(() => setDesignApproved(null));
  }, [issueKey, refresh]);

  const load = useCallback(async () => {
    try {
      const data = await api.agentRuns(issueKey);
      setRunner(data.runner);
      setRuns(data.runs);
      setLoaded(true);
      onRuns?.(data.runs);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Loading agent runs failed.");
    }
  }, [issueKey, onRuns]);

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

  // The test agent tests the latest build, so it waits for one that succeeded.
  const latestBuild = runs.find((r) => r.agent === "build");
  const built = latestBuild?.status === "succeeded";

  // The data diff waits for tests that pass; the server says why it cannot start yet (null: it can).
  // Asked again whenever a run finishes.
  const [diffBlocked, setDiffBlocked] = useState<string | null | undefined>(undefined);
  const lastFinished = runs.find((r) => !ACTIVE.has(r.status))?.id ?? 0;
  useEffect(() => {
    api
      .diff(issueKey)
      .then((v) => setDiffBlocked(v.blocked))
      .catch(() => setDiffBlocked(undefined));
  }, [issueKey, refresh, lastFinished]);

  // The standards check comes after the data diff, as Verify's gates run in order (decision 61).
  // The fix agent works once a check has left findings open (decision 62).
  const [standardsBlocked, setStandardsBlocked] = useState<string | null | undefined>(undefined);
  const [fixBlocked, setFixBlocked] = useState<string | null | undefined>(undefined);
  // The sensitive data scan also comes after the data diff (M5 task 7).
  const [scanBlocked, setScanBlocked] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    api
      .sensitiveData(issueKey)
      .then((v) => setScanBlocked(v.blocked))
      .catch(() => setScanBlocked(undefined));
  }, [issueKey, refresh, lastFinished]);
  useEffect(() => {
    api
      .standards(issueKey)
      .then((v) => {
        setStandardsBlocked(v.blocked);
        setFixBlocked(v.fixBlocked);
      })
      .catch(() => {
        setStandardsBlocked(undefined);
        setFixBlocked(undefined);
      });
  }, [issueKey, refresh, lastFinished]);

  const start = async (agent: string) => {
    setBusy(agent);
    setError(null);
    try {
      await api.startAgent(issueKey, agent);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Starting the agent failed.");
    } finally {
      setBusy(null);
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
          onClick={() => void start("build")}
          disabled={busy !== null || active || runner?.state !== "ready" || designApproved !== true}
        >
          {busy === "build" ? "Starting…" : "Build with the agent"}
        </button>
        <button
          type="button"
          className="button agent"
          onClick={() => void start("test")}
          disabled={busy !== null || active || runner?.state !== "ready" || designApproved !== true || !built}
        >
          {busy === "test" ? "Starting…" : "Run the tests"}
        </button>
        <button
          type="button"
          className="button agent"
          onClick={() => void start("data-diff")}
          disabled={busy !== null || active || runner?.state !== "ready" || diffBlocked !== null}
        >
          {busy === "data-diff" ? "Starting…" : "Compare with main"}
        </button>
        <button
          type="button"
          className="button agent"
          title="Checks each changed model's files against the rules in the analytics repo's .grain/skills/."
          onClick={() => void start("standards")}
          disabled={busy !== null || active || runner?.state !== "ready" || standardsBlocked !== null}
        >
          {busy === "standards" ? "Starting…" : "Check the standards"}
        </button>
        <button
          type="button"
          className="button agent"
          title="Looks for personal data in each changed model not marked confidential or restricted: column names, and the rows the build made."
          onClick={() => void start("sensitive-data")}
          disabled={busy !== null || active || runner?.state !== "ready" || scanBlocked !== null}
        >
          {busy === "sensitive-data" ? "Starting…" : "Scan for sensitive data"}
        </button>
        <button
          type="button"
          className="button agent"
          title="Applies the open findings one at a time, each as one small commit on the issue's branch."
          onClick={() => void start("fix")}
          disabled={busy !== null || active || runner?.state !== "ready" || fixBlocked !== null}
        >
          {busy === "fix" ? "Starting…" : "Fix the findings"}
        </button>
        <button
          type="button"
          className="button"
          onClick={() => void start("smoke")}
          disabled={busy !== null || active || runner?.state !== "ready"}
        >
          {busy === "smoke" ? "Starting…" : "Check the agent runner"}
        </button>
        <button
          type="button"
          className="button"
          title="Tries to write to prod and to merge into the analytics repo's default branch, as the agents' identities. Both must be refused."
          onClick={() => void start("guardrails")}
          disabled={busy !== null || active || runner?.state !== "ready"}
        >
          {busy === "guardrails" ? "Starting…" : "Check the guardrails"}
        </button>
        {/* A fork's own agents (docs/upgrade.md). */}
        {LOCAL_AGENTS.map((agent) => (
          <button
            key={agent.name}
            type="button"
            className="button agent"
            onClick={() => void start(agent.name)}
            disabled={busy !== null || active || runner?.state !== "ready"}
          >
            {busy === agent.name ? "Starting…" : agent.button}
          </button>
        ))}
        {hasPullRequest && (
          <button
            type="button"
            className="button agent"
            title="Reads the pull request's changes against the signed-off requirements and the evidence, and leaves a first review as comments. It never approves or merges."
            onClick={() => void start("reviewer")}
            disabled={busy !== null || active || runner?.state !== "ready"}
          >
            {busy === "reviewer" ? "Starting…" : "Review the pull request"}
          </button>
        )}
        {closed && (
          <button
            type="button"
            className="button agent"
            title="Removes the issue's dev pipelines and dev schemas. Grain does this when the issue moves to Done; use this if that did not finish."
            onClick={() => void start("cleanup")}
            disabled={busy !== null || active || runner?.state !== "ready"}
          >
            {busy === "cleanup" ? "Starting…" : "Remove the dev build"}
          </button>
        )}
      </div>
      {designApproved === false && (
        <p className="muted small">
          The build agent writes the pipeline SQL from the TRD's model layouts, commits it to the issue's
          branch and builds it in the issue's dev schema, once the design is approved.
        </p>
      )}
      {designApproved === true && !built && !active && (
        <p className="muted small">
          {latestBuild
            ? "The latest build did not succeed. Build again before running the tests."
            : "Once the build agent has built the models, the test agent runs their tests in the issue's dev schema and maps each to a requirement."}
        </p>
      )}
      {built && !active && diffBlocked && <p className="muted small">Compare with main: {diffBlocked}</p>}
      {built && !active && !diffBlocked && standardsBlocked && (
        <p className="muted small">Check the standards: {standardsBlocked}</p>
      )}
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
      {!loaded ? (
        error ? null : (
          <p className="muted">Loading agent runs…</p>
        )
      ) : runs.length === 0 ? (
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
