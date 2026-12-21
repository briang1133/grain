import { KIND_LABELS, RISK_LABELS, STAGE_LABELS } from "@grain/core/issues";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { api, ApiError, type Epic, type Issue as IssueData } from "../api.ts";
import IssueFields, { type IssueDraft } from "../components/IssueFields.tsx";
import RiskPanel from "../components/RiskPanel.tsx";
import IssueTabs from "../components/IssueTabs.tsx";
import AgentsPanel from "../components/AgentsPanel.tsx";
import TestsPanel from "../components/TestsPanel.tsx";
import DiffPanel from "../components/DiffPanel.tsx";
import StandardsPanel from "../components/StandardsPanel.tsx";
import EvidencePanel from "../components/EvidencePanel.tsx";
import DeploymentPanel from "../components/DeploymentPanel.tsx";
import GatesPanel from "../components/GatesPanel.tsx";
import StageControls from "../components/StageControls.tsx";
import { useMe } from "../useMe.ts";

const toDraft = (issue: IssueData): IssueDraft => ({
  title: issue.title,
  kind: issue.kind,
  description: issue.description,
  owner: issue.owner ?? "",
  epicId: issue.epicId,
});

export default function Issue() {
  const { key = "" } = useParams();
  const me = useMe();
  const [issue, setIssue] = useState<IssueData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [epics, setEpics] = useState<Epic[]>([]);
  const [draft, setDraft] = useState<IssueDraft | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [saving, setSaving] = useState(false);
  // Bumped when a sign-off or approval changes, so the stage moves are checked again.
  const [gatesChanged, setGatesChanged] = useState(0);
  // The newest finished test agent run, so the Tests panel reloads when a run ends.
  const [testsSeen, setTestsSeen] = useState<number | null>(null);
  // Likewise the newest finished data diff run, for the Data diff panel.
  const [diffSeen, setDiffSeen] = useState<number | null>(null);
  // And the newest finished standards check or fix run, for the Standards panel.
  const [standardsSeen, setStandardsSeen] = useState<number | null>(null);
  const onRuns = useCallback((runs: { id: number; agent: string; status: string }[]) => {
    const done = runs.find(
      (r) => r.agent === "test" && !["requested", "queued", "running"].includes(r.status),
    );
    setTestsSeen(done?.id ?? null);
    const diffed = runs.find(
      (r) => r.agent === "data-diff" && !["requested", "queued", "running"].includes(r.status),
    );
    setDiffSeen(diffed?.id ?? null);
    const checked = runs.find(
      (r) =>
        (r.agent === "standards" || r.agent === "fix") &&
        !["requested", "queued", "running"].includes(r.status),
    );
    setStandardsSeen(checked?.id ?? null);
  }, []);

  // Whether the issue has a pull request, for the reviewer's button; publishing changes the gates.
  const [hasPullRequest, setHasPullRequest] = useState(false);
  useEffect(() => {
    api
      .evidence(key)
      .then((v) => setHasPullRequest(v.pullRequest !== null))
      .catch(() => setHasPullRequest(false));
  }, [key, gatesChanged]);

  useEffect(() => {
    api
      .issue(key)
      .then(setIssue)
      .catch((err: unknown) =>
        setLoadError(err instanceof ApiError ? err.message : "Loading the issue failed."),
      );
    api
      .epics()
      .then(setEpics)
      .catch(() => setEpics([]));
  }, [key]);

  if (loadError) {
    return (
      <main className="page">
        <p role="alert" className="error">
          {loadError}
        </p>
        <Link to="/">Back to the board</Link>
      </main>
    );
  }
  if (!issue) return <main className="page muted">Loading…</main>;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setSaving(true);
    try {
      const updated = await api.updateIssue(issue.key, issue.version, {
        title: draft.title,
        kind: draft.kind,
        description: draft.description,
        owner: draft.owner.trim() || null,
        epicId: draft.epicId,
      });
      setIssue(updated);
      setDraft(null);
      setError(null);
    } catch (err) {
      const apiError = err instanceof ApiError ? err : new ApiError(0, "Saving failed.");
      // On a conflict, show the other person's change; the edit stays open to redo against it.
      if (apiError.issue) setIssue(apiError.issue);
      setError(apiError);
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="page">
      <p className="muted">
        <Link to="/">Board</Link> / <span className="mono">{issue.key}</span>
      </p>
      <div className="row" style={{ alignItems: "baseline" }}>
        <span className="mono">{issue.key}</span>
        <h1 style={{ fontSize: 20, margin: 0 }}>{issue.title}</h1>
      </div>
      <div className="row tags">
        <span className="tag">{KIND_LABELS[issue.kind]}</span>
        <span className={`tag risk-${issue.riskTier}`}>{RISK_LABELS[issue.riskTier]}</span>
        <span className="tag">{STAGE_LABELS[issue.stage]}</span>
        {issue.epicTitle && <span className="tag">Epic: {issue.epicTitle}</span>}
      </div>

      <IssueTabs issueKey={issue.key} />
      <RiskPanel
        issueKey={issue.key}
        refresh={gatesChanged}
        onScored={() => {
          void api.issue(issue.key).then(setIssue);
          setGatesChanged((n) => n + 1);
        }}
      />
      <StageControls issue={issue} onMoved={setIssue} refresh={gatesChanged} />
      <div className="panel gates-panel">
        <GatesPanel issueKey={issue.key} onChange={() => setGatesChanged((n) => n + 1)} showHistory />
      </div>
      <AgentsPanel
        issueKey={issue.key}
        refresh={gatesChanged}
        onRuns={onRuns}
        closed={issue.stage === "done"}
        hasPullRequest={hasPullRequest}
      />
      <TestsPanel issueKey={issue.key} refresh={testsSeen} />
      <DiffPanel issueKey={issue.key} refresh={diffSeen} />
      <StandardsPanel issueKey={issue.key} refresh={standardsSeen} />
      <EvidencePanel
        issueKey={issue.key}
        refresh={`${diffSeen}:${testsSeen}:${gatesChanged}`}
        onChange={() => setGatesChanged((n) => n + 1)}
      />
      <DeploymentPanel issueKey={issue.key} refresh={gatesChanged} />

      {draft ? (
        <form className="panel" onSubmit={(e) => void save(e)}>
          <IssueFields
            draft={draft}
            onChange={setDraft}
            epics={epics}
            onEpicCreated={(epic) => setEpics((list) => [...list, epic])}
            me={me}
            invalidField={error?.field}
          />
          {error && (
            <p role="alert" className="error">
              {error.message}
            </p>
          )}
          <div className="row actions">
            <button type="submit" className="button primary" disabled={saving || !draft.title.trim()}>
              {saving ? "Saving…" : "Save"}
            </button>
            <button
              type="button"
              className="button"
              onClick={() => {
                setDraft(null);
                setError(null);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <section className="panel">
          <dl className="facts">
            <dt>Owner</dt>
            <dd>{issue.owner ?? <span className="muted">Unassigned</span>}</dd>
            <dt>Epic</dt>
            <dd>{issue.epicTitle ?? <span className="muted">None</span>}</dd>
            <dt>Analytics repo</dt>
            <dd className="mono">{issue.analyticsRepo}</dd>
            <dt>Created</dt>
            <dd>
              {new Date(issue.createdAt).toLocaleString()} by {issue.createdBy}
            </dd>
          </dl>
          {issue.description ? (
            <p className="description">{issue.description}</p>
          ) : (
            <p className="muted">No description.</p>
          )}
          <div className="row actions">
            <button type="button" className="button" onClick={() => setDraft(toDraft(issue))}>
              Edit
            </button>
            {me && issue.owner?.toLowerCase() !== me.toLowerCase() && (
              <button
                type="button"
                className="button"
                onClick={() => {
                  api
                    .updateIssue(issue.key, issue.version, { owner: me })
                    .then(setIssue)
                    .catch((err: unknown) => {
                      if (err instanceof ApiError) {
                        if (err.issue) setIssue(err.issue);
                        setError(err);
                      }
                    });
                }}
              >
                Assign to me
              </button>
            )}
          </div>
          {error && (
            <p role="alert" className="error">
              {error.message}
            </p>
          )}
        </section>
      )}
    </main>
  );
}
