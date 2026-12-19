// Runs one agent run: marks it running, loads what the agent needs, calls its code, and records
// the outcome. Every failure ends the run as failed with a reason a person can act on.
import {
  loadAgentDefinition,
  loadGrainConfig,
  type ConfigSource,
  type EngineRegistry,
  type ModelProvider,
} from "@grain/core";
import type { MergeGuard, SpecRepo, PullRequests } from "@grain/github";
import { getIssue, getRun, runFinished, runProgress, runStarted, type SqlClient } from "@grain/db";
import type { AgentCode } from "./agents/index.ts";
import type { Workspace } from "./workspace.ts";

export interface RunnerDeps {
  db: SqlClient;
  /** Reads the analytics repo's default branch. */
  repo: ConfigSource;
  workspace: Workspace;
  model: ModelProvider | null;
  specs: SpecRepo;
  mergeGuard?: MergeGuard;
  pullRequests?: PullRequests;
  agents: ReadonlyMap<string, AgentCode>;
  engines: EngineRegistry;
}

export async function runAgent(deps: RunnerDeps, runId: number): Promise<{ ok: boolean; message: string }> {
  const run = await getRun(deps.db, runId);
  if (!run) return { ok: false, message: `Agent run ${runId} does not exist.` };
  const started = await runStarted(deps.db, runId, run.agent);
  if (!started) return { ok: false, message: `Agent run ${runId} is ${run.status}; it cannot start again.` };

  const fail = async (error: string) => {
    await runFinished(deps.db, runId, run.agent, { ok: false, error });
    return { ok: false, message: error };
  };
  try {
    const issue = await getIssue(deps.db, run.issueId);
    if (!issue) return fail(`Issue ${run.issueId} no longer exists.`);
    const loaded = await loadAgentDefinition(deps.repo, run.agent);
    if (!loaded.ok)
      return fail(
        `The ${run.agent} agent's definition cannot be used: ${loaded.problems.map((p) => p.message).join(" ")}`,
      );
    const code = deps.agents.get(run.agent);
    if (!code) return fail(`Grain has no code for the ${run.agent} agent yet.`);
    const config = await loadGrainConfig(deps.repo, { knownEngines: deps.engines.ids() });
    if (!config.ok)
      return fail(
        `.grain/grain.yml is ${config.reason}: ${config.issues.map((i) => `${i.path} ${i.message}`).join("; ")}`,
      );

    const result = await code({
      run: started,
      issue,
      definition: loaded.definition,
      config: config.config,
      repo: deps.repo,
      workspace: deps.workspace,
      db: deps.db,
      model: deps.model,
      specs: deps.specs,
      mergeGuard: deps.mergeGuard,
      pullRequests: deps.pullRequests,
      engine: deps.engines.get(config.config.engine),
      progress: async (message, detail) => {
        await runProgress(deps.db, runId, run.agent, message, detail);
      },
    });
    await runFinished(deps.db, runId, run.agent, { ok: true, summary: result.summary });
    return { ok: true, message: result.summary };
  } catch (err) {
    return fail((err as Error).message);
  }
}
