// The PRD screen (issue #16): edit each section in place and save the draft to Lakebase.
import {
  nextRequirementId,
  PRD_PROSE_HINTS,
  PRD_SECTIONS,
  type Prd as PrdData,
  type PrdProseKey,
  type Requirement,
} from "@grain/core/documents";
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { api, ApiError, type Issue, type PrdView } from "../api.ts";
import IssueTabs from "../components/IssueTabs.tsx";

const same = (a: PrdData, b: PrdData) => JSON.stringify(a) === JSON.stringify(b);

export default function Prd() {
  const { key = "" } = useParams();
  const [issue, setIssue] = useState<Issue | null>(null);
  const [view, setView] = useState<PrdView | null>(null);
  const [prd, setPrd] = useState<PrdData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<PrdView | null>(null);
  const [saving, setSaving] = useState(false);
  // IDs ever shown in this session, so a removed requirement's ID is not handed out again.
  const [seenIds, setSeenIds] = useState<string[]>([]);

  useEffect(() => {
    Promise.all([api.issue(key), api.prd(key)])
      .then(([i, v]) => {
        setIssue(i);
        setView(v);
        setPrd(v.prd);
        setSeenIds(v.prd.requirements.map((r) => r.id));
      })
      .catch((err: unknown) => setError(err instanceof ApiError ? err.message : "Loading the PRD failed."));
  }, [key]);

  const dirty = Boolean(view && prd && !same(view.prd, prd));
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const problemsAt = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const p of view?.problems ?? []) map.set(p.at, [...(map.get(p.at) ?? []), p.message]);
    return map;
  }, [view]);

  if (error && !view) {
    return (
      <main className="page">
        <p role="alert" className="error">
          {error}
        </p>
        <Link to="/">Back to the board</Link>
      </main>
    );
  }
  if (!issue || !view || !prd) return <main className="page muted">Loading…</main>;

  const save = async (version: number) => {
    setSaving(true);
    try {
      const saved = await api.savePrd(issue.key, version, prd);
      setView(saved);
      setPrd(saved.prd);
      setConflict(null);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.current) setConflict(err.current as PrdView);
      setError(err instanceof ApiError ? err.message : "Saving the PRD failed.");
    } finally {
      setSaving(false);
    }
  };

  const setSection = (k: PrdProseKey, value: string) => setPrd({ ...prd, [k]: value });
  const setRequirement = (index: number, patch: Partial<Requirement>) =>
    setPrd({ ...prd, requirements: prd.requirements.map((r, i) => (i === index ? { ...r, ...patch } : r)) });
  const addRequirement = () => {
    const id = nextRequirementId([...prd.requirements, ...seenIds.map((s) => ({ id: s }))]);
    setSeenIds([...seenIds, id]);
    setPrd({ ...prd, requirements: [...prd.requirements, { id, text: "", acceptance: "", notes: "" }] });
  };
  const errors = view.problems.filter((p) => p.severity === "error");

  return (
    <main className="page wide doc-page">
      <p className="muted">
        <Link to="/">Board</Link> / <Link to={`/issues/${issue.key}`}>{issue.key}</Link> / PRD
      </p>
      <div className="row" style={{ alignItems: "baseline" }}>
        <span className="mono">{issue.key}</span>
        <h1 style={{ fontSize: 20, margin: 0 }}>{issue.title}</h1>
      </div>
      <IssueTabs issueKey={issue.key} />

      <div className="doc-layout">
        <article className="panel doc" aria-label="PRD">
          <div className="row doc-bar">
            <span className="mono">{view.path}</span>
            <span className="muted small" role="status">
              {dirty
                ? "Unsaved changes"
                : view.draft
                  ? `Draft saved by ${view.draft.updatedBy}, ${new Date(view.draft.updatedAt).toLocaleString()}. Not committed yet.`
                  : "New PRD. Nothing saved yet."}
            </span>
            <button
              type="button"
              className="button primary"
              style={{ marginLeft: "auto" }}
              disabled={!dirty || saving || Boolean(conflict)}
              onClick={() => void save(view.draft?.version ?? 0)}
            >
              {saving ? "Saving…" : "Save draft"}
            </button>
          </div>

          {conflict && (
            <div role="alert" className="conflict">
              <p>
                {conflict.draft?.updatedBy ?? "Someone"} saved this PRD after you opened it. Your changes are
                still on screen.
              </p>
              <div className="row">
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    setView(conflict);
                    setPrd(conflict.prd);
                    setConflict(null);
                    setError(null);
                  }}
                >
                  Discard mine, show theirs
                </button>
                <button
                  type="button"
                  className="button"
                  onClick={() => void save(conflict.draft?.version ?? 0)}
                >
                  Save mine over theirs
                </button>
              </div>
            </div>
          )}
          {error && !conflict && (
            <p role="alert" className="error">
              {error}
            </p>
          )}

          {PRD_SECTIONS.map(({ key: k, heading }) =>
            k === "requirements" ? (
              <section key={k} className="doc-section" aria-labelledby="sec-requirements">
                <h2 id="sec-requirements">{heading}</h2>
                <p className="muted small">
                  Each requirement has an ID. The TRD must cover every ID, and every test points back to one.
                  IDs are never reused.
                </p>
                <ol className="requirements">
                  {prd.requirements.map((r, i) => (
                    <li key={r.id} className="requirement">
                      <span className="req-id mono">{r.id}</span>
                      <div className="req-fields">
                        <label className="sr-only" htmlFor={`req-${r.id}-text`}>
                          {r.id} requirement
                        </label>
                        <input
                          id={`req-${r.id}-text`}
                          className="field"
                          placeholder="What must be true"
                          value={r.text}
                          maxLength={1000}
                          onChange={(e) => setRequirement(i, { text: e.target.value })}
                        />
                        <label className="small muted" htmlFor={`req-${r.id}-acceptance`}>
                          Accepted when
                        </label>
                        <input
                          id={`req-${r.id}-acceptance`}
                          className="field"
                          placeholder="How a person or a test can tell it is met"
                          value={r.acceptance}
                          maxLength={2000}
                          onChange={(e) => setRequirement(i, { acceptance: e.target.value })}
                        />
                        {r.notes && <p className="small muted notes">{r.notes}</p>}
                        {problemsAt.get(r.id)?.map((m) => (
                          <p key={m} className="small problem">
                            {m}
                          </p>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="button"
                        aria-label={`Remove ${r.id}`}
                        onClick={() =>
                          setPrd({ ...prd, requirements: prd.requirements.filter((_, j) => j !== i) })
                        }
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ol>
                <button type="button" className="button" onClick={addRequirement}>
                  Add requirement
                </button>
              </section>
            ) : (
              <section key={k} className="doc-section" aria-labelledby={`sec-${k}`}>
                <h2 id={`sec-${k}`}>
                  <label htmlFor={`field-${k}`}>{heading}</label>
                </h2>
                <p className="muted small" id={`hint-${k}`}>
                  {PRD_PROSE_HINTS[k]}
                </p>
                <textarea
                  id={`field-${k}`}
                  className="field prose"
                  rows={4}
                  aria-describedby={`hint-${k}`}
                  value={prd[k]}
                  onChange={(e) => setSection(k, e.target.value)}
                />
              </section>
            ),
          )}
          {prd.extra.map((extra, i) => (
            <section key={extra.heading} className="doc-section">
              <h2>
                <label htmlFor={`extra-${i}`}>{extra.heading}</label>
              </h2>
              <p className="muted small">Not a PRD section. Kept as written.</p>
              <textarea
                id={`extra-${i}`}
                className="field prose"
                rows={3}
                value={extra.body}
                onChange={(e) =>
                  setPrd({
                    ...prd,
                    extra: prd.extra.map((x, j) => (j === i ? { ...x, body: e.target.value } : x)),
                  })
                }
              />
            </section>
          ))}
        </article>

        <aside className="panel doc-side" aria-labelledby="ready-title">
          <h2 id="ready-title">Before sign-off</h2>
          {errors.length === 0 ? (
            <p className="ok-text">
              Every section is filled in and every requirement has an acceptance check.
            </p>
          ) : (
            <ul className="blocked">
              {errors.map((p) => (
                <li key={`${p.at}:${p.message}`}>
                  <span className="dot waiting" aria-hidden="true" /> {p.message}
                </li>
              ))}
            </ul>
          )}
          {view.problems
            .filter((p) => p.severity === "warning")
            .map((p) => (
              <p key={p.message} className="small muted">
                {p.message}
              </p>
            ))}
          <p className="small muted">Checked against the last saved draft.</p>
        </aside>
      </div>
    </main>
  );
}
