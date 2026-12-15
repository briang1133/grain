// The newest standards check on an issue (issue #32): each place a changed model's code departs from
// a rule in the team's skills, by file and line, with the line it quotes and how to fix it. Shown once
// the standards agent has succeeded. Findings wait on a person, so they are marked orange, with words.
// The Verify page will show the same findings among its gates.
import { useEffect, useState } from "react";
import { api, ApiError, type FindingView, type StandardsView } from "../api.ts";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Finding({ finding }: { finding: FindingView }) {
  return (
    <li className="test-result finding">
      <div className="row">
        <span className="dot waiting" aria-hidden="true" />
        <span className="mono">{finding.line === null ? finding.path : `line ${finding.line}`}</span>
        <span className="mono muted small">{finding.rule}</span>
      </div>
      <p className="small">{finding.message}</p>
      {finding.quote && <p className="mono muted small finding-quote">{finding.quote}</p>}
      {finding.fix && <p className="small">Fix: {finding.fix}</p>}
    </li>
  );
}

export default function StandardsPanel({ issueKey, refresh }: { issueKey: string; refresh?: unknown }) {
  const [view, setView] = useState<StandardsView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .standards(issueKey)
      .then((v) => {
        setView(v);
        setError(null);
      })
      .catch((err: unknown) =>
        setError(err instanceof ApiError ? err.message : "Loading the standards check failed."),
      );
  }, [issueKey, refresh]);

  if (error)
    return (
      <section className="panel standards-panel">
        <p role="alert" className="error">
          {error}
        </p>
      </section>
    );
  if (!view?.run) return null;
  const { findings, at } = view.run;
  const files = [...new Set(findings.map((f) => f.path))];

  return (
    <section className="panel standards-panel" aria-labelledby="standards-heading">
      <div className="row gate-head">
        <h2 id="standards-heading" style={{ fontSize: 15, margin: 0 }}>
          Standards
        </h2>
        <span className={findings.length === 0 ? "ok-text" : "human-text"}>
          {findings.length === 0
            ? "Meets every rule"
            : `${plural(findings.length, "finding", "findings")} to fix`}
        </span>
      </div>
      <p className="muted small">
        Checked {new Date(at).toLocaleString()} against the rules in the analytics repo's{" "}
        <span className="mono">.grain/skills/</span>, on its default branch.
        {findings.length > 0 && " Fix them on the issue's branch, then check the standards again."}
      </p>
      {files.length > 0 && (
        <ul className="test-requirements">
          {files.map((path) => {
            const inFile = findings.filter((f) => f.path === path);
            return (
              <li key={path}>
                <div className="row">
                  <strong className="mono">{path}</strong>
                  <span className="muted small">{plural(inFile.length, "finding", "findings")}</span>
                </div>
                <ul className="test-results">
                  {inFile.map((f) => (
                    <Finding key={f.id} finding={f} />
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
