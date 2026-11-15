// Pieces shared by the PRD and TRD screens: loading and saving a draft, the save bar, the
// conflict prompt, prose sections and the list of problems.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { api, ApiError, type DocumentView, type Issue } from "../api.ts";
import IssueTabs from "./IssueTabs.tsx";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export interface DraftDocument<V extends DocumentView, D> {
  issue: Issue | null;
  view: V | null;
  doc: D | null;
  setDoc: (doc: D) => void;
  dirty: boolean;
  saving: boolean;
  error: string | null;
  conflict: V | null;
  save: (version: number) => Promise<void>;
  takeTheirs: () => void;
  problemsAt: Map<string, string[]>;
}

/** Load an issue's document draft and keep the edited copy, with conflict-safe saving. */
export function useDraftDocument<V extends DocumentView, D>(
  key: string,
  load: (key: string) => Promise<V>,
  store: (key: string, version: number, doc: D) => Promise<V>,
  pick: (view: V) => D,
  onLoaded?: (view: V) => void,
): DraftDocument<V, D> {
  const [issue, setIssue] = useState<Issue | null>(null);
  const [view, setView] = useState<V | null>(null);
  const [doc, setDoc] = useState<D | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<V | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    Promise.all([api.issue(key), load(key)])
      .then(([i, v]) => {
        setIssue(i);
        setView(v);
        setDoc(pick(v));
        onLoaded?.(v);
      })
      .catch((err: unknown) =>
        setError(err instanceof ApiError ? err.message : "Loading the document failed."),
      );
    // Load once per issue: the callbacks are module functions and setters that never change.
  }, [key]);

  const dirty = Boolean(view && doc && !same(pick(view), doc));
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

  const save = async (version: number) => {
    if (!issue || !doc) return;
    setSaving(true);
    try {
      const saved = await store(issue.key, version, doc);
      setView(saved);
      setDoc(pick(saved));
      setConflict(null);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.current) setConflict(err.current as V);
      setError(err instanceof ApiError ? err.message : "Saving failed.");
    } finally {
      setSaving(false);
    }
  };

  const takeTheirs = () => {
    if (!conflict) return;
    setView(conflict);
    setDoc(pick(conflict));
    setConflict(null);
    setError(null);
  };

  return { issue, view, doc, setDoc, dirty, saving, error, conflict, save, takeTheirs, problemsAt };
}

/** The page frame: breadcrumb, title, tabs, then the document and its side panel. */
export function DocumentPage(props: { issue: Issue; label: string; children: ReactNode; side: ReactNode }) {
  const { issue, label } = props;
  return (
    <main className="page wide doc-page">
      <p className="muted">
        <Link to="/">Board</Link> / <Link to={`/issues/${issue.key}`}>{issue.key}</Link> / {label}
      </p>
      <div className="row" style={{ alignItems: "baseline" }}>
        <span className="mono">{issue.key}</span>
        <h1 style={{ fontSize: 20, margin: 0 }}>{issue.title}</h1>
      </div>
      <IssueTabs issueKey={issue.key} />
      <div className="doc-layout">
        <article className="panel doc" aria-label={label}>
          {props.children}
        </article>
        <aside className="panel doc-side">{props.side}</aside>
      </div>
    </main>
  );
}

/** Path, save state and the save button, then the conflict prompt or an error. */
export function DraftBar<V extends DocumentView, D>({
  state,
  name,
}: {
  state: DraftDocument<V, D>;
  name: string;
}) {
  const { view, dirty, saving, conflict, error } = state;
  if (!view) return null;
  return (
    <>
      <div className="row doc-bar">
        <span className="mono">{view.path}</span>
        <span className="muted small" role="status">
          {dirty
            ? "Unsaved changes"
            : view.draft
              ? `Draft saved by ${view.draft.updatedBy}, ${new Date(view.draft.updatedAt).toLocaleString()}. Not committed yet.`
              : `New ${name}. Nothing saved yet.`}
        </span>
        <button
          type="button"
          className="button primary"
          style={{ marginLeft: "auto" }}
          disabled={!dirty || saving || Boolean(conflict)}
          onClick={() => void state.save(view.draft?.version ?? 0)}
        >
          {saving ? "Saving…" : "Save draft"}
        </button>
      </div>
      {conflict && (
        <div role="alert" className="conflict">
          <p>
            {conflict.draft?.updatedBy ?? "Someone"} saved this {name} after you opened it. Your changes are
            still on screen.
          </p>
          <div className="row">
            <button type="button" className="button" onClick={state.takeTheirs}>
              Discard mine, show theirs
            </button>
            <button
              type="button"
              className="button"
              onClick={() => void state.save(conflict.draft?.version ?? 0)}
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
    </>
  );
}

export function ProseSection(props: {
  id: string;
  heading: string;
  hint: string;
  value: string;
  problems?: string[];
  onChange: (value: string) => void;
}) {
  const { id, heading, hint, value } = props;
  return (
    <section className="doc-section" aria-labelledby={`sec-${id}`}>
      <h2 id={`sec-${id}`}>
        <label htmlFor={`field-${id}`}>{heading}</label>
      </h2>
      <p className="muted small" id={`hint-${id}`}>
        {hint}
      </p>
      <textarea
        id={`field-${id}`}
        className="field prose"
        rows={4}
        aria-describedby={`hint-${id}`}
        value={value}
        onChange={(e) => props.onChange(e.target.value)}
      />
    </section>
  );
}

/** Sections a person added that are not part of the format, kept and editable. */
export function ExtraSections(props: {
  name: string;
  extra: { heading: string; body: string }[];
  onChange: (extra: { heading: string; body: string }[]) => void;
}) {
  return props.extra.map((section, i) => (
    <ProseSection
      key={section.heading}
      id={`extra-${i}`}
      heading={section.heading}
      hint={`Not a ${props.name} section. Kept as written.`}
      value={section.body}
      onChange={(body) => props.onChange(props.extra.map((x, j) => (j === i ? { ...x, body } : x)))}
    />
  ));
}

export function ProblemsPanel({ view, gate, ready }: { view: DocumentView; gate: string; ready: string }) {
  const errors = view.problems.filter((p) => p.severity === "error");
  return (
    <>
      <h2 id="ready-title">Before {gate}</h2>
      {errors.length === 0 ? (
        <p className="ok-text">{ready}</p>
      ) : (
        <ul className="blocked" aria-labelledby="ready-title">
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
          <p key={`${p.at}:${p.message}`} className="small muted">
            {p.message}
          </p>
        ))}
      <p className="small muted">Checked against the last saved draft.</p>
    </>
  );
}

export function LoadFailed({ error }: { error: string }) {
  return (
    <main className="page">
      <p role="alert" className="error">
        {error}
      </p>
      <Link to="/">Back to the board</Link>
    </main>
  );
}
