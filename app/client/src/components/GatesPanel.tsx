// Sign-offs and approvals (issue #21): each gate with who gave it and when, what still stops it,
// and the actions a person can take. Blue never appears here: every gate is a person's decision.
import { useEffect, useState } from "react";
import { api, ApiError, type Gates, type GateView } from "../api.ts";

const when = (iso: string) => new Date(iso).toLocaleString();

const ACTION: Record<GateView["gate"], string> = {
  prd_signoff: "Sign off PRD",
  approve_design: "Approve design",
  accept_evidence: "Accept evidence",
  approve_pull_request: "Approve pull request",
};

function GateRow({
  issueKey,
  view,
  onChange,
}: {
  issueKey: string;
  view: GateView;
  onChange: (g: Gates) => void;
}) {
  const [mode, setMode] = useState<"idle" | "approve" | "withdraw">("idle");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const given = view.state === "approved";
  const again = given && view.changedSince.length > 0;
  const canGive = (!given || again) && view.blockers.length === 0;
  // Evidence and pull request approvals are given from Verify and Review, which arrive in M2.
  const inThisMilestone = view.gate === "prd_signoff" || view.gate === "approve_design";

  const act = async () => {
    setBusy(true);
    try {
      onChange(
        mode === "approve"
          ? await api.approveGate(issueKey, view.gate, reason)
          : await api.withdrawGate(issueKey, view.gate, reason),
      );
      setMode("idle");
      setReason("");
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="gate">
      <div className="row gate-head">
        <strong>{view.label}</strong>
        <span className={`gate-state ${given && !again ? "given" : "waiting"}`}>
          <span className={`dot ${given && !again ? "ok" : "waiting"}`} aria-hidden="true" />
          {given
            ? again
              ? "Given, but the PRD changed since"
              : "Given"
            : view.state === "cleared"
              ? "Cleared"
              : "Not given"}
        </span>
        <span className="muted small">
          {view.required ? "Required by policy" : "Not required at this risk tier"}
          {view.approvers && ` · Given by ${view.approvers.join(" or ")}`}
        </span>
      </div>
      {view.current && (
        <p className="small muted gate-who">
          {view.current.decision === "approved" ? "Given" : "Cleared"} by {view.current.decidedBy},{" "}
          {when(view.current.at)}
          {view.current.reason ? `: ${view.current.reason}` : "."}
        </p>
      )}
      {again && (
        <p className="small problem">
          {view.changedSince.join(", ")} changed since the sign-off. Sign off again to accept the change.
        </p>
      )}
      {view.blockers.length > 0 && (given ? again : true) && (
        <ul className="blocked small" aria-label={`What stops ${view.label}`}>
          {view.blockers.map((b) => (
            <li key={b}>
              <span className="dot waiting" aria-hidden="true" /> {b}
            </li>
          ))}
        </ul>
      )}
      {mode === "idle" ? (
        <div className="row">
          {(!given || again) && inThisMilestone && (
            <button
              type="button"
              className="button primary"
              disabled={!canGive}
              onClick={() => setMode("approve")}
            >
              {again ? "Sign off again" : ACTION[view.gate]}
            </button>
          )}
          {given && (
            <button type="button" className="button" onClick={() => setMode("withdraw")}>
              Withdraw
            </button>
          )}
        </div>
      ) : (
        <div className="gate-form">
          <label className="small" htmlFor={`gate-${view.gate}-reason`}>
            {mode === "approve" ? "Note (optional), for example who agreed and where" : "Why it is withdrawn"}
          </label>
          <input
            id={`gate-${view.gate}-reason`}
            className="field"
            maxLength={500}
            value={reason}
            autoFocus
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="row">
            <button
              type="button"
              className={`button ${mode === "approve" ? "primary" : ""}`}
              disabled={busy || (mode === "withdraw" && !reason.trim())}
              onClick={() => void act()}
            >
              {mode === "approve" ? (again ? "Sign off again" : ACTION[view.gate]) : "Withdraw"}
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => setMode("idle")}>
              Cancel
            </button>
          </div>
          {mode === "approve" && (
            <p className="small muted">
              This is recorded with your name and the time, and is kept in the audit log.
            </p>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="error small">
          {error}
        </p>
      )}
    </li>
  );
}

/** The issue's gates. `only` limits the list; `refresh` reloads it; `onChange` hears decisions. */
export default function GatesPanel(props: {
  issueKey: string;
  only?: GateView["gate"][];
  refresh?: unknown;
  onChange?: (gates: Gates) => void;
  showHistory?: boolean;
}) {
  const { issueKey, only, refresh, onChange, showHistory } = props;
  const [gates, setGates] = useState<Gates | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api
      .gates(issueKey)
      .then((g) => {
        setGates(g);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, [issueKey, refresh]);

  const changed = (g: Gates) => {
    setGates(g);
    onChange?.(g);
  };
  const shown = gates?.gates.filter((g) => !only || only.includes(g.gate)) ?? [];

  return (
    <section className="gates" aria-labelledby={`gates-${issueKey}`}>
      <h2 id={`gates-${issueKey}`}>
        {only?.length === 1 ? (shown[0]?.label ?? "Approval") : "Sign-offs and approvals"}
      </h2>
      {failed && <p className="small error">Sign-offs could not be loaded.</p>}
      <ul className="gate-list">
        {shown.map((g) => (
          <GateRow key={g.gate} issueKey={issueKey} view={g} onChange={changed} />
        ))}
      </ul>
      {showHistory && gates && gates.history.length > 0 && (
        <details className="gate-history">
          <summary className="small">Every decision ({gates.history.length})</summary>
          <ul className="small">
            {gates.history.map((h, i) => (
              <li key={`${h.at}:${i}`}>
                {when(h.at)}: {h.decision === "approved" ? "Given" : "Cleared"} {h.gate.replaceAll("_", " ")}{" "}
                by {h.decidedBy}
                {h.reason ? ` (${h.reason})` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
