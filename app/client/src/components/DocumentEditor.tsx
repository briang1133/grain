// Pieces shared by the PRD and TRD screens: loading a document, autosaving its draft, committing
// it to the analytics repo, the save and commit bar, prose sections and the list of problems.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { GATE_LABELS, type GateType } from "@grain/core/issues";
import type { RequirementCoverage } from "@grain/core/documents";
import { Link } from "react-router";
import { api, ApiError, type DocType, type DocumentView, type Issue } from "../api.ts";
import IssueTabs from "./IssueTabs.tsx";

/** How long typing must pause before the draft is saved. */
const AUTOSAVE_MS = 1000;

export interface DraftDocument<V extends DocumentView, D> {
  type: DocType;
  issue: Issue | null;
  view: V | null;
  doc: D | null;
  setDoc: (doc: D) => void;
  /** The document as it will be saved and committed. */
  markdown: string;
  dirty: boolean;
  saving: boolean;
  committing: boolean;
  error: string | null;
  /** Someone else saved the draft since it was loaded. */
  conflict: V | null;
  /** The file changed in Git since the draft began: its Git text. */
  gitClash: { markdown: string | null } | null;
  overwrite: () => Promise<void>;
  takeTheirs: () => void;
  commit: () => Promise<void>;
  rebase: (keep: "git" | "mine") => Promise<void>;
  /** Gates the last save cleared because a signed-off requirement changed. */
  cleared: string[];
  /** Ask the agent to revise one prose section; resolves to the revised text. */
  revise: (section: string, instruction: string, text: string) => Promise<string>;
  problemsAt: Map<string, string[]>;
  reload: () => Promise<void>;
}

/**
 * Load an issue's document and keep the edited copy. Edits save themselves a moment after typing
 * stops; nothing reaches Git until the engineer commits.
 */
export function useDraftDocument<V extends DocumentView, D>(options: {
  type: DocType;
  key: string;
  load: (key: string) => Promise<V>;
  store: (key: string, version: number, doc: D, base: string | null) => Promise<V>;
  pick: (view: V) => D;
  render: (doc: D, key: string, title: string) => string;
  onLoaded?: (view: V) => void;
}): DraftDocument<V, D> {
  const { type, key, load, store, pick, render } = options;
  const [issue, setIssue] = useState<Issue | null>(null);
  const [view, setView] = useState<V | null>(null);
  const [doc, setDoc] = useState<D | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<V | null>(null);
  const [gitClash, setGitClash] = useState<{ markdown: string | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [cleared, setCleared] = useState<string[]>([]);
  const latest = useRef<{ view: V | null; doc: D | null }>({ view: null, doc: null });
  latest.current = { view, doc };

  useEffect(() => {
    Promise.all([api.issue(key), load(key)])
      .then(([i, v]) => {
        setIssue(i);
        setView(v);
        setDoc(pick(v));
        options.onLoaded?.(v);
      })
      .catch((err: unknown) =>
        setError(err instanceof ApiError ? err.message : "Loading the document failed."),
      );
    // Load once per issue: the callbacks are module functions and setters that never change.
  }, [key]);

  const markdown = issue && doc ? render(doc, issue.key, issue.title) : "";
  // Compared as rendered Markdown, so spacing the file format drops never counts as a change.
  const dirty = Boolean(view && doc && markdown !== view.markdown);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  /** Load the document again, for example after an agent saved a new draft. Unsaved edits win. */
  const reload = useCallback(async () => {
    const v = await load(key);
    if (dirtyRef.current) return;
    setView(v);
    setDoc(pick(v));
    options.onLoaded?.(v);
    // The callbacks are module functions and setters that never change.
  }, [key]);

  const save = useCallback(
    async (versionOverride?: number) => {
      const { view: v, doc: d } = latest.current;
      if (!issue || !v || !d) return;
      setSaving(true);
      try {
        const version = versionOverride ?? v.draft?.version ?? 0;
        const saved = await store(issue.key, version, d, version === 0 ? v.baseBlobSha : null);
        setView(saved);
        const gone = (saved as V & { cleared?: string[] }).cleared ?? [];
        if (gone.length > 0) setCleared(gone);
        setConflict(null);
        setError(null);
      } catch (err) {
        if (err instanceof ApiError && err.status === 409 && err.current) setConflict(err.current as V);
        setError(err instanceof ApiError ? err.message : "Saving failed.");
      } finally {
        setSaving(false);
      }
    },
    [issue, store],
  );

  // Autosave: one save at a time, a moment after the last edit, never over someone else's save.
  useEffect(() => {
    if (!dirty || saving || conflict || gitClash) return;
    const timer = setTimeout(() => void save(), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [markdown, dirty, saving, conflict, gitClash, save]);

  useEffect(() => {
    if (!dirty && !saving) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, saving]);

  const problemsAt = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const p of view?.problems ?? []) map.set(p.at, [...(map.get(p.at) ?? []), p.message]);
    return map;
  }, [view]);

  const commit = async () => {
    if (!issue || !view?.draft) return;
    setCommitting(true);
    try {
      setView(await api.commitDocument<V>(type, issue.key, view.draft.version));
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.git !== undefined)
        setGitClash({ markdown: err.git?.markdown ?? null });
      setError(err instanceof ApiError ? err.message : "Committing failed.");
    } finally {
      setCommitting(false);
    }
  };

  const rebase = async (keep: "git" | "mine") => {
    if (!issue || !view?.draft) return;
    try {
      const next = await api.rebaseDocument<V>(type, issue.key, view.draft.version, keep);
      setView(next);
      if (keep === "git") setDoc(pick(next));
      setGitClash(null);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That did not work.");
    }
  };

  return {
    type,
    issue,
    view,
    doc,
    setDoc,
    markdown,
    dirty,
    saving,
    committing,
    error,
    conflict,
    gitClash,
    overwrite: () => save(conflict?.draft?.version ?? 0),
    takeTheirs: () => {
      if (!conflict) return;
      setView(conflict);
      setDoc(pick(conflict));
      setConflict(null);
      setError(null);
    },
    commit,
    rebase,
    cleared,
    revise: async (section, instruction, text) => {
      if (!issue) throw new Error("The issue is not loaded.");
      return (await api.reviseSection(type, issue.key, section, instruction, text)).text;
    },
    problemsAt,
    reload,
  };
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

const when = (iso: string) => new Date(iso).toLocaleString();

/** Path, save and commit state, Commit changes and View Markdown, then any prompt to settle. */
export function DraftBar<V extends DocumentView, D>({
  state,
  name,
}: {
  state: DraftDocument<V, D>;
  name: string;
}) {
  const { view, dirty, saving, committing, conflict, gitClash, error } = state;
  const [showMarkdown, setShowMarkdown] = useState(false);
  if (!view) return null;
  const { commit } = view;
  const saveState = saving
    ? "Saving…"
    : dirty
      ? "Unsaved changes"
      : view.draft
        ? `Draft saved ${when(view.draft.updatedAt)}`
        : view.source === "git"
          ? "As committed in Git"
          : `New ${name}`;
  const commitState = commit.lastCommit
    ? `${commit.uncommitted ? "Changes not committed. " : ""}Last committed to ${commit.branch} by ${commit.lastCommit.by}, ${when(commit.lastCommit.at)}.`
    : view.source === "git"
      ? `From ${commit.branch}.`
      : `Not committed yet. Commits go to ${commit.branch}.`;
  const canCommit = Boolean(view.draft && commit.uncommitted && !dirty && !saving && !conflict && !gitClash);

  return (
    <>
      <div className="row doc-bar">
        <div className="doc-status">
          <span className="mono">{view.path}</span>
          <span className="muted small" role="status" aria-live="polite">
            {saveState}. {commitState}
          </span>
        </div>
        <div className="row" style={{ marginLeft: "auto" }}>
          <button
            type="button"
            className="button"
            aria-pressed={showMarkdown}
            onClick={() => setShowMarkdown(!showMarkdown)}
          >
            {showMarkdown ? "Hide Markdown" : "View Markdown"}
          </button>
          <button
            type="button"
            className="button primary"
            disabled={!canCommit || committing}
            onClick={() => void state.commit()}
          >
            {committing ? "Committing…" : "Commit changes"}
          </button>
        </div>
      </div>
      {state.cleared.length > 0 && (
        <p role="alert" className="needs-person">
          <span className="dot waiting" aria-hidden="true" /> A signed-off requirement changed, so{" "}
          {state.cleared.map((g) => inSentence(GATE_LABELS[g as GateType] ?? g)).join(" and ")}{" "}
          {state.cleared.length === 1 ? "was cleared. It must" : "were cleared. They must"} be given again.
        </p>
      )}
      {conflict && (
        <div role="alert" className="conflict">
          <p>
            {conflict.draft?.updatedBy ?? "Someone"} saved this {name} after you opened it. Your changes are
            still on screen and are not saved.
          </p>
          <div className="row">
            <button type="button" className="button" onClick={state.takeTheirs}>
              Discard mine, show theirs
            </button>
            <button type="button" className="button" onClick={() => void state.overwrite()}>
              Save mine over theirs
            </button>
          </div>
        </div>
      )}
      {gitClash && (
        <div role="alert" className="conflict">
          <p>
            {view.path} was changed in Git since this draft began, so nothing was committed. Choose which
            version to keep.
          </p>
          {gitClash.markdown !== null && (
            <details>
              <summary>The version in Git</summary>
              <pre className="mono">{gitClash.markdown}</pre>
            </details>
          )}
          <div className="row">
            {gitClash.markdown !== null && (
              <button type="button" className="button" onClick={() => void state.rebase("git")}>
                Use the Git version
              </button>
            )}
            <button type="button" className="button" onClick={() => void state.rebase("mine")}>
              Keep mine, replace Git on commit
            </button>
          </div>
        </div>
      )}
      {error && !conflict && !gitClash && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {showMarkdown && (
        <section className="markdown-source" aria-label={`${name} Markdown`}>
          <p className="muted small">
            The file as it will be committed to <span className="mono">{view.path}</span> on{" "}
            <span className="mono">{commit.branch}</span>.
          </p>
          <pre className="mono">{state.markdown}</pre>
        </section>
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
  /** Revise this section with the agent; resolves to the revised text. */
  onRevise?: (instruction: string, text: string) => Promise<string>;
}) {
  const { id, heading, hint, value, onRevise } = props;
  const [asking, setAsking] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [busy, setBusy] = useState(false);
  const [reviseError, setReviseError] = useState<string | null>(null);
  // The text before the agent's revision, so the engineer can undo it.
  const [before, setBefore] = useState<string | null>(null);

  const revise = async () => {
    if (!onRevise || !instruction.trim()) return;
    setBusy(true);
    setReviseError(null);
    try {
      const revised = await onRevise(instruction, value);
      setBefore(value);
      props.onChange(revised);
      setAsking(false);
      setInstruction("");
    } catch (err) {
      setReviseError(err instanceof Error ? err.message : "The agent could not revise this section.");
    } finally {
      setBusy(false);
    }
  };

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
        readOnly={busy}
        onChange={(e) => {
          setBefore(null);
          props.onChange(e.target.value);
        }}
      />
      {onRevise && (
        <div className="revise">
          {before !== null && !asking && (
            <p className="agent-note small" role="status">
              <span className="dot agent" aria-hidden="true" /> Revised by the agent. It is a draft: read it
              before you commit.{" "}
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  props.onChange(before);
                  setBefore(null);
                }}
              >
                Undo
              </button>
            </p>
          )}
          {asking ? (
            <div className="row">
              <label className="sr-only" htmlFor={`revise-${id}`}>
                Tell the agent what to change in {heading}
              </label>
              <input
                id={`revise-${id}`}
                className="field revise-input"
                placeholder="Tell the agent what to change in this section"
                maxLength={1000}
                value={instruction}
                disabled={busy}
                autoFocus
                onChange={(e) => setInstruction(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void revise();
                  }
                  if (e.key === "Escape") setAsking(false);
                }}
              />
              <button
                type="button"
                className="button agent"
                disabled={busy || !instruction.trim()}
                onClick={() => void revise()}
              >
                {busy ? "The agent is revising…" : "Revise"}
              </button>
              <button type="button" className="button" disabled={busy} onClick={() => setAsking(false)}>
                Cancel
              </button>
            </div>
          ) : (
            <button type="button" className="link-button small" onClick={() => setAsking(true)}>
              Revise with agent
            </button>
          )}
          {reviseError && (
            <p role="alert" className="error small">
              {reviseError}
            </p>
          )}
        </div>
      )}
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
      <p className="small muted">Checked against the saved draft.</p>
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

/** A label in the middle of a sentence: "Design approval" becomes "design approval", "PRD sign-off" stays. */
const inSentence = (label: string) =>
  /^[A-Z][a-z]/.test(label) ? label[0]!.toLowerCase() + label.slice(1) : label;

const COVERAGE_LABELS: Record<RequirementCoverage["state"], string> = {
  covered: "Covered",
  decision: "Open decision in the TRD",
  open: "Not covered yet",
  stale: "Stale",
};

/** Per requirement, where the TRD covers it. Reloads whenever `version` changes. */
export function CoveragePanel({
  issueKey,
  version,
  showTrdLink,
}: {
  issueKey: string;
  version: unknown;
  showTrdLink?: boolean;
}) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.coverage>> | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api
      .coverage(issueKey)
      .then((c) => {
        setData(c);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, [issueKey, version]);

  return (
    <section className="coverage" aria-labelledby="coverage-title">
      <h2 id="coverage-title">Coverage in the TRD</h2>
      {failed && <p className="small error">Coverage could not be loaded.</p>}
      {data && data.requirements.length === 0 && (
        <p className="small muted">The PRD has no requirements yet.</p>
      )}
      {data && data.requirements.length > 0 && (
        <ul className="coverage-list">
          {data.requirements.map((r) => (
            <li key={r.id} className={`coverage-${r.state}`}>
              <div className="row">
                <span className="req-id mono">{r.id}</span>
                <span className={`coverage-state ${r.state}`}>
                  <span className={`dot ${r.state === "covered" ? "ok" : "waiting"}`} aria-hidden="true" />
                  {COVERAGE_LABELS[r.state]}
                </span>
              </div>
              {r.staleReasons.map((reason) => (
                <p key={reason} className="small problem">
                  {reason}
                </p>
              ))}
              {r.locations.slice(0, 3).map((l) => (
                <p key={`${l.section}:${l.text}`} className="small muted">
                  {l.heading}: {l.text}
                </p>
              ))}
              {r.locations.length > 3 && <p className="small muted">and {r.locations.length - 3} more</p>}
            </li>
          ))}
        </ul>
      )}
      {data?.signedOff && (
        <p className="small muted">
          Measured against the PRD as signed off by {data.signedOff.by},{" "}
          {new Date(data.signedOff.at).toLocaleString()}.
        </p>
      )}
      {showTrdLink && (
        <p className="small">
          <Link to={`/issues/${issueKey}/trd`}>Open the TRD</Link>
        </p>
      )}
    </section>
  );
}
