import {
  ballHolder,
  BOARD_COLUMNS,
  filterFromSearch,
  filterToSearch,
  groupByColumn,
  KIND_LABELS,
  matchesFilter,
  NO_FILTER,
  RISK_LABELS,
  RISK_TIERS,
  type BoardFilter,
} from "@grain/core/issues";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, type Epic, type Issue } from "../api.ts";
import { useMe } from "../useMe.ts";

/** Which policy version scored the issue (M5 task 9): the policy is read from the default branch only. */
function PolicyVersion({ policy }: { policy: Issue["riskPolicy"] }) {
  if (policy === undefined) return null;
  if (policy === null) return <div className="muted small">Risk not scored yet</div>;
  const when = new Date(policy.at).toLocaleDateString();
  if (policy.state !== "valid" || !policy.sha)
    return (
      <div className="human-text small" title={`Scored ${when}`}>
        Scored without a valid policy
      </div>
    );
  return (
    <div className="muted small" title={`Scored ${when} with ${policy.path} at blob ${policy.sha}`}>
      Policy <span className="mono">{policy.sha.slice(0, 7)}</span>
    </div>
  );
}

export default function Board() {
  const me = useMe();
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [epics, setEpics] = useState<Epic[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useSearchParams();
  const filter = filterFromSearch(search);
  const setFilter = (next: BoardFilter) => setSearch(filterToSearch(next), { replace: true });

  useEffect(() => {
    api
      .issues()
      .then(setIssues)
      .catch((err: unknown) => setError((err as Error).message));
    api
      .epics()
      .then(setEpics)
      .catch(() => setEpics([]));
  }, []);

  const waitingOnMe = useMemo(
    () =>
      (issues ?? []).filter(
        (i) => i.stage !== "done" && matchesFilter(i, { ...NO_FILTER, waitingOnMe: true }, me),
      ).length,
    [issues, me],
  );
  const columns = useMemo(
    () => groupByColumn((issues ?? []).filter((i) => matchesFilter(i, filter, me))),
    [issues, filter, me],
  );
  const filtered = filter.waitingOnMe || filter.epic !== null || filter.risk !== null;

  return (
    <main className="page wide">
      <div className="row board-toolbar">
        <h1 style={{ fontSize: 20, margin: 0 }}>Board</h1>
        <div className="row" role="group" aria-label="Filters">
          <button
            type="button"
            className="button"
            aria-pressed={!filtered}
            onClick={() => setFilter(NO_FILTER)}
          >
            All work
          </button>
          <button
            type="button"
            className="button waiting"
            aria-pressed={filter.waitingOnMe}
            onClick={() => setFilter({ ...filter, waitingOnMe: !filter.waitingOnMe })}
          >
            Waiting on me · {waitingOnMe}
          </button>
          <label className="sr-only" htmlFor="filter-epic">
            Epic
          </label>
          <select
            id="filter-epic"
            className="field"
            value={filter.epic ?? ""}
            onChange={(e) => {
              const v = e.target.value;
              setFilter({ ...filter, epic: v === "" ? null : v === "none" ? "none" : Number(v) });
            }}
          >
            <option value="">Epic: any</option>
            <option value="none">Epic: none</option>
            {epics.map((epic) => (
              <option key={epic.id} value={epic.id}>
                Epic: {epic.title}
              </option>
            ))}
          </select>
          <label className="sr-only" htmlFor="filter-risk">
            Risk
          </label>
          <select
            id="filter-risk"
            className="field"
            value={filter.risk ?? ""}
            onChange={(e) => setFilter({ ...filter, risk: (e.target.value || null) as BoardFilter["risk"] })}
          >
            <option value="">Risk: any</option>
            {RISK_TIERS.map((tier) => (
              <option key={tier} value={tier}>
                Risk: {RISK_LABELS[tier].replace(" risk", "").toLowerCase()}
              </option>
            ))}
          </select>
        </div>
        <div className="row legend" aria-label="Legend">
          <span className="row">
            <span className="dot agent" aria-hidden="true" /> Agent working
          </span>
          <span className="row">
            <span className="dot waiting" aria-hidden="true" /> Waiting on a person
          </span>
        </div>
        <Link to="/issues/new" className="button primary" style={{ marginLeft: "auto" }}>
          New issue
        </Link>
      </div>

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!issues && !error && <p className="muted">Loading…</p>}

      {issues && (
        <div className="board" role="list" aria-label="Lifecycle stages">
          {BOARD_COLUMNS.map((column) => {
            const cards = columns.get(column.stage) ?? [];
            return (
              <section
                key={column.stage}
                className="column"
                role="listitem"
                aria-labelledby={`col-${column.stage}`}
              >
                <header>
                  <div className="adlc">{column.adlcStage}</div>
                  <h2 id={`col-${column.stage}`}>
                    {column.name} <span className="muted count">{cards.length}</span>
                  </h2>
                  <div className="muted summary">{column.summary}</div>
                </header>
                <ul className="cards">
                  {cards.map((issue) => {
                    const holder = ballHolder(issue, me);
                    return (
                      <li key={issue.id}>
                        <Link to={`/issues/${issue.key}`} className="card">
                          <div className="row">
                            <span className="mono">{issue.key}</span>
                            <span className="tag">{KIND_LABELS[issue.kind]}</span>
                            <span className={`tag risk-${issue.riskTier}`}>
                              {RISK_LABELS[issue.riskTier]}
                            </span>
                          </div>
                          <PolicyVersion policy={issue.riskPolicy} />
                          <div className="card-title">{issue.title}</div>
                          {issue.epicTitle && <div className="muted small">Epic: {issue.epicTitle}</div>}
                          <div className={`holder ${holder.type}`}>
                            <span
                              className={`dot ${holder.type === "agent" ? "agent" : holder.type === "person" ? "waiting" : ""}`}
                              aria-hidden="true"
                            />
                            {holder.status}
                          </div>
                        </Link>
                      </li>
                    );
                  })}
                  {cards.length === 0 && (
                    <li className="muted small empty">{filtered ? "Nothing matches" : "Empty"}</li>
                  )}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </main>
  );
}
