// The issue's audit log (issue #22): every human decision and every agent action, newest first.
import { describeEvent, eventDetail, type AuditEvent } from "@grain/core/issues";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { api, ApiError, type Issue } from "../api.ts";
import IssueTabs from "../components/IssueTabs.tsx";

type Who = "all" | "people" | "agents";

const WHO_LABELS: Record<Who, string> = { all: "Everything", people: "People", agents: "Agents" };

export default function Activity() {
  const { key = "" } = useParams();
  const [issue, setIssue] = useState<Issue | null>(null);
  const [who, setWho] = useState<Who>("all");
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    api
      .issue(key)
      .then(setIssue)
      .catch((err: unknown) => setError(err instanceof ApiError ? err.message : "Loading the issue failed."));
  }, [key]);

  useEffect(() => {
    setEvents(null);
    api
      .events(key, { who: who === "all" ? undefined : who })
      .then((page) => {
        setEvents(page.events);
        setMore(page.more);
      })
      .catch((err: unknown) =>
        setError(err instanceof ApiError ? err.message : "Loading the activity failed."),
      );
  }, [key, who]);

  const older = async () => {
    if (!events?.length) return;
    setLoading(true);
    try {
      const page = await api.events(key, { before: events.at(-1)!.id, who: who === "all" ? undefined : who });
      setEvents([...events, ...page.events]);
      setMore(page.more);
    } catch {
      setError("Loading older activity failed.");
    } finally {
      setLoading(false);
    }
  };

  if (error && !issue) {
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
        <Link to="/">Board</Link> / <Link to={`/issues/${issue.key}`}>{issue.key}</Link> / Activity
      </p>
      <div className="row" style={{ alignItems: "baseline" }}>
        <span className="mono">{issue.key}</span>
        <h1 style={{ fontSize: 20, margin: 0 }}>{issue.title}</h1>
      </div>
      <IssueTabs issueKey={issue.key} />

      <section className="panel" aria-labelledby="activity-title">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2 id="activity-title" style={{ fontSize: 15, margin: 0 }}>
            Audit log
          </h2>
          <div className="row" role="group" aria-label="Show">
            {(Object.keys(WHO_LABELS) as Who[]).map((w) => (
              <button
                key={w}
                type="button"
                className="button"
                aria-pressed={who === w}
                onClick={() => setWho(w)}
              >
                {WHO_LABELS[w]}
              </button>
            ))}
          </div>
        </div>
        <p className="small muted">
          Every human decision and every agent action on this issue, newest first. Entries cannot be changed
          or deleted.
        </p>
        {!events && <p className="muted">Loading…</p>}
        {events?.length === 0 && <p className="muted">Nothing yet.</p>}
        {events && events.length > 0 && (
          <ol className="audit">
            {events.map((e) => {
              const detail = eventDetail(e);
              return (
                <li key={e.id} className={`audit-${e.actorType}`}>
                  <time dateTime={e.at} className="small muted">
                    {new Date(e.at).toLocaleString()}
                  </time>
                  <div>
                    <span className={`actor ${e.actorType}`}>
                      {e.actorType === "agent" && <span className="dot agent" aria-hidden="true" />}
                      {e.actorType === "agent" ? `Agent ${e.actor}` : e.actor}
                    </span>{" "}
                    {describeEvent(e)}
                    {detail && <div className="small muted audit-detail">{detail}</div>}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        {more && (
          <button type="button" className="button" disabled={loading} onClick={() => void older()}>
            {loading ? "Loading…" : "Show older"}
          </button>
        )}
        {error && (
          <p role="alert" className="error small">
            {error}
          </p>
        )}
      </section>
    </main>
  );
}
