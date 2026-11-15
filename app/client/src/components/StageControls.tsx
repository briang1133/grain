// The issue's place in the lifecycle and the moves a person can make from it (issue #15).
import { BOARD_COLUMNS, GATE_LABELS, STAGE_LABELS, type Stage } from "@grain/core/issues";
import { useEffect, useState } from "react";
import { api, ApiError, type Issue, type Moves } from "../api.ts";

interface Props {
  issue: Issue;
  onMoved: (issue: Issue) => void;
  /** Changes when something the rules read changed, such as a sign-off. */
  refresh?: unknown;
}

export default function StageControls({ issue, onMoved, refresh }: Props) {
  const [moves, setMoves] = useState<Moves | null>(null);
  const [back, setBack] = useState<Stage | "">("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .moves(issue.key)
      .then(setMoves)
      .catch(() => setMoves(null));
  }, [issue.key, issue.version, refresh]);

  const move = async (to: Stage) => {
    setBusy(true);
    try {
      onMoved(await api.moveIssue(issue.key, issue.version, to));
      setError(null);
      setBack("");
    } catch (err) {
      if (err instanceof ApiError && err.issue) onMoved(err.issue);
      setError(err instanceof ApiError ? err.message : "Moving the issue failed.");
    } finally {
      setBusy(false);
    }
  };

  const forward = moves?.moves.find((m) => m.direction === "forward");
  const backward = moves?.moves.filter((m) => m.direction === "back") ?? [];
  const clears = backward.find((m) => m.to === back)?.clears ?? [];
  const at = BOARD_COLUMNS.findIndex((c) => c.stage === issue.stage);

  return (
    <section className="panel lifecycle" aria-labelledby="lifecycle-title">
      <h2 id="lifecycle-title" className="sr-only">
        Lifecycle
      </h2>
      <ol className="strip">
        {BOARD_COLUMNS.map((column, i) => (
          <li
            key={column.stage}
            className={
              column.stage === issue.stage
                ? "current"
                : at >= 0 && i < at
                  ? "past"
                  : issue.stage === "done"
                    ? "past"
                    : undefined
            }
            aria-current={column.stage === issue.stage ? "step" : undefined}
          >
            <span className="adlc">{column.adlcStage}</span>
            <span>{column.name}</span>
          </li>
        ))}
      </ol>
      {issue.stage === "done" && <p className="muted small">Done: off the board.</p>}

      <div className="row actions">
        {forward && (
          <button
            type="button"
            className="button primary"
            disabled={busy || !forward.check.allowed}
            aria-describedby={forward.check.allowed ? undefined : "move-blocked"}
            onClick={() => void move(forward.to)}
          >
            Move to {STAGE_LABELS[forward.to]}
          </button>
        )}
        {backward.length > 0 && (
          <>
            <label className="sr-only" htmlFor="send-back">
              Send back to
            </label>
            <select
              id="send-back"
              className="field"
              value={back}
              onChange={(e) => setBack(e.target.value as Stage | "")}
            >
              <option value="">Send back to…</option>
              {backward.map((m) => (
                <option key={m.to} value={m.to}>
                  {STAGE_LABELS[m.to]}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="button"
              disabled={busy || !back}
              onClick={() => back && void move(back)}
            >
              Send back
            </button>
          </>
        )}
      </div>
      {clears.length > 0 && (
        <p id="send-back-clears" className="blocked">
          Sending back clears {clears.map((g) => GATE_LABELS[g].toLowerCase()).join(", ")}. They must be given
          again.
        </p>
      )}
      {forward && !forward.check.allowed && (
        <ul id="move-blocked" className="blocked">
          {forward.check.reasons.map((reason) => (
            <li key={reason}>
              <span className="dot waiting" aria-hidden="true" /> {reason}
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}
