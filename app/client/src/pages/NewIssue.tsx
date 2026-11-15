import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { api, ApiError, type Epic } from "../api.ts";
import IssueFields, { type IssueDraft } from "../components/IssueFields.tsx";
import { useMe } from "../useMe.ts";

export default function NewIssue() {
  const me = useMe();
  const navigate = useNavigate();
  const [epics, setEpics] = useState<Epic[]>([]);
  const [draft, setDraft] = useState<IssueDraft>({
    title: "",
    kind: "model",
    description: "",
    owner: "",
    epicId: null,
  });
  const [error, setError] = useState<ApiError | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api
      .epics()
      .then(setEpics)
      .catch(() => setEpics([]));
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const issue = await api.createIssue({
        title: draft.title,
        kind: draft.kind,
        description: draft.description,
        owner: draft.owner.trim() || null,
        epicId: draft.epicId,
      });
      void navigate(`/issues/${issue.key}`);
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "Creating the issue failed."));
      setSaving(false);
    }
  };

  return (
    <main className="page">
      <p className="muted">
        <Link to="/">Board</Link> / New issue
      </p>
      <h1 style={{ fontSize: 20 }}>New issue</h1>
      <form className="panel" onSubmit={(e) => void submit(e)}>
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
            {saving ? "Creating…" : "Create issue"}
          </button>
          <Link to="/" className="button">
            Cancel
          </Link>
        </div>
        <p className="muted help">New issues start in the Inbox at high risk until risk scoring arrives.</p>
      </form>
    </main>
  );
}
