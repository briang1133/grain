// The editable fields of an issue, shared by the create and edit screens.
import { ISSUE_KINDS, KIND_LABELS, type IssueKind } from "@grain/core/issues";
import { useState } from "react";
import { api, ApiError, type Epic } from "../api.ts";

export interface IssueDraft {
  title: string;
  kind: IssueKind;
  description: string;
  owner: string;
  epicId: number | null;
}

interface Props {
  draft: IssueDraft;
  onChange: (draft: IssueDraft) => void;
  epics: Epic[];
  onEpicCreated: (epic: Epic) => void;
  me: string | null;
  /** The field the server last rejected, to mark it invalid. */
  invalidField?: string;
}

export default function IssueFields({ draft, onChange, epics, onEpicCreated, me, invalidField }: Props) {
  const [newEpic, setNewEpic] = useState<string | null>(null);
  const [epicError, setEpicError] = useState<string | null>(null);
  const set = (patch: Partial<IssueDraft>) => onChange({ ...draft, ...patch });

  const addEpic = async () => {
    if (!newEpic?.trim()) return;
    try {
      const epic = await api.createEpic(newEpic.trim());
      onEpicCreated(epic);
      set({ epicId: epic.id });
      setNewEpic(null);
      setEpicError(null);
    } catch (err) {
      setEpicError(err instanceof ApiError ? err.message : "Creating the epic failed.");
    }
  };

  return (
    <div className="form-grid">
      <label htmlFor="issue-title">Title</label>
      <input
        id="issue-title"
        className="field"
        value={draft.title}
        maxLength={300}
        required
        aria-invalid={invalidField === "title"}
        onChange={(e) => set({ title: e.target.value })}
      />

      <span id="issue-kind-label">Kind</span>
      <div role="radiogroup" aria-labelledby="issue-kind-label" className="segmented">
        {ISSUE_KINDS.map((kind) => (
          <label key={kind} className={draft.kind === kind ? "selected" : undefined}>
            <input
              type="radio"
              name="issue-kind"
              value={kind}
              checked={draft.kind === kind}
              onChange={() => set({ kind })}
            />
            {KIND_LABELS[kind]}
          </label>
        ))}
      </div>

      <label htmlFor="issue-owner">Owner</label>
      <div className="row">
        <input
          id="issue-owner"
          className="field"
          type="email"
          placeholder="Unassigned"
          value={draft.owner}
          aria-invalid={invalidField === "owner"}
          aria-describedby="issue-owner-help"
          onChange={(e) => set({ owner: e.target.value })}
        />
        {me && draft.owner.toLowerCase() !== me.toLowerCase() && (
          <button type="button" className="button" onClick={() => set({ owner: me })}>
            Assign to me
          </button>
        )}
        {draft.owner && (
          <button type="button" className="button" onClick={() => set({ owner: "" })}>
            Unassign
          </button>
        )}
      </div>
      <span />
      <span id="issue-owner-help" className="muted help">
        The workspace email of the person who owns the issue.
      </span>

      <label htmlFor="issue-epic">Epic</label>
      <div className="row">
        {newEpic === null ? (
          <>
            <select
              id="issue-epic"
              className="field"
              value={draft.epicId ?? ""}
              aria-invalid={invalidField === "epicId"}
              onChange={(e) => set({ epicId: e.target.value ? Number(e.target.value) : null })}
            >
              <option value="">No epic</option>
              {epics.map((epic) => (
                <option key={epic.id} value={epic.id}>
                  {epic.title}
                </option>
              ))}
            </select>
            <button type="button" className="button" onClick={() => setNewEpic("")}>
              New epic
            </button>
          </>
        ) : (
          <>
            <input
              id="issue-epic"
              className="field"
              placeholder="Epic title"
              maxLength={200}
              value={newEpic}
              autoFocus
              onChange={(e) => setNewEpic(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void addEpic();
                }
              }}
            />
            <button type="button" className="button" onClick={() => void addEpic()}>
              Add epic
            </button>
            <button
              type="button"
              className="button"
              onClick={() => {
                setNewEpic(null);
                setEpicError(null);
              }}
            >
              Cancel
            </button>
          </>
        )}
      </div>
      {epicError && (
        <>
          <span />
          <span role="alert" className="error">
            {epicError}
          </span>
        </>
      )}

      <label htmlFor="issue-description">Description</label>
      <textarea
        id="issue-description"
        className="field"
        rows={6}
        maxLength={20000}
        value={draft.description}
        aria-invalid={invalidField === "description"}
        onChange={(e) => set({ description: e.target.value })}
      />
    </div>
  );
}
