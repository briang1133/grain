// The issue's risk tier and why (M5 task 3). Grain scores it when the TRD is committed and after
// each build; a person can score it again, for example after the policy changed.
import { useEffect, useState } from "react";
import { GATE_LABELS, RISK_LABELS, STAGE_LABELS } from "@grain/core/issues";
import { api, ApiError, type AdvanceStep, type AdvanceView, type RiskView } from "../api.ts";

/** Grain's next step on the issue, in words. */
export function stepText(step: AdvanceStep): string {
  if ("wait" in step) return `Waiting: ${step.wait}`;
  switch (step.do) {
    case "move":
      return `Next, Grain moves it to ${STAGE_LABELS[step.to]}.`;
    case "run":
      return `Next, Grain starts the ${step.agent} agent.`;
    case "commit_trd":
      return "Next, Grain commits the TRD the design agent drafted.";
    case "score":
      return "Next, Grain scores the risk from the committed TRD.";
    case "give_design":
      return "Next, Grain approves the design: the policy does not ask a person to at this tier.";
    case "publish":
      return "Next, Grain publishes the evidence and opens the pull request.";
  }
}

const TRIGGER: Record<string, string> = {
  trd_committed: "when the TRD was committed",
  built: "after the build",
  asked: "on request",
};

export default function RiskPanel({
  issueKey,
  refresh,
  onScored,
}: {
  issueKey: string;
  refresh?: unknown;
  onScored?: () => void;
}) {
  const [view, setView] = useState<RiskView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [advance, setAdvance] = useState<AdvanceView | null>(null);

  useEffect(() => {
    api
      .advance(issueKey)
      .then(setAdvance)
      .catch(() => setAdvance(null));
  }, [issueKey, refresh, view]);

  useEffect(() => {
    api
      .risk(issueKey)
      .then((v) => {
        setView(v);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof ApiError ? err.message : "Loading the risk failed."));
  }, [issueKey, refresh]);

  const scoreAgain = async () => {
    setBusy(true);
    try {
      setView(await api.scoreRisk(issueKey));
      setError(null);
      onScored?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Scoring failed.");
    } finally {
      setBusy(false);
    }
  };

  const score = view?.score ?? null;
  return (
    <section className="panel" aria-labelledby="risk-heading">
      <div className="row gate-head">
        <h2 id="risk-heading" style={{ fontSize: 15, margin: 0 }}>
          Risk
        </h2>
        {view && <span className={`tag risk-${view.tier}`}>{RISK_LABELS[view.tier]}</span>}
        <button type="button" className="button" disabled={busy} onClick={() => void scoreAgain()}>
          {busy ? "Scoring…" : "Score again"}
        </button>
      </div>
      {view && !score && (
        <p className="muted">
          Not scored yet. Grain scores the risk from the TRD when it is committed; until then the issue is
          treated as high risk and needs every gate.
        </p>
      )}
      {score && (
        <>
          <ul>
            {score.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <p>
            {score.gates.length > 0
              ? `Gates at this tier, after PRD sign-off: ${score.gates.map((g) => GATE_LABELS[g]).join(", ")}.`
              : "No gates at this tier after PRD sign-off: the work goes on without stopping."}
          </p>
          <p className="muted small">
            Scored by {score.scoredBy} {TRIGGER[score.trigger]}, {new Date(score.at).toLocaleString()}, with{" "}
            <span className="mono">{score.policy.path}</span>
            {score.policy.sha ? (
              <>
                {" "}
                at <span className="mono">{score.policy.sha.slice(0, 7)}</span>
              </>
            ) : null}
            .
            {score.policy.state !== "valid" &&
              ` The policy was ${score.policy.state === "not_found" ? "missing" : "invalid"}, so every gate applies.`}
          </p>
        </>
      )}
      {advance?.on && (
        <p className="small">
          Grain moves this issue on by itself and stops at each gate the tier asks a person for.{" "}
          {stepText(advance.step)}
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
