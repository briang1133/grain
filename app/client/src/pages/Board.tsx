import { KIND_LABELS, RISK_LABELS, STAGE_LABELS } from "@grain/core/issues";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, type Issue } from "../api.ts";

// A plain list of issues. The six stage columns and filters replace it in issue #14.
export default function Board() {
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .issues()
      .then(setIssues)
      .catch((err: unknown) => setError((err as Error).message));
  }, []);

  return (
    <main className="page">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h1 style={{ fontSize: 20 }}>Board</h1>
        <Link to="/issues/new" className="button primary">
          New issue
        </Link>
      </div>
      <div className="panel">
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {!issues && !error && <p className="muted">Loading…</p>}
        {issues?.length === 0 && <p>No issues yet.</p>}
        {issues && issues.length > 0 && (
          <ul className="issue-list">
            {issues.map((issue) => (
              <li key={issue.id}>
                <Link to={`/issues/${issue.key}`}>
                  <span className="mono">{issue.key}</span>
                  <span className="issue-title">{issue.title}</span>
                  <span className="tag">{KIND_LABELS[issue.kind]}</span>
                  <span className={`tag risk-${issue.riskTier}`}>{RISK_LABELS[issue.riskTier]}</span>
                  <span className="muted">{STAGE_LABELS[issue.stage]}</span>
                  <span className="muted">{issue.owner ?? "Unassigned"}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
