// The prod deployment of the issue's merged pull request (decision 69). Grain never merges or
// deploys: a person merges, the analytics repo's workflow deploys as the deploy principal, and Grain
// shows what GitHub reports. While the merge or the deploy is still to come, it asks again.
import { useEffect, useState } from "react";
import { api, ApiError, type DeploymentView } from "../api.ts";
import { deploymentLine } from "../deployment.ts";

const TONE = { ok: "ok-text", human: "human-text", fail: "error", muted: "muted" } as const;
const ASK_EVERY_MS = 20_000;

export default function DeploymentPanel({ issueKey, refresh }: { issueKey: string; refresh?: unknown }) {
  const [view, setView] = useState<DeploymentView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    api
      .deployment(issueKey)
      .then((v) => {
        setView(v);
        setError(null);
      })
      .catch((err: unknown) =>
        setError(err instanceof ApiError ? err.message : "Loading the deployment failed."),
      );
  }, [issueKey, refresh, tick]);

  const line = view ? deploymentLine(view) : null;
  useEffect(() => {
    if (!line?.pending) return;
    const t = setTimeout(() => setTick((n) => n + 1), ASK_EVERY_MS);
    return () => clearTimeout(t);
  }, [line?.pending, line?.text]);

  if (!line && !error) return null;
  const run = view?.deployment?.url;
  return (
    <section className="panel" aria-labelledby="deployment-heading">
      <h2 id="deployment-heading" style={{ fontSize: 15, margin: 0 }}>
        Prod deployment
      </h2>
      {line && (
        <p className={TONE[line.tone]}>
          {line.text}{" "}
          {run && (
            <a href={run} target="_blank" rel="noreferrer">
              The deploy run
            </a>
          )}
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
