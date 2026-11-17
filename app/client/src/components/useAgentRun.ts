// One agent's latest run on an issue, refreshed while it works, with a way to start it (issues #26
// and #27). When a run that was working finishes well, `onDone` is called, for example to load the
// draft the agent saved.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type AgentRun } from "../api.ts";

const ACTIVE = new Set(["requested", "queued", "running"]);

export interface AgentRunState {
  run: AgentRun | null;
  /** "ready", "starting", or why the runner cannot be used. */
  runner: string;
  active: boolean;
  starting: boolean;
  error: string | null;
  start: () => Promise<void>;
  reload: () => Promise<void>;
}

export function useAgentRun(
  issueKey: string,
  agent: string,
  onDone: () => void,
  onLoad?: () => Promise<void>,
): AgentRunState {
  const [run, setRun] = useState<AgentRun | null>(null);
  const [runner, setRunner] = useState("starting");
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const wasActive = useRef(false);

  const reload = useCallback(async () => {
    try {
      const [agents] = await Promise.all([api.agentRuns(issueKey), onLoad?.()]);
      const latest = agents.runs.find((r) => r.agent === agent) ?? null;
      setRunner(
        agents.runner.state === "unavailable" ? `unavailable: ${agents.runner.reason}` : agents.runner.state,
      );
      setRun(latest);
      const active = latest !== null && ACTIVE.has(latest.status);
      if (wasActive.current && !active && latest?.status === "succeeded") onDone();
      wasActive.current = active;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Loading the agent's state failed.");
    }
  }, [issueKey, agent, onDone, onLoad]);

  const active = run !== null && ACTIVE.has(run.status);
  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void reload(), 3000);
    return () => clearInterval(timer);
  }, [active, reload]);

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      setRun(await api.startAgent(issueKey, agent));
      wasActive.current = true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Starting the agent failed.");
    } finally {
      setStarting(false);
      void reload();
    }
  };

  return { run, runner, active, starting, error, start, reload };
}
