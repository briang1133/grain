// The issue's dashboards on Verify (M4 tasks 6 and 7): for each dashboard the TRD specifies, a link
// to its dev dashboard in the workspace, and what the issue branch adds, removes and changes in it
// compared with the default branch, in plain language. Anything the spec asks for that the file
// does not do, and anything Grain's checks find, is listed first. When someone has edited the dev
// dashboard in the workspace's editor, the edit is listed with a button that pulls it into the
// branch (M4 task 9); the next build would otherwise replace it with the branch's file.
import { useEffect, useState } from "react";
import { api, ApiError, type DashboardsView } from "../api.ts";

const MARK = { added: "+", removed: "−", changed: "~" } as const;
const TONE = { added: "ok-text", removed: "error", changed: "human-text" } as const;

export default function DashboardsPanel({
  issueKey,
  refresh,
  onChange,
}: {
  issueKey: string;
  refresh?: unknown;
  onChange?: () => void;
}) {
  const [view, setView] = useState<DashboardsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pulling, setPulling] = useState<string | null>(null);
  const [pulled, setPulled] = useState<{ name: string; url: string } | null>(null);
  const [tick, setTick] = useState(0);

  const pull = (name: string) => {
    setPulling(name);
    setError(null);
    api
      .pullDashboard(issueKey, name)
      .then((r) => {
        setPulled({ name, url: r.url });
        setTick((n) => n + 1);
        onChange?.();
      })
      .catch((err: unknown) => setError(err instanceof ApiError ? err.message : "Pulling the edit failed."))
      .finally(() => setPulling(null));
  };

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
  }, [issueKey, refresh, tick]);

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
          {d.edited.length > 0 && (
            <div className="panel" style={{ display: "grid", gap: 6 }}>
              <p className="human-text small" style={{ margin: 0 }}>
                The dev dashboard was edited in the workspace. Compared with the file on the branch:
              </p>
              <ul className="small" style={{ listStyle: "none", paddingLeft: 0, margin: 0 }}>
                {d.edited.map((c) => (
                  <li key={`${c.what}:${c.key}:${c.change}`}>
                    <span className={`mono ${TONE[c.change]}`} aria-label={c.change}>
                      {MARK[c.change]}
                    </span>{" "}
                    {c.text}
                  </li>
                ))}
              </ul>
              <div className="row">
                <button type="button" disabled={pulling !== null} onClick={() => pull(d.name)}>
                  {pulling === d.name ? "Pulling…" : "Pull into the branch"}
                </button>
                <span className="muted small">
                  Commits the edit to the issue branch in your name. A rebuild without it would replace it.
                </span>
              </div>
            </div>
          )}
          {pulled?.name === d.name && d.edited.length === 0 && (
            <p className="ok-text small">
              Pulled into the branch.{" "}
              <a href={pulled.url} target="_blank" rel="noreferrer">
                The commit
              </a>
              . Run the test agent again to check it.
            </p>
          )}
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
