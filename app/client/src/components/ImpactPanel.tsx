// "Who will see different numbers" on Verify (M5 task 8): the models, metric views and dashboards that
// read what the issue changes, from the lineage its risk score used, each with how it reads the change
// and whether the latest data diff shows its numbers moving. Orange marks what will change for people.
import { useEffect, useState } from "react";
import { api, ApiError } from "../api.ts";
import { impactRows, impactSummary, type ImpactRow, type ReaderFact } from "../impact.ts";

const KIND = { model: "Model", metric_view: "Metric view", dashboard: "Dashboard" } as const;
const STATE = {
  different: { dot: "waiting", text: "Will see different numbers" },
  unknown: { dot: "idle", text: "May see different numbers" },
  new: { dot: "idle", text: "Reads something new" },
  same: { dot: "ok", text: "Same numbers" },
} as const;

export default function ImpactPanel({ issueKey, refresh }: { issueKey: string; refresh?: unknown }) {
  const [rows, setRows] = useState<ImpactRow[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.risk(issueKey), api.diff(issueKey)])
      .then(([risk, diff]) => {
        setError(null);
        const readers = risk.score?.facts?.readers as ReaderFact[] | undefined;
        if (!risk.score) {
          setRows(null);
          setNote("Score the issue's risk to see what reads what it changes.");
        } else if (!readers) {
          setRows(null);
          setNote("The risk was scored before Grain kept who reads what. Score it again on the issue page.");
        } else {
          setRows(impactRows(readers, diff));
          setNote(null);
        }
      })
      .catch((err: unknown) =>
        setError(err instanceof ApiError ? err.message : "Loading who reads this change failed."),
      );
  }, [issueKey, refresh]);

  return (
    <section className="panel impact-panel" aria-labelledby="impact-heading">
      <div className="row gate-head">
        <h2 id="impact-heading" style={{ fontSize: 15, margin: 0 }}>
          Who will see different numbers
        </h2>
        {rows && (
          <span className={rows.some((r) => r.state === "different") ? "human-text" : "muted"}>
            {impactSummary(rows)}
          </span>
        )}
      </div>
      <p className="muted small">
        What reads the models and metric views this issue changes, in the repo on main and on the issue's
        branch, from the lineage of the latest risk score. Whether numbers change comes from the latest data
        diff.
      </p>
      {error && (
        <p role="alert" className="error small">
          {error}
        </p>
      )}
      {note && <p className="small">{note}</p>}
      {rows && rows.length > 0 && (
        <ul className="test-results">
          {rows.map((r) => (
            <li key={`${r.kind}:${r.name}`} className="test-result">
              <div className="row">
                <span className={`dot ${STATE[r.state].dot}`} aria-hidden="true" />
                <span className="muted small">{KIND[r.kind]}</span>
                <span className="mono">{r.name}</span>
                <span className={r.state === "different" ? "human-text small" : "muted small"}>
                  {STATE[r.state].text}
                </span>
              </div>
              <p className="small">{r.why}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
