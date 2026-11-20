// The evidence pack and the issue's pull request (issue #34, decision 57). Once the build, tests and
// data diff are current, a person reads the evidence and presses "Accept and open PR": Grain gives
// the evidence acceptance gate when the issue's risk tier asks for it, commits the evidence to the
// issue's branch and opens the pull request with it as the description. Grain never merges.
import { useEffect, useState } from "react";
import { api, ApiError, type EvidenceView } from "../api.ts";

const when = (iso: string) => new Date(iso).toLocaleString();

/** The panel's content for one state of the evidence. `busy` disables the button while publishing. */
export function EvidenceContent({
  view,
  busy,
  error,
  onPublish,
}: {
  view: EvidenceView;
  busy: boolean;
  error: string | null;
  onPublish: () => void;
}) {
  const pr = view.pullRequest;
  const mustAccept = view.acceptance.required && !view.acceptance.accepted;
  const label = busy
    ? "Publishing…"
    : `${mustAccept ? "Accept and " : ""}${pr ? "update" : "open"} PR`.replace(/^./, (c) => c.toUpperCase());
  return (
    <section className="panel evidence-panel" aria-labelledby="evidence-heading">
      <div className="row gate-head">
        <h2 id="evidence-heading" style={{ fontSize: 15, margin: 0 }}>
          Evidence
        </h2>
        {view.markdown && (
          <button type="button" className="button primary" onClick={onPublish} disabled={busy}>
            {label}
          </button>
        )}
      </div>
      {view.blocked ? (
        <p className="muted">Not ready: {view.blocked}</p>
      ) : (
        <>
          <p className="muted small">
            From build run {view.runs!.build}, test run {view.runs!.test} and data diff run {view.runs!.diff}.{" "}
            {view.acceptance.required
              ? view.acceptance.accepted
                ? "Accepted for these runs."
                : "Policy asks a person to accept the evidence for this issue's risk tier; the button does that first."
              : "This issue's risk tier does not ask for the evidence to be accepted."}{" "}
            Grain commits it to the issue's branch as you and puts it in the pull request's description. It
            never merges.
          </p>
          <details className="evidence-preview">
            <summary className="small">Read the evidence</summary>
            <pre>{view.markdown}</pre>
          </details>
        </>
      )}
      {pr && (
        <p>
          <a href={pr.url} target="_blank" rel="noreferrer">
            Pull request #{pr.number}
          </a>{" "}
          <span className="muted small">
            from <span className="mono">{pr.head}</span> into <span className="mono">{pr.base}</span>, opened
            by {pr.openedBy}; evidence last published by {pr.publishedBy}, {when(pr.updatedAt)}.
          </span>
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}

export default function EvidencePanel({
  issueKey,
  refresh,
  onChange,
}: {
  issueKey: string;
  refresh?: unknown;
  /** Hears that a gate changed, so the Sign-offs panel reloads. */
  onChange?: () => void;
}) {
  const [view, setView] = useState<EvidenceView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(0);

  useEffect(() => {
    api
      .evidence(issueKey)
      .then(setView)
      .catch((err: unknown) =>
        setError(err instanceof ApiError ? err.message : "Loading the evidence failed."),
      );
  }, [issueKey, refresh, loaded]);

  const publish = async () => {
    if (!view) return;
    setBusy(true);
    setError(null);
    try {
      if (view.acceptance.required && !view.acceptance.accepted) {
        await api.approveGate(issueKey, "accept_evidence", "");
        onChange?.();
      }
      await api.publishEvidence(issueKey);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Publishing the evidence failed.");
    } finally {
      setBusy(false);
      setLoaded((n) => n + 1);
    }
  };

  // Nothing to show before the first build: the Agents panel says what comes first.
  if (!view || (view.blocked?.startsWith("Build with the agent first") && !view.pullRequest)) {
    return error ? (
      <section className="panel evidence-panel">
        <p role="alert" className="error">
          {error}
        </p>
      </section>
    ) : null;
  }
  return <EvidenceContent view={view} busy={busy} error={error} onPublish={() => void publish()} />;
}
