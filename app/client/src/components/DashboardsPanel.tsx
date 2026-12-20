// The issue's dashboards on Verify (M4 tasks 6 and 7): for each dashboard the TRD specifies, a link
// to its dev dashboard in the workspace, and what the issue branch adds, removes and changes in it
// compared with the default branch, in plain language. Anything the spec asks for that the file
// does not do, and anything Grain's checks find, is listed first.
import { useEffect, useState } from "react";
import { api, ApiError, type DashboardsView } from "../api.ts";

const MARK = { added: "+", removed: "−", changed: "~" } as const;
const TONE = { added: "ok-text", removed: "error", changed: "human-text" } as const;

export default function DashboardsPanel({ issueKey, refresh }: { issueKey: string; refresh?: unknown }) {
  const [view, setView] = useState<DashboardsView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .dashboards(issueKey)
      .then((v) => {
        setView(v);
        setError(null);
      })
      .catch((err: unknown) =>
        setError(err instanceof ApiError ? err.message : "Loading the dashboards failed."),
      );
  }, [issueKey, refresh]);

  if (!error && (!view || (view.dashboards.length === 0 && !view.warning))) return null;
  return (
    <section className="panel" aria-labelledby="dashboards-heading">
      <h2 id="dashboards-heading" style={{ fontSize: 15, margin: 0 }}>
        Dashboards
      </h2>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {view?.warning && <p className="human-text small">{view.warning}</p>}
      {view?.dashboards.map((d) => (
        <div key={d.name} style={{ display: "grid", gap: 6 }}>
          <div className="row" style={{ alignItems: "baseline" }}>
            <strong>{d.title}</strong>
            <span className="muted mono small">{d.path}</span>
          </div>
          <p className="small">
            {d.dev ? (
              d.dev.url ? (
                <a href={d.dev.url} target="_blank" rel="noreferrer">
                  Open the dev dashboard
                </a>
              ) : (
                <span>
                  The dev dashboard is <span className="mono">{d.dev.name}</span> in the workspace.
                </span>
              )
            ) : (
              <span className="muted">No dev dashboard yet. The build agent makes one.</span>
            )}{" "}
            <span className="muted">
              It reads the issue's dev schema with your own permissions, so you need to be in a reader group.
            </span>
          </p>
          {!d.onBranch ? (
            <p className="muted small">The file is not on the issue branch yet.</p>
          ) : (
            <>
              {[...d.unmet, ...d.problems].length > 0 && (
                <ul className="small error">
                  {[...d.unmet, ...d.problems].map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              )}
              <p className="muted small">
                {d.onMain ? "Compared with the default branch:" : "New in this issue:"}
              </p>
              {d.changes.length === 0 ? (
                <p className="muted small">No changes.</p>
              ) : (
                <ul className="small" style={{ listStyle: "none", paddingLeft: 0 }}>
                  {d.changes.map((c) => (
                    <li key={`${c.what}:${c.key}:${c.change}`}>
                      <span className={`mono ${TONE[c.change]}`} aria-label={c.change}>
                        {MARK[c.change]}
                      </span>{" "}
                      {c.text}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      ))}
    </section>
  );
}
