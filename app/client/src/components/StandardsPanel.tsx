// The newest standards check on an issue (issue #32): each place a changed model's code departs from
// a rule in the team's skills, by file and line, with the line it quotes and how to fix it, and what
// the fix agent did with it (decision 62). Shown once the standards agent has succeeded. An open
// finding waits on a person, so it is marked orange, with words; a fixed one is green, with its commit.
// The sensitive data scan (M5 task 7) leaves findings of the same shape and shows in the same panel.
import { useEffect, useState } from "react";
import { api, ApiError, type FindingView, type StandardsView } from "../api.ts";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Outcome({ handled }: { handled: FindingView["handled"] }) {
  if (!handled) return <span className="human-text small">Open</span>;
  if (handled.outcome === "applied")
    return (
      <span className="ok-text small">
        Fixed in <span className="mono">{handled.commitSha?.slice(0, 7)}</span>
      </span>
    );
  return <span className="human-text small">Skipped</span>;
}

function Finding({ finding }: { finding: FindingView }) {
  const fixed = finding.handled?.outcome === "applied";
  return (
    <li className="test-result finding">
      <div className="row">
        <span className={`dot ${fixed ? "ok" : "waiting"}`} aria-hidden="true" />
        <span className="mono">{finding.line === null ? finding.path : `line ${finding.line}`}</span>
        <span className="mono muted small">{finding.rule}</span>
        <Outcome handled={finding.handled} />
      </div>
      <p className="small">{finding.message}</p>
      {finding.quote && <p className="mono muted small finding-quote">{finding.quote}</p>}
      {finding.fix && !finding.handled && <p className="small">Fix: {finding.fix}</p>}
      {finding.handled?.outcome === "skipped" && (
        <p className="small muted">Skipped by the fix agent: {finding.handled.detail}</p>
      )}
    </li>
  );
}

const TEXT = {
  standards: {
    heading: "Standards",
    clean: "Meets every rule",
    load: "Loading the standards check failed.",
    again: "check the standards again",
  },
  sensitive: {
    heading: "Sensitive data",
    clean: "Nothing undeclared",
    load: "Loading the sensitive data scan failed.",
    again: "scan again",
  },
} as const;

export default function StandardsPanel({
  issueKey,
  refresh,
  gate = "standards",
}: {
  issueKey: string;
  refresh?: unknown;
  /** Which gate's findings: the standards check, or the sensitive data scan. */
  gate?: keyof typeof TEXT;
}) {
  const [view, setView] = useState<StandardsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const text = TEXT[gate];

  useEffect(() => {
    (gate === "sensitive" ? api.sensitiveData(issueKey) : api.standards(issueKey))
      .then((v) => {
        setView(v);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof ApiError ? err.message : text.load));
  }, [issueKey, refresh, gate, text.load]);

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
  const open = findings.filter((f) => !f.handled).length;
  const applied = findings.filter((f) => f.handled?.outcome === "applied").length;
  const skipped = findings.length - open - applied;

  const status =
    findings.length === 0
      ? text.clean
      : open > 0
        ? `${plural(open, "finding", "findings")} to fix`
        : `${applied} fixed${skipped > 0 ? `, ${skipped} skipped` : ""}: ${text.again}`;

  return (
    <section className="panel standards-panel" aria-labelledby={`${gate}-heading`}>
      <div className="row gate-head">
        <h2 id={`${gate}-heading`} style={{ fontSize: 15, margin: 0 }}>
          {text.heading}
        </h2>
        <span className={findings.length === 0 ? "ok-text" : "human-text"}>{status}</span>
      </div>
      {gate === "sensitive" ? (
        <p className="muted small">
          Scanned {new Date(at).toLocaleString()}: each changed model's column names, and the first 10,000
          rows the build made in the issue's dev schema. A model marked confidential or restricted has
          declared what it holds.
          {open > 0 &&
            " Mark the model confidential or restricted, or leave the column out, with the fix agent or on the issue's branch; then build and scan again. The evidence waits until a build scans clean."}
        </p>
      ) : (
        <p className="muted small">
          Checked {new Date(at).toLocaleString()} against the rules in the analytics repo's{" "}
          <span className="mono">.grain/skills/</span>, on its default branch.
          {open > 0 &&
            " Fix them with the fix agent, or on the issue's branch, then check the standards again."}
          {applied > 0 &&
            " The fix agent changed the code: run the tests again, compare with main, then check the standards again."}
        </p>
      )}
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
