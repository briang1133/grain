// Verify (M2, docs/design Verify): the quality gates in order with their state, the data diff and
// its effect on reported numbers, the dashboards' change lists and dev links (M4), a SQL box to check the data yourself, the evidence gate, and the
// agent runs behind it all. The gates' panels are the same as on the issue page.
import { RISK_LABELS, STAGE_LABELS } from "@grain/core/issues";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { api, ApiError, type AgentRun, type Issue } from "../api.ts";
import DashboardsPanel from "../components/DashboardsPanel.tsx";
import DiffPanel from "../components/DiffPanel.tsx";
import EvidencePanel from "../components/EvidencePanel.tsx";
import IssueTabs from "../components/IssueTabs.tsx";
import SqlBox from "../components/SqlBox.tsx";
import ImpactPanel from "../components/ImpactPanel.tsx";
import StandardsPanel from "../components/StandardsPanel.tsx";
import TestsPanel from "../components/TestsPanel.tsx";
import { verifyGates, type GateState, type VerifyGate } from "../verify-gates.ts";

const ACTIVE = new Set(["requested", "queued", "running"]);
const STATE: Record<GateState, { label: string; dot: string; text: string }> = {
  passed: { label: "Passed", dot: "ok", text: "ok-text" },
  review: { label: "Needs your eyes", dot: "waiting", text: "human-text" },
  failed: { label: "Needs a fix", dot: "failed", text: "error" },
  not_run: { label: "Not run", dot: "", text: "muted" },
};

const took = (run: AgentRun) => {
  if (!run.startedAt || !run.finishedAt) return "—";
  const s = Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000);
  return s < 120 ? `${s} s` : `${Math.round(s / 60)} min`;
};

export default function Verify() {
  const { key = "" } = useParams();
  const [issue, setIssue] = useState<Issue | null>(null);
  const [gates, setGates] = useState<VerifyGate[] | null>(null);
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [firstModel, setFirstModel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Changes when a run finishes or the evidence changes, so every panel reloads.
  const [finished, setFinished] = useState("");
  const [changes, setChanges] = useState(0);
  const seen = `${finished}|${changes}`;

  const load = useCallback(async () => {
    const [tests, diff, standards, sensitive, evidence] = await Promise.all([
      api.tests(key),
      api.diff(key),
      api.standards(key),
      api.sensitiveData(key),
      api.evidence(key),
    ]);
    setGates(verifyGates({ tests, diff, standards, sensitive, evidence }));
    // A table to query: a model or metric view, never a dashboard, which has no table of its own.
    setFirstModel(
      diff.run?.results[0]?.asset.name ??
        diff.run?.measures?.[0]?.asset.name ??
        tests.run?.results.find((r) => r.assetKind !== "dashboard")?.assetName ??
        null,
    );
  }, [key]);

  useEffect(() => {
    api
      .issue(key)
      .then(setIssue)
      .catch((err: unknown) => setError(err instanceof ApiError ? err.message : "Loading the issue failed."));
  }, [key]);

  useEffect(() => {
    load().catch((err: unknown) =>
      setError(err instanceof ApiError ? err.message : "Loading the gates failed."),
    );
  }, [load, seen]);

  // Follow the agent runs; when one finishes, reload the gates and panels.
  useEffect(() => {
    let stop = false;
    const poll = () =>
      api
        .agentRuns(key)
        .then(({ runs: list }) => {
          if (stop) return;
          setRuns(list);
          setFinished(
            list
              .filter((r) => !ACTIVE.has(r.status))
              .map((r) => r.id)
              .join(","),
          );
        })
        .catch(() => undefined);
    void poll();
    const timer = setInterval(() => void poll(), 10_000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [key]);

  if (error) {
    return (
      <main className="page">
        <p role="alert" className="error">
          {error}
        </p>
        <Link to="/">Back to the board</Link>
      </main>
    );
  }
  if (!issue) return <main className="page muted">Loading…</main>;

  return (
    <main className="page">
      <p className="muted">
        <Link to="/">Board</Link> / <Link to={`/issues/${issue.key}`}>{issue.key}</Link> / Verify
      </p>
      <div className="row" style={{ alignItems: "baseline" }}>
        <span className="mono">{issue.key}</span>
        <h1 style={{ fontSize: 20, margin: 0 }}>{issue.title}</h1>
      </div>
      <div className="row tags">
        <span className={`tag risk-${issue.riskTier}`}>{RISK_LABELS[issue.riskTier]}</span>
        <span className="tag">{STAGE_LABELS[issue.stage]}</span>
        {issue.branch && <span className="tag mono">{issue.branch}</span>}
      </div>
      <IssueTabs issueKey={issue.key} />

      <section className="panel verify-gates">
        <h2 style={{ fontSize: 15, margin: 0 }}>Quality gates</h2>
        <p className="muted small">
          Run in order by separate agents from the issue's Agents panel. Each leaves its findings here; the
          fix agent applies them one at a time so changes do not collide.
        </p>
        {gates ? (
          <ol className="gate-list">
            {gates.map((g) => (
              <li key={g.n} className="gate verify-gate" data-state={g.state}>
                <div className="row gate-head">
                  <span className="muted mono">{g.n}</span>
                  <strong>{g.name}</strong>
                  <span className={`gate-state ${STATE[g.state].text}`}>
                    {STATE[g.state].dot && (
                      <span className={`dot ${STATE[g.state].dot}`} aria-hidden="true" />
                    )}
                    {STATE[g.state].label}
                  </span>
                </div>
                <p className="small">{g.detail}</p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="muted">Loading…</p>
        )}
      </section>

      <DiffPanel issueKey={issue.key} refresh={seen} />
      <ImpactPanel issueKey={issue.key} refresh={seen} />
      <DashboardsPanel issueKey={issue.key} refresh={seen} onChange={() => setChanges((n) => n + 1)} />
      <SqlBox
        key={firstModel ?? ""}
        issueKey={issue.key}
        initial={firstModel ? `SELECT *\nFROM ${firstModel}\nLIMIT 20` : "SHOW TABLES"}
      />
      <TestsPanel issueKey={issue.key} refresh={seen} />
      <StandardsPanel issueKey={issue.key} refresh={seen} />
      <StandardsPanel issueKey={issue.key} refresh={seen} gate="sensitive" />
      <EvidencePanel issueKey={issue.key} refresh={seen} onChange={() => setChanges((n) => n + 1)} />

      <section className="panel run-details">
        <h2 style={{ fontSize: 15, margin: 0 }}>Run details</h2>
        {runs.length === 0 ? (
          <p className="muted">No agent has run on this issue yet.</p>
        ) : (
          <div className="table-scroll">
            <table className="diff-table">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Status</th>
                  <th>Started by</th>
                  <th>Requested</th>
                  <th>Took</th>
                  <th>Summary</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className="mono">{r.agent}</td>
                    <td className={r.status === "failed" ? "error" : ACTIVE.has(r.status) ? "" : "ok-text"}>
                      {r.status}
                    </td>
                    <td>{r.requestedBy}</td>
                    <td>{new Date(r.requestedAt).toLocaleString()}</td>
                    <td>{took(r)}</td>
                    <td className="small">{r.error ?? r.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small">
          Every agent action and every decision on the issue is in its{" "}
          <Link to={`/issues/${issue.key}/activity`}>Activity</Link> log.
        </p>
      </section>
    </main>
  );
}
